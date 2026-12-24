// Refreshes the results files the website reads first (data/*.json).
//
//   node scripts/update-data.mjs            fetch sheets + TAS Exchange events, write data/
//   node scripts/update-data.mjs --sheets   sheets only
//   node scripts/update-data.mjs --selftest parse the built-in samples, write nothing
//   node scripts/update-data.mjs --refresh-avatars look up every Discord picture again (otherwise only new players')
//   node scripts/update-data.mjs --trust-decoder   accept a changed TM2020 decoder from TAS Exchange (see inputs.mjs)
//
// What it does:
//  1. Reads the Google Sheets into data/s1.json, s2.json, s3.json, tm20.json.
//  2. Reads SpeedTAS events on TAS Exchange into data/events.json (results, times, replay ids).
//  3. Auto-import: a finished Season 3 / TM2020 event whose times are public but whose edition has no row
//     in the sheet yet is added to data/s3.json / tm20.json straight away (placements from the times,
//     marked "auto"). As soon as the sheet has that edition, the sheet's version wins.
//  4. Saves each replay's inputs: TMNF as a TMInterface script in data/inputs/<replayId>.txt, TM2020 in the TM2020
//     TAS format (with the seed) in data/inputs/tm20/<replayId>.txt (the two games number replays separately).
//
// Run by .github/workflows/update-data.yml (Saturday evening every 30 min, Sunday, a weekly maintenance run, or by hand).
// A source that fails keeps its previous file, so one bad fetch never blanks the site.
// Guard: sheet data that would lose editions the site already has is not taken (previous file kept, problem
// reported) unless the run is started with --allow-removals. Every run writes run-report.md / run-report.json
// (what changed, what went wrong) and commit-message.txt; the workflow turns problems into a GitHub issue.
// The parts live in scripts/lib/ (config, sheets, events, names, inputs, maps, media, guard, common);
// this file is the run order, the self-test and the command line. Sheet/event parsing ports speedtas-api-worker.js.

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OUT, REPORT, cleanText, get, readJson, retryAfterMs, safeName, writeJson, writeJsonIfChanged } from './lib/common.mjs';
import { AUTO_IMPORT, EVENT_SETS, MAP_PACKS, MAP_SEARCH, SHEETS } from './lib/config.mjs';
import { boardTime, extractHost, extractTitle, migrateEventState, parseEventPage, parseEventResults, readEventData, readEventPage, readLiteral, updateEvents, wantsResults } from './lib/events.mjs';
import { datasetChanges, expectedEditions, guardDataset, readSchedule, writeReport } from './lib/guard.mjs';
import { checkDecoder, inputsToScript, saveInputs, saveTm2020Inputs, tm2020Decoder, validTm2020Script, writeInputsIndex } from './lib/inputs.mjs';
import { byExpectedAuthor, editionFromMapName, fetchPack, saveThumbs, searchTracks, updateMaps } from './lib/maps.mjs';
import { AVATAR_MAX_BYTES, avatarHash, relinkVideos, saveAvatarFiles, updateAvatars, updateVideos, videoEdition } from './lib/media.mjs';
import { autoImport, learnAliases, resolveName, toSeconds } from './lib/names.mjs';
import { GVIZ_CALLBACK, buildDatasetFromGrid, fetchSheet, parseCsvGrid, parseGvizText } from './lib/sheets.mjs';

async function main() {
  await mkdir(OUT, { recursive: true });
  const now = new Date().toISOString();
  let failures = 0;
  // 1. Sheets. A sheet that can't be read keeps its previous file (minus earlier auto-imports, which are redone below).
  const datasets = {}, previous = {};
  const allowRemovals = process.argv.includes('--allow-removals');
  for (const [key, src] of Object.entries(SHEETS)) {
    const prev = previous[key] = await readJson(`${OUT}/${key}.json`, null);
    const keepPrev = () => { if (prev) datasets[key] = { season: key, editions: prev.editions.filter((e) => !e.auto), players: prev.players }; };
    try {
      const d = await fetchSheet(src);
      const guard = guardDataset(key, d, prev, allowRemovals);
      REPORT.warnings.push(...guard.warnings);
      if (!guard.take) { failures++; REPORT.problems.push(...guard.problems); keepPrev(); console.warn(guard.problems.join('\n')); continue; }
      datasets[key] = { season: key, editions: d.editions, players: d.players };
      console.log(`${key}: ${d.editions.length} editions, ${d.players.length} players`);
    } catch (err) {
      failures++;
      keepPrev();
      REPORT.problems.push(`${key} sheet could not be read (${err.message}); kept the previous data.`);
      console.warn(`${key}: kept the previous data (${err.message})`);
    }
  }
  // 2. TAS Exchange events.
  const events = await readJson(`${OUT}/events.json`, {});
  delete events.updatedAt;
  let stuck = [];
  const eventsBefore = JSON.parse(JSON.stringify(events));
  if (!process.argv.includes('--sheets')) {
    const state = await readJson(`${OUT}/events_state.json`, { titles: {} });
    state.pages = {};
    try {
      const read = await updateEvents(state, events), requests = read.requests;
      stuck = read.stuck;
      await writeJson(`${OUT}/events_state.json`, state);
      console.log(`events: ${Object.entries(events).map(([k, v]) => `${k} ${Object.keys(v).length}`).join(', ')} (${requests} TAS Exchange requests)`);
    } catch (err) {
      failures++;
      REPORT.problems.push(`TAS Exchange events could not be read (${err.message}); kept the previous file.`);
      console.warn(`events: kept the previous files (${err.message})`);
    }
  }
  // 3. Names + auto-import. Names are looked up in the same game only, newest season first, so a TMNF
  //    edition never picks up a TM2020 spelling (and the other way round).
  const aliases = learnAliases(events, datasets);
  const namesFor = (key) => [...new Set((key === 'tm20' ? ['tm20'] : [key, 's3', 's2', 's1']).flatMap((k) => (datasets[k] ? datasets[k].players : [])))];
  for (const [set, key] of Object.entries(AUTO_IMPORT)) {
    if (!datasets[key]) continue;
    const { data, added, unknown, ties, held } = autoImport(datasets[key], events[set], aliases, namesFor(key));
    datasets[key] = data;
    if (added.length) console.log(`${key}: auto-imported edition(s) ${added.join(', ')} from TAS Exchange` + (unknown.length ? ` (new or unrecognised names: ${unknown.join(', ')})` : ''));
    if (held.length) REPORT.attention.push(`${key}: not added yet, because a run is under a host's name and may belong to another player: ${held.map(safeName).join('; ')}. Fill in the edition in the sheet.`);
    if (ties.length) REPORT.attention.push(`${key}: equal times share a place until the sheet has the edition; check the precise time (in game or TAS Exchange's precise time checker) and fill in the sheet: ${ties.map(safeName).join('; ')}.`);
    if (unknown.length) REPORT.attention.push(`${key}: TAS Exchange names not matched to a sheet player (shown as typed until the sheet has them): ${unknown.map(safeName).join(', ')}.`);
  }
  for (const { set, ed, id } of stuck) {
    const d = datasets[AUTO_IMPORT[set]];
    if (d && !d.editions.some((e) => e.edition === ed)) REPORT.attention.push(`${set} #${ed} still has no results (TAS Exchange event ${id} shows no times). Make the times public or fill in the sheet.`);
  }
  // Each event result gets the sheet name it belongs to ("player"), so the site can match times, replays and inputs.
  for (const [set, evs] of Object.entries(events)) {
    if (!datasets[set]) continue;
    const names = namesFor(set);
    for (const ev of Object.values(evs)) for (const r of ev.results || []) {
      const n = resolveName(r.entrant, names, aliases);
      if (n) r.player = n; else delete r.player;
    }
  }
  for (const [key, d] of Object.entries(datasets)) {
    REPORT.changes.push(...datasetChanges(key, previous[key], d));
    await writeJsonIfChanged(`${OUT}/${key}.json`, d, now);
  }
  for (const [set, evs] of Object.entries(events)) {
    const fresh = Object.entries(evs).filter(([ed, ev]) => (ev.results || []).length && !(((eventsBefore[set] || {})[ed] || {}).results || []).length).map(([ed]) => ed);
    if (fresh.length) REPORT.changes.push(`${set} times for #${fresh.join(', #')}`);
  }
  await writeJson(`${OUT}/aliases.json`, aliases);
  await writeJsonIfChanged(`${OUT}/events.json`, events, now);
  // Maps: TMX packs + TAS Exchange records (a handful of requests).
  if (!process.argv.includes('--sheets')) {
    const maps = await updateMaps(await readJson(`${OUT}/maps.json`, {}));
    const thumbs = await saveThumbs(maps);
    if (await writeJsonIfChanged(`${OUT}/maps.json`, maps, now)) REPORT.changes.push('map details updated');
    const line = `maps: ${Object.entries(maps).map(([k, v]) => `${k} ${Object.keys(v).length}`).join(', ')} (thumbnails: ${thumbs.fetched} new, ${thumbs.failed} failed)`;
    console.log(line); REPORT.notes.push(line);
    if (thumbs.failed) REPORT.warnings.push(`${thumbs.failed} map picture(s) could not be downloaded; retried next run.`);
  }
  // 4. Inputs for every replay with downloads enabled.
  if (!process.argv.includes('--sheets')) {
    const r = await saveInputs(events);
    const line = `inputs: ${r.fetched} saved, ${r.unavailable} not available from TAS Exchange (replay download only), ${r.failed} failed, ${r.pending} left for the next run` +
      ` · TM2020: ${r.tm20.fetched} saved, ${r.tm20.failed} failed, ${r.tm20.pending} left, ${r.tm20.unavailable} not readable (tried again after a month)` + (r.removed ? ` · ${r.removed} wrong TM2020 files removed` : '');
    console.log(line); REPORT.notes.push(line);
    if (r.tm20.fetched) REPORT.changes.push(`TM2020 inputs for ${r.tm20.fetched} run${r.tm20.fetched > 1 ? 's' : ''}`);
    if (r.removed) REPORT.changes.push(`${r.removed} wrong TM2020 input files removed`);
    if (r.tm20.failed) REPORT.warnings.push(`${r.tm20.failed} TM2020 replay(s) could not be read (a replay that can't be decoded is tried again after a month, anything else next run).`);
    await writeInputsIndex();
  }
  // 5. YouTube videos per edition.
  if (!process.argv.includes('--sheets')) {
    try {
      const prevVideos = await readJson(`${OUT}/videos.json`, {});
      const v = await updateVideos(prevVideos);
      const { updatedAt, ...prevComparable } = prevVideos;
      if (JSON.stringify(prevComparable) !== JSON.stringify(v)) {
      await writeJson(`${OUT}/videos.json`, { ...v, updatedAt: now });
      const fresh = Object.keys(v.videos).filter((id) => !(prevComparable.videos || {})[id]).length;
      REPORT.changes.push(fresh ? `${fresh} new video${fresh > 1 ? 's' : ''}` : 'video links updated');
    }
      const unmatched = Object.entries(v.videos).filter(([, x]) => !videoEdition(x.title, x.published)).map(([, x]) => x.title);
      console.log(`videos: ${Object.keys(v.videos).length} known, matched ${Object.entries(v.editions).map(([k, e]) => `${k} ${Object.keys(e).length}`).join(', ') || 'none'}` + (unmatched.length ? `; not matched: ${unmatched.slice(0, 8).join(' | ')}` : ''));
    } catch (err) {
      failures++;
      REPORT.problems.push(`YouTube videos could not be read (${err.message}); kept the previous file.`);
      console.warn(`videos: kept the previous file (${err.message})`);
    }
  }
  // 6. Discord avatars (one Worker pass per run instead of one per visitor).
  try {
    const prevAvatars = await readJson(`${OUT}/avatars.json`, {});
    const av = await updateAvatars(prevAvatars, { refresh: process.argv.includes('--refresh-avatars') });
    const { updatedAt, ...prevComparable } = prevAvatars;
    // The site's own copies (data/avatars/<id>.webp). Trouble here never fails the run: the old files stay.
    let local = prevAvatars.local || {};
    try {
      const files = await saveAvatarFiles(av.avatars, local);
      local = files.local;
      console.log(`avatar files: ${Object.keys(local).length} saved, ${files.fetched} downloaded, ${files.failed} failed, ${files.removed} removed`);
    } catch (err) { REPORT.notes.push(`avatars: picture files not updated (${cleanText(err.message)}); kept the previous ones.`); }
    const next = { players: av.players, avatars: av.avatars, local };
    // only rewrite the file when something changed, so a run without changes makes no commit
    if (JSON.stringify(prevComparable) !== JSON.stringify(next)) {
      await writeJson(`${OUT}/avatars.json`, { ...next, updatedAt: now });
      REPORT.changes.push('Discord pictures updated');
    }
    console.log(`avatars: ${Object.keys(av.players).length} players, ${Object.values(av.avatars).filter(Boolean).length} pictures (${av.calls} Worker calls)`);
  } catch (err) {
    failures++;
    REPORT.problems.push(`Discord avatars could not be read from the Worker (${err.message}); kept the previous file.`);
    console.warn(`avatars: kept the previous file (${err.message})`);
  }
  // 7. Missing results: a Saturday edition whose results still aren't in by the next day is reported.
  try {
    const schedule = readSchedule(await readFile('assets/js/01-config.js', 'utf8'));
    const want = expectedEditions(schedule, new Date()), have = datasets.s3 ? datasets.s3.editions.length : 0;
    if (want > have) REPORT.problems.push(`Season 3 should have ${want} edition(s) by now but has ${have}. Add the latest results to the Season 3 sheet (or make the TAS Exchange times public).`);
  } catch (err) { REPORT.warnings.push(`Could not check the Season 3 schedule (${err.message}).`); }
  await writeJson(`${OUT}/updated.json`, { at: now });
  if (failures) console.log(`${failures} source(s) failed; their previous data was kept.`);
  await writeReport(now);
}

function selftest() {
  const assert = (c, m) => { if (!c) throw new Error('selftest: ' + m); };
  const gviz = `/*O_o*/\n${GVIZ_CALLBACK}({"version":"0.6","status":"ok","table":{"cols":[{"label":"👥: 2"},{"label":"Sneak"},{"label":"Rio"}],"rows":[{"c":[{"v":1},{"v":1},{"v":2}]},{"c":[{"v":2},null,{"v":1}]},{"c":[{"v":3},null,null]}]}});`;
  const g = parseGvizText(gviz);
  assert(g.players.join() === 'Sneak,Rio' && g.editions.length === 2 && g.editions[1].results.Rio === 1, 'gviz');
  const c = buildDatasetFromGrid(parseCsvGrid('"👥: 2",Sneak,"Ri,o"\n1,1,2\n2,,1\n3,,\n'));
  assert(c.players[1] === 'Ri,o' && c.editions.length === 2, 'csv');
  const html = '<title>SpeedTAS S3 #4 | TMTAS Exchange</title><table><tr><th>Pos</th></tr><tr><td>#1</td><td><a>Sneak</a></td><td>41.23</td></tr><tr><td>2</td><td>Rio</td><td>Hidden</td></tr></table>';
  assert(extractTitle(html) === 'SpeedTAS S3 #4', 'title');
  const r = parseEventResults(html);
  assert(r.length === 1 && r[0].entrant === 'Sneak' && r[0].time === '41.23', 'results');
  const hiddenRows = '<tr><td>749</td><td>Hidden</td><td>7 February 2030 at 18:31</td></tr>';
  assert(parseEventPage(hiddenRows).results.length === 0 && parseEventPage(hiddenRows + html).hidden === 2 && parseEventPage(hiddenRows + html).results.length === 1, 'hidden rows are not results');
  assert(toSeconds('41.23') === 41.23 && toSeconds('1:02.50') === 62.5 && toSeconds('6:34:35.87') > 23675 && toSeconds('7 February') === null && toSeconds('Hidden') === null, 'times');
  assert(EVENT_SETS.s3.test('SpeedTAS S3 #4') && !EVENT_SETS.s3.test('SpeedTAS S30 #4') && EVENT_SETS.s2.test('SpeedTAS Season2 #30') && !EVENT_SETS.s3.test('SpeedTAS Season2 #30'), 'patterns');
  const row = '<tr><td>#1</td><td><a href="/profile/Rio">Rio</a></td><td>20.43</td><td>-</td><td>21 Nov</td><td><a href="/events/263/replays/2004/download" download>x</a></td></tr>';
  assert(parseEventResults(row)[0].replay === 2004, 'replay id');
  // The page data TAS Exchange sends now (copied from a real event page, shortened): a JavaScript literal in the start script.
  const run1 = (id, time, author, more = 'status:"active",disqualification_reason:null') => `{id:${id},time:${time},input_count:null,date:1794167972,${more},author:"${author}",originalOrder:true,authors:[{username:"${author}"}],isCurrentUser:false,user_key:0}`;
  const live = (runs, { end = 1794168300, download = 1 } = {}) => `<title>SpeedTAS TM20 #4 | TMTAS Exchange</title><p>event:{id:1},replays:[]</p><script>__sveltekit_x = {}; kit.start(app, element, {data:[{"type":"data","data":{event:{id:258,name:"SpeedTAS TM20 #4",description:"1 Hour to TAS\\n\\"event:{id:9},replays:[]\\" \\u003Cb>",start_time:1794164400,end_time:${end},replays_visible:1,allow_replay_download:${download},event_type_config:null,game:"tm2020",creator_username:"Kristiano"},replays:[${runs.join(',')}],ownSubmission:null,userIsAdmin:false},"uses":{"params":["id"]}}]});</script>`;
  const board = live([run1(1953, 15735, 'Sneak'), run1(1947, 15887, 'Thoman'), run1(1942, 16022, 'Sneak'), run1(1960, 15000, 'Cheat', 'status:"disqualified",disqualification_reason:"noseboost"'), run1(1961, 15001, 'Odd', 'status:"pending",disqualification_reason:null')]);
  const readBoard = readEventPage(board);
  assert(JSON.stringify(readBoard.results) === '[{"pos":1,"entrant":"Sneak","time":"15.73","replay":1953},{"pos":2,"entrant":"Thoman","time":"15.88","replay":1947}]', 'page data: best run per player, disqualified runs left out');
  assert(readBoard.left.map((r) => `${r.name} ${r.status}`).join() === 'Cheat disqualified,Odd pending' && !readBoard.open && !readBoard.hidden, 'page data: runs left out are named');
  assert(extractHost(board) === 'Kristiano' && readEventData(board).event.description.endsWith('<b>'), 'page data: host and text');
  assert(!('replay' in readEventPage(live([run1(1, 15735, 'Sneak')], { download: 0 })).results[0]), 'page data: no replay id without downloads');
  const hiddenBoard = readEventPage(live([run1(1, 'null', 'Sneak'), run1(2, 'null', 'Rio')]));
  assert(!hiddenBoard.results.length && hiddenBoard.hidden === 2, 'page data: hidden times');
  assert(readEventPage(board, new Date(1794168299e3)).open && !readEventPage(board, new Date(1794168300e3)).open, 'page data: event still running');
  assert(readEventPage('<title>x</title><main>new layout</main>').unreadable && !readEventPage(html).unreadable, 'page data: unknown layout noticed');
  assert(boardTime(14540) === '14.54' && boardTime(17589) === '17.58' && boardTime(111710) === '1:51.71' && boardTime(23675870) === '6:34:35.87' && boardTime(60005) === '1:00.00', 'page data: times');
  const throws = (s) => { try { readLiteral(s); return false; } catch { return true; } };
  assert(readLiteral('{a:[1,-2.5,"\\u0041\\n",null,void 0]}').value.a[2] === 'A\n' && ['alert(1)', '{a:f()}', '{a:1', '"abc', '{a:x}', '[1 2]', '1..toString()', 'null.x'].every(throws), 'literal reader refuses code');
  assert(inputsToScript([{ time: 0, action: 'press', value: 'up' }, { time: 750, action: 'steer', value: '963' }]) === '0 press up\n0.75 steer 963\n', 'inputs');
  const evs = { s2: { '1': { results: [{ pos: 1, entrant: 'MidnightEuphoria', time: '10.00' }, { pos: 2, entrant: 'Rio', time: '10.50' }] } },
                s3: { '1': { results: [{ pos: 1, entrant: 'Rio', time: '9.10' }, { pos: 2, entrant: 'MidnightEuphoria', time: '9.10' }, { pos: 3, entrant: 'NewGuy', time: '9.90' }] } } };
  const ds = { s2: { editions: [{ edition: '1', results: { Midnight: 1, Rio: 2 } }], players: ['Midnight', 'Rio'] }, s3: { editions: [], players: [] } };
  const al = learnAliases(evs, ds);
  assert(al.midnighteuphoria === 'Midnight', 'alias learning');
  const imp = autoImport(ds.s3, evs.s3, al, ['Midnight', 'Rio']);
  assert(imp.added[0] === '1' && imp.data.editions[0].results.Rio === 1 && imp.data.editions[0].results.Midnight === 1 && imp.data.editions[0].results.NewGuy === 3 && imp.data.editions[0].auto, 'auto import (ties share a place)');
  assert(imp.ties.length === 1 && imp.ties[0] === '#1 Rio and Midnight (9.10)', 'auto import lists ties');
  assert(autoImport({ editions: [{ edition: '1', results: { X: 1 } }], players: ['X'] }, evs.s3, al, ['X']).added.length === 0, 'sheet wins');
  const run = (entrant, time) => ({ entrant, time }), importOf = (results, extra = {}) => autoImport({ editions: [], players: [] }, { '1': { results, ...extra } }, al, ['Rio', 'Sneak', 'Thoman']);
  const host = importOf([run('Rio', '17.25'), run('Kristiano', '17.49'), run('Sneak', '17.94')]);
  assert(!host.added.length && host.held.length === 1 && /^#1 \(Kristiano, 17\.49\)$/.test(host.held[0]), "auto import: a run under the host's name holds the edition back");
  const twice = importOf([run('Rio', '10.00'), run('Rio', '10.10'), run('Sneak', '10.20'), run('Thoman (late upload)', '10.30'), run('New (late upload)', '10.40')]);
  assert(JSON.stringify(twice.data.editions[0].results) === '{"Rio":1,"Sneak":2,"Thoman":3,"New":4}' && twice.unknown.join() === 'New', 'auto import: double entries and "(late upload)"');
  assert(!importOf([run('Rio', '10.00'), run('Sneak', '10.20')], { hidden: true }).added.length, 'auto import: waits while some times are hidden');
  assert(editionFromMapName('SpeedTAS 2 #7') === '7' && editionFromMapName('SpeedTAS nº12') === '12' && editionFromMapName('SpeedTAS n43') === '43' && editionFromMapName('SpeedTAS nº4 Mini_Trial') === '4' && editionFromMapName(' SpeedTAS GS Edition') === null && editionFromMapName('SpeedTAS #100') === '100', 'map names');
  assert(JSON.stringify(videoEdition('SpeedTAS 2 #26', '2026-11-01')) === '{"set":"s2","ed":"26"}', 'video title s2');
  assert(JSON.stringify(videoEdition('SpeedTAS Season 3 #4 | Results')) === '{"set":"s3","ed":"4"}', 'video title season 3');
  assert(JSON.stringify(videoEdition('SpeedTAS TM20 #2')) === '{"set":"tm20","ed":"2"}', 'video title tm20');
  assert(JSON.stringify(videoEdition('SpeedTAS #5', '2027-03-01')) === '{"set":"s3","ed":"5"}', 'video title no season after S3 start');
  assert(JSON.stringify(videoEdition('🏆 SpeedTAS 26', '2026-11-13')) === '{"set":"s2","ed":"26"}', 'channel title s2');
  assert(JSON.stringify(videoEdition('🏆 SpeedTAS 17 | Triple Crown', null)) === '{"set":"s2","ed":"17"}', 'channel title with subtitle');
  assert(JSON.stringify(videoEdition('🏆 The First TM20 SpeedTAS', '2026-09-25')) === '{"set":"tm20","ed":"1"}', 'channel title tm20 first');
  assert(JSON.stringify(videoEdition('🏆 SpeedTAS 3', '2027-02-08')) === '{"set":"s3","ed":"3"}', 'channel title after S3 start');
  assert(videoEdition('Trackmania vlog', '2026-01-01') === null, 'unrelated video');
  const prevS2 = { editions: [{ edition: '1', results: { A: 1 } }, { edition: '2', results: { A: 1 } }], players: ['A'] };
  assert(!guardDataset('s2', { editions: [{ edition: '1', results: { A: 1 } }], players: ['A'] }, prevS2).take, 'guard: lost edition');
  assert(guardDataset('s2', { editions: [{ edition: '1', results: { A: 1 } }], players: ['A'] }, prevS2, true).take, 'guard: allow removals');
  assert(!guardDataset('s3', { editions: [], players: [] }, prevS2).take, 'guard: empty sheet');
  assert(guardDataset('s3', { editions: [{ edition: '1', results: { A: 1 } }], players: ['A'] }, { editions: [{ edition: '1', results: { A: 1 }, auto: true }, { edition: '2', results: { A: 1 }, auto: true }], players: ['A'] }).take, 'guard: auto editions may go');
  assert(guardDataset('s3', { editions: [{ edition: '1', results: { A: 0 } }], players: ['A'] }, null).warnings.length === 2, 'guard: bad placement warnings');
  assert(!guardDataset('s3', { editions: [{ edition: '1', results: { A: 1 } }, { edition: '1', results: { A: 1 } }], players: ['A'] }, null).take, 'guard: an edition typed twice');
  assert(datasetChanges('s3', prevS2, { editions: [...prevS2.editions, { edition: '3', results: { B: 1 } }], players: ['A', 'B'] }).join('|') === 's3 #3 added|s3 new player: `B`', 'changes');
  assert(MAP_SEARCH.s3.name.test('SpeedTAS 3 #4') && MAP_SEARCH.s3.name.test('SpeedTAS S3 #12') && !MAP_SEARCH.s3.name.test('SpeedTAS 2 #3') && !MAP_SEARCH.s3.name.test('SpeedTAS 30 #3'), 'S3 map names');
  const sched = readSchedule(`s3: {label: 'Season 3', short: 'S3', bestOf: 9, editions: 12, start: '2030-01-05'}\n const SCHEDULE_BREAKS = ['2030-01-19'];\n const EDITION_HOUR_LISBON = 18;`);
  assert(sched && sched.total === 12 && sched.start === '2030-01-05' && sched.breaks[0] === '2030-01-19' && sched.hour === 18, 'schedule parse');
  assert(expectedEditions(sched, new Date('2030-01-05T20:00:00Z')) === 0, 'expected: edition day itself');
  assert(expectedEditions(sched, new Date('2030-01-06T14:00:00Z')) === 1, 'expected: next day');
  assert(expectedEditions(sched, new Date('2030-01-20T14:00:00Z')) === 2, 'expected: break skipped');
  assert(expectedEditions(sched, new Date('2026-11-27T12:00:00Z')) === 0, 'expected: before the season');
  assert(validTm2020Script('0 seed 31893439\n0 accel 1\n280 steer 1\n290 steer -9\n300 steer left\n500 flags 2\n900 respawn\n'), 'tm2020 script ok');
  assert(!validTm2020Script('0 steer -55685\n0 press up\n0.01 steer 58323\n'), 'tmnf script is not tm2020');
  assert(!validTm2020Script('0 seed 5\n'), 'seed only');
}

/* Robot logic with mocked fetches (no network): retries, event scan, hidden results, maps, decoder, report text. */
async function selftestRobot() {
  const assert = (c, m) => { if (!c) throw new Error('selftest: ' + m); };
  const realFetch = globalThis.fetch;
  const saved = JSON.stringify(REPORT);
  try {
    // HTTP: timeout on every request; 429/503 retried once after Retry-After (a minute at most).
    assert(retryAfterMs('3') === 3000 && retryAfterMs(null) === 2000 && retryAfterMs(new Date(Date.now() + 5000).toUTCString()) > 3000, 'retry-after');
    let calls = [];
    const reply = (status, headers = {}, body = '') => new Response(body, { status, headers });
    globalThis.fetch = async (url, opts) => { calls.push(opts); return calls.length === 1 ? reply(429, { 'retry-after': '0' }) : reply(200, {}, 'ok'); };
    let res = await get('https://example.invalid/');
    assert(res.status === 200 && calls.length === 2 && calls[0].signal instanceof AbortSignal && calls[0].headers['User-Agent'], 'get: 429 retried once, with timeout');
    calls = [];
    globalThis.fetch = async (url, opts) => { calls.push(opts); return reply(503, { 'retry-after': '0' }); };
    res = await get('https://example.invalid/');
    assert(res.status === 503 && calls.length === 2, 'get: only one retry');
    calls = [];
    globalThis.fetch = async (url, opts) => { calls.push(opts); return reply(429, { 'retry-after': '3600' }); };
    res = await get('https://example.invalid/');
    assert(res.status === 429 && calls.length === 1, 'get: long Retry-After is not waited for');
    globalThis.fetch = realFetch;

    // Hidden results: old "checks" entries get a fresh window; re-read for 14 days after first seen, then left alone.
    const now = new Date('2026-12-17T12:00:00Z');
    const old = { s2: { '13': { id: 55, title: 'SpeedTAS Season2 #13', results: [], checks: 4 }, '1': { id: 40, title: 'x', results: [{ pos: 1 }], checks: 1 } } };
    migrateEventState(old, now);
    assert(old.s2['13'].firstSeen === '2026-12-17' && !('checks' in old.s2['13']) && !('checks' in old.s2['1']) && !old.s2['1'].firstSeen, 'migrate checks');
    assert(wantsResults({ results: [], firstSeen: '2026-12-04' }, now) && !wantsResults({ results: [], firstSeen: '2026-12-02' }, now) && !wantsResults({ results: [{}] }, now) && wantsResults({ results: [{}], firstSeen: '2026-12-10' }, now), 'retry window');
    const junk = migrateEventState({ s2: { '5': { id: 45, results: [{ pos: 749, entrant: 'Hidden', time: '7 February 2026 at 19:01' }], replaysChecked: true } } }, now).s2['5'];
    assert(!junk.results.length && junk.firstSeen === '2026-12-17' && wantsResults(junk, now), 'migrate stored "Hidden" rows');

    // Event scan: errors (5xx, 403, network) are remembered and retried; ids are only passed when they answered 200/404.
    const page = (title, rows = '') => `<title>${title} | TMTAS Exchange</title><table>${rows}</table>`;
    const row = '<tr><td>#1</td><td>Rio</td><td>20.43</td></tr><tr><td>2</td><td>Sneak</td><td>20.50</td></tr>';
    let site = { 300: page('SpeedTAS S3 #1'), 301: { error: 503 }, 302: page('SpeedTAS S3 #2', row), 303: { error: 403 } };
    const fetchPage = async (id) => { const p = site[id]; return p === undefined ? { missing: true } : typeof p === 'string' ? { html: p } : p; };
    const state = { titles: { 300: 'SpeedTAS S3 #1' }, pages: {} };
    const events = { s3: { '1': { id: 300, title: 'SpeedTAS S3 #1', results: [], firstSeen: '2026-12-10' } } };
    site[300] = page('SpeedTAS S3 #1', row);
    await updateEvents(state, events, { fetchPage, now });
    assert(state.retry[301] === 1 && state.retry[303] === 1 && state.titles[302] === 'SpeedTAS S3 #2' && !state.titles[301], 'scan: errored ids remembered');
    assert(events.s3['1'].results.length === 2 && events.s3['2'].results.length === 2, 'scan: hidden results re-read');
    site = { 300: site[300], 301: page('SpeedTAS S3 #3', row), 302: site[302], 303: undefined };
    state.pages = {};
    await updateEvents(state, events, { fetchPage, now });
    assert(state.titles[301] === 'SpeedTAS S3 #3' && !Object.keys(state.retry).length && events.s3['3'].id === 301, 'scan: retried ids picked up');
    // Corrections: a recent event is read again; a removed run goes, a board hidden again keeps its results; a draft
    // event that gets its real title later is found; an event that never shows times is reported.
    const row3 = (p, n, t) => `<tr><td>#${p}</td><td>${n}</td><td>${t}</td></tr>`;
    site = { 400: page('SpeedTAS S3 #7', row3(1, 'Cheat', '9.00') + row3(2, 'Rio', '10.00')), 401: page('Draft') };
    const fixState = { titles: { 399: 'old' }, pages: {} }, fixEvents = {};
    const scan = async (at = now) => { fixState.pages = {}; return updateEvents(fixState, fixEvents, { fetchPage, now: at }); };
    await scan();
    site = { 400: page('SpeedTAS S3 #7', row3(1, 'Rio', '10.00') + row3(2, 'Sneak', '10.50')), 401: page('SpeedTAS S3 #8', row3(1, 'Hidden', '7 February 2030 at 18:31')) };
    await scan();
    assert(fixEvents.s3['7'].results.map((r) => r.entrant).join() === 'Rio,Sneak', 'scan: corrected results are picked up');
    assert(fixEvents.s3['8'].id === 401 && fixEvents.s3['8'].hidden && !fixEvents.s3['8'].results.length, 'scan: renamed event found, hidden times waited for');
    site[400] = page('SpeedTAS S3 #7', row3(1, 'Hidden', '7 February 2030 at 18:31'));
    assert(!(await scan()).stuck.length && fixEvents.s3['7'].results.length === 2 && !fixEvents.s3['7'].hidden, 'scan: a board hidden again keeps its results');
    const late = await scan(new Date('2026-12-26T12:00:00Z'));
    assert(late.stuck.length === 1 && late.stuck[0].ed === '8', 'scan: an event without results for long is reported');
    site[401] = page('SpeedTAS S3 #8', row);
    await scan();
    assert(fixEvents.s3['8'].results.length === 2 && !fixEvents.s3['8'].hidden, 'scan: hidden times read once public');
    // An edition number corrected on the event: the entry moves with its results, and the freed number can be used again.
    const nextEvent = { s3: { '4': { id: 420, title: 'SpeedTAS S3 #4', firstSeen: '2026-12-16', results: [{ pos: 1, entrant: 'Rio', time: '10.00' }] } } };
    const nextState = { titles: { 420: 'SpeedTAS S3 #4' }, pages: {} };
    site = { 420: page('SpeedTAS S3 #5', row), 421: page('SpeedTAS S3 #4', row3(1, 'Sneak', '11.00')) };
    await updateEvents(nextState, nextEvent, { fetchPage, now });
    assert(nextEvent.s3['5'].id === 420 && nextEvent.s3['5'].results.length === 2 && nextEvent.s3['5'].firstSeen === '2026-12-16' && nextEvent.s3['4'].id === 421, 'scan: corrected edition number');
    // Page data: nothing is taken from a running event, even with public times; a page nobody can read is reported.
    const dataPage = (title, end, runs) => `<title>${title} | TMTAS Exchange</title><script>kit.start({data:[{event:{id:1,name:"x",end_time:${end},allow_replay_download:1,creator_username:"Kristiano"},replays:[${runs.map(([n, t], i) => `{id:${i + 1},time:${t},status:"active",disqualification_reason:null,author:"${n}"}`).join(',')}]}]})</script>`;
    const at = now.getTime() / 1000, both = [['Rio', 10000], ['Sneak', 10500]];
    site = { 430: dataPage('SpeedTAS S3 #1', at + 600, both), 431: '<title>SpeedTAS S3 #2 | TMTAS Exchange</title><main>by</main>' };
    const runState = { titles: { 429: 'old' }, pages: {} }, runEvents = {};
    REPORT.attention = [];
    await updateEvents(runState, runEvents, { fetchPage, now });
    assert(!runEvents.s3['1'].results.length && runEvents.s3['1'].hidden, 'scan: a running event is not imported');
    assert(REPORT.attention.some((w) => /no results could be read.*s3 #2 \(event 431\)/.test(w)), 'scan: unreadable page reported');
    runState.pages = {}; REPORT.attention = [];
    await updateEvents(runState, runEvents, { fetchPage, now: new Date(now.getTime() + 3600e3) });
    assert(runEvents.s3['1'].results.length === 2 && !runEvents.s3['1'].hidden, 'scan: read once the event has ended');
    assert(REPORT.attention.some((w) => /no "by <host> ·" line.*431/.test(w)), 'host: a missing host line stays reported on later runs');

    // Event hosts: only EVENT_HOSTS feed standings; a foreign host is skipped (and stays skipped), a missing host line is kept.
    const hosted = (title, host, rows = row) => `<title>${title} | TMTAS Exchange</title><h1>${title}</h1><p>${title} by <a href="/users/1">${host}</a> · TMNF / TMUF</p><table>${rows}</table>`;
    assert(extractHost(hosted('SpeedTAS Season2 #45', 'Kristiano')) === 'Kristiano' && extractHost(page('SpeedTAS S3 #1')) === '', 'host: parsed');
    site = { 310: hosted('SpeedTAS S3 #4', 'KRISTIANO'), 311: hosted('SpeedTAS S3 #5', 'Kristiano'), 312: hosted('SpeedTAS S3 #5', 'Imposter'), 313: page('SpeedTAS S3 #6', row) };
    const hostState = { titles: { 309: 'old' }, pages: {} };
    const hostEvents = { s3: { '9': { id: 200, title: 'SpeedTAS S3 #9', results: [{ pos: 1 }] } } };
    REPORT.warnings = [];
    await updateEvents(hostState, hostEvents, { fetchPage, now });
    assert(hostEvents.s3['4'].id === 310, 'host: allowed host, case ignored');
    assert(hostEvents.s3['5'].id === 311 && hostState.hosts[312] === 'Imposter' && REPORT.warnings.some((w) => /event 312 `SpeedTAS S3 #5` is hosted by `Imposter`.*EVENT_HOSTS/.test(w)), 'host: foreign host skipped');
    assert(hostEvents.s3['6'].id === 313 && REPORT.attention.some((w) => /no "by <host> ·" line.*313/.test(w)) && hostEvents.s3['9'].id === 200, 'host: missing host kept, stored events kept');
    hostState.pages = {}; REPORT.warnings = [];
    await updateEvents(hostState, hostEvents, { fetchPage, now });
    assert(hostEvents.s3['5'].id === 311 && !REPORT.warnings.some((w) => /Imposter/.test(w)), 'host: skipped event stays skipped');
    REPORT.attention = [];
    site[314] = hosted('SpeedTAS S3 #10', 'Imposter'); hostState.pages = {};
    await updateEvents(hostState, hostEvents, { fetchPage, now });
    assert(!hostEvents.s3['10'] && REPORT.attention.some((w) => /event 314 .*Imposter/.test(w)), 'host: a new edition by someone else asks for a look');
    const refused = async () => ({ error: 403 });
    let threw = '';
    await updateEvents({ titles: { 300: 'x' }, pages: {} }, {}, { fetchPage: refused, now }).catch((e) => { threw = e.message; });
    assert(/refused every request/.test(threw), 'scan: all 403 flagged');

    // TM2020 replays that can't be decoded are left alone for a month; a server error is tried again on the next run.
    const missing = {}, tmEvs = { '1': { id: 9, results: [{ replay: 900000001 }, { replay: 900000002 }, { replay: 900000003 }] } };
    let downloads = 0;
    globalThis.fetch = async (url) => { downloads++; return /900000003/.test(url) ? reply(500) : reply(200, {}, 'x'); };
    const getDecoder = async () => async () => { throw Object.assign(new Error('bad replay'), { replay: true }); };
    const quiet = console.warn; console.warn = () => {};
    const firstTry = await saveTm2020Inputs(tmEvs, 10, { missing, monthAgo: '2000-01-01', getDecoder });
    const again = await saveTm2020Inputs(tmEvs, 10, { missing, monthAgo: '2000-01-01', getDecoder });
    console.warn = quiet;
    assert(firstTry.failed === 3 && Object.keys(missing).sort().join() === 'tm20-900000001,tm20-900000002' && again.failed === 1 && again.unavailable === 2 && downloads === 4, 'tm2020 inputs: broken replays remembered');
    globalThis.fetch = realFetch;

    // Maps: a TAS Exchange outage keeps the previous TAS records; look-alike maps by other authors are skipped.
    const track = (id, name, author) => ({ TrackId: id, TrackName: name, Authors: [{ User: { Name: author } }], HasThumbnail: false });
    globalThis.fetch = async () => reply(200, {}, JSON.stringify({ Results: [track(5, 'SpeedTAS 3 #1', 'imposter'), track(9, 'SpeedTAS 3 #1', 'kristian55'), track(7, 'SpeedTAS 3 #2', 'Kristian55')], More: false }));
    const prevMaps = { s1: { '1': { tmx: 1, name: 'SpeedTAS #1', tas: { track: 11, time: '9.99', by: 'Rio' } } }, tm20: { '1': { name: 'SpeedTAS #1', tas: { track: 3 } } } };
    const maps = await updateMaps(prevMaps, { fetchTas: async () => { throw new Error('HTTP 502'); }, fetchPackFn: async (pack) => (pack === MAP_PACKS.s1 ? [track(1, 'SpeedTAS #1', 'kristian55')] : []) });
    assert(maps.s1['1'].tas && maps.s1['1'].tas.time === '9.99' && maps.tm20['1'].tas.track === 3, 'maps: TAS records kept on outage');
    assert(maps.s3['1'].tmx === 9 && maps.s3['2'].tmx === 7 && REPORT.warnings.some((w) => /skipped `SpeedTAS 3 #1` by `imposter`/.test(w)), 'maps: S3 author filter');
    const tm20 = await updateMaps({}, { fetchTas: async () => [{ tmx_exchange: 'tm2020', track_name: 'SpeedTAS #5', track_author: 'someone' }, { tmx_exchange: 'tm2020', track_name: 'SpeedTAS #5', track_author: 'kristiano55', tas_time: '1.00', track_id: 8 }], fetchPackFn: async () => [] });
    assert(tm20.tm20['5'].tas.track === 8 && tm20.tm20['5'].authors[0] === 'kristiano55', 'maps: TM2020 author filter');
    assert(byExpectedAuthor(['Kristian55'], ['kristian55']) && !byExpectedAuthor(['x'], ['kristian55']) && byExpectedAuthor([], null), 'author match');
    globalThis.fetch = realFetch;

    // Discord pictures: known players keep theirs except in the weekly refresh; new players are looked up.
    globalThis.fetch = async (url) => reply(200, {}, JSON.stringify(/\/players$/.test(url) ? { players: { Rio: '111111111111111111', New: '222222222222222222' } }
      : { avatars: Object.fromEntries(decodeURIComponent(url.split('ids=')[1]).split(',').map((id) => [id, 'fresh'])) }));
    const known = { avatars: { '111111111111111111': 'kept' } };
    assert(JSON.stringify((await updateAvatars(known, { refresh: false })).avatars) === '{"111111111111111111":"kept","222222222222222222":"fresh"}', 'avatars: only new players between refreshes');
    assert((await updateAvatars(known)).avatars['111111111111111111'] === 'fresh', 'avatars: weekly refresh');
    globalThis.fetch = realFetch;

    // Avatar files: downloaded when the hash changed or the file is missing; a failure keeps the old copy; >200 KB
    // skipped; files of players without a picture deleted.
    assert(avatarHash('https://cdn.discordapp.com/avatars/123456789012345678/a_0123abcd0123abcd.gif?size=128') === 'a_0123abcd0123abcd' && avatarHash('https://cdn.discordapp.com/embed/avatars/1.png') === null && avatarHash(null) === null, 'avatar hash');
    const avDir = await mkdtemp(join(tmpdir(), 'speedtas-av-'));
    try {
      const av = (id, h) => `https://cdn.discordapp.com/avatars/${id}/${h}.png?size=128`;
      const webp = (n) => reply(200, { 'content-type': 'image/webp' }, Buffer.alloc(n, 7));
      await writeFile(join(avDir, '111111111111111111.webp'), 'old1');
      await writeFile(join(avDir, '222222222222222222.webp'), 'old2');
      await writeFile(join(avDir, '333333333333333333.webp'), 'old3');
      await writeFile(join(avDir, '444444444444444444.webp'), 'gone');
      const asked = [];
      globalThis.fetch = async (url) => {
        asked.push(url);
        if (/\/222222222222222222\//.test(url)) return reply(500);
        if (/\/666666666666666666\//.test(url)) return webp(AVATAR_MAX_BYTES + 1);
        return webp(100);
      };
      REPORT.notes = [];
      const files = await saveAvatarFiles({
        '111111111111111111': av('111111111111111111', 'aaaaaaaa'), // unchanged: not downloaded
        '222222222222222222': av('222222222222222222', 'bbbbbbb2'), // changed, download fails: old copy kept
        '333333333333333333': 'https://cdn.discordapp.com/embed/avatars/0.png', // default picture now: file deleted
        '555555555555555555': av('555555555555555555', 'cccccccc'), // new player
        '666666666666666666': av('666666666666666666', 'dddddddd'), // too big
      }, { '111111111111111111': 'aaaaaaaa', '222222222222222222': 'bbbbbbb1', '333333333333333333': 'eeeeeeee', '444444444444444444': 'ffffffff' }, { dir: avDir });
      const left = (await readdir(avDir)).sort().join();
      assert(JSON.stringify(files.local) === JSON.stringify({ '111111111111111111': 'aaaaaaaa', '222222222222222222': 'bbbbbbb1', '555555555555555555': 'cccccccc' }), 'avatar files: local map');
      assert(left === '111111111111111111.webp,222222222222222222.webp,555555555555555555.webp', 'avatar files: on disk ' + left);
      assert(await readFile(join(avDir, '222222222222222222.webp'), 'utf8') === 'old2' && (await readFile(join(avDir, '555555555555555555.webp'))).length === 100, 'avatar files: contents');
      assert(asked.length === 3 && asked.every((u) => /\.webp\?size=128$/.test(u)), 'avatar files: only changed pictures fetched, as 128 px webp');
      assert(files.failed === 2 && files.removed === 2 && REPORT.notes.some((n) => /2 picture\(s\) not downloaded.*222222222222222222 \(HTTP 500/.test(n)), 'avatar files: report note');
    } finally { globalThis.fetch = realFetch; await rm(avDir, { recursive: true, force: true }); }

    // TM2020 decoder: recorded on first sight, not run when it changes unless trusted.
    const first = checkDecoder('export { a as decodeTm2020Inputs }', null);
    assert(first.run && first.record.sha256.length === 64, 'decoder: first');
    assert(checkDecoder('export { a as decodeTm2020Inputs }', first.record).run && !checkDecoder('export { a as decodeTm2020Inputs }', first.record).record, 'decoder: same');
    const changed = checkDecoder('evil()', first.record);
    assert(!changed.run && /changed/.test(changed.problem), 'decoder: changed is not run');
    assert(checkDecoder('evil()', first.record, true).run, 'decoder: trusted');

    // Run report: names can't mention, link or inject HTML.
    assert(safeName('@everyone [x](y) <b>`') === '`everyone x(y) b`', 'safe names');
    // Link previews: no emoji, and "$" in a name survives the meta tag update.
    const og = await import('./og-image.mjs');
    // The preview picture scores like the site: same points table (assets/js/01-config.js).
    const sitePoints = Object.fromEntries([...(await readFile('assets/js/01-config.js', 'utf8')).match(/TMNF_POINTS = \{([^}]*)\}/)[1].matchAll(/(\d+):\s*(\d+)/g)].map((m) => [m[1], +m[2]]));
    assert(JSON.stringify(sitePoints) === JSON.stringify(og.POINTS), 'points table: site and preview picture agree');
    const st = (eds) => og.standings({ players: [], editions: eds.map((results, i) => ({ edition: String(i + 1), results })) }, null).map((p) => `${p.name}${p.points}`).join();
    assert(st([{ Y: 2, X: 1 }, { Y: 3, X: 6 }]) === 'X13,Y13', 'season tie-break: more wins first');
    assert(st([{ B: 3, A: 2 }, { B: 4, A: 2 }, { B: 6 }]) === 'A14,B14', 'season tie-break: then more 2nds');
    const d = og.descriptionFor({ info: { label: 'Season 2' }, ranked: [{ name: 'A$1', points: 9 }, { name: 'B', points: 5 }], editionsRun: 2, final: true });
    assert(/^Season 2 final standings: 1st A\$1 9, 2nd B 5\./.test(d) && !/\p{Extended_Pictographic}/u.test(d), 'og description');
    const meta = og.applyMeta('<meta property="og:description" content="old"><meta name="twitter:description" content="old">', { img: 'i', site: 's', description: 'P$1 $& $$' });
    assert(meta === '<meta property="og:description" content="P$1 $&amp; $$"><meta name="twitter:description" content="P$1 $&amp; $$">', 'og meta replacer');
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(REPORT, JSON.parse(saved));
  }
  console.log('selftest ok');
}

/* --probe-maps: checks the TMX name search against Season 2's pack (both should find the same maps). Writes nothing. */
async function probeMaps() {
  const pack = await fetchPack(MAP_PACKS.s2);
  const byName = await searchTracks({ query: 'SpeedTAS 2', name: /^\s*SpeedTAS\s*2\s*#\s*0*(\d+)\b/i });
  const packIds = new Set(pack.map((t) => t.TrackId)), found = Object.values(byName).map((t) => t.TrackId);
  console.log(`probe: pack has ${pack.length} maps, name search found ${found.length}, ${found.filter((id) => packIds.has(id)).length} of them in the pack`);
  const s3 = await searchTracks(MAP_SEARCH.s3);
  console.log(`probe: Season 3 maps on TMX so far: ${Object.keys(s3).length}`);
}

// Only act when run as a script (node scripts/update-data.mjs ...), never when another script imports it.
const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (!isCli) { /* imported: functions only */ }
else if (process.argv.includes('--selftest')) { selftest(); selftestRobot().catch((err) => { console.error(err); process.exit(1); }); }
else if (process.argv.includes('--probe-maps')) probeMaps().catch((err) => { console.error(err); process.exit(1); });
else if (process.argv.includes('--relink-videos')) relinkVideos();
else if (process.argv.includes('--probe-tm20')) (async () => {
  // --probe-tm20 <eventId> <replayId>: decode one TM2020 replay and print the start of its inputs. Writes nothing.
  const [event, replay] = process.argv.slice(process.argv.indexOf('--probe-tm20') + 1);
  const res = await get(`https://tmtas.exchange/events/${event}/replays/${replay}/download`);
  const { text } = await (await tm2020Decoder())(await res.arrayBuffer());
  console.log(`probe tm20 ${replay}: valid=${validTm2020Script(text)} lines=${text.trim().split('\n').length}\n${text.split('\n').slice(0, 6).join('\n')}`);
})().catch((err) => { console.error(err); process.exit(1); });
else if (process.argv.includes('--probe-event')) (async () => {
  // --probe-event <eventId>: prints what an event page says about who made the event (to decide whether the robot can
  // check the host before importing). Writes nothing.
  const id = process.argv[process.argv.indexOf('--probe-event') + 1];
  const res = await get(`https://tmtas.exchange/events/${id}`);
  const html = await res.text();
  const hints = [...html.matchAll(/[^<>]{0,80}(?:host|organi[sz]|created|creator|owner|by\s*<)[^<>]{0,80}(?:<[^>]*>[^<>]{0,60}){0,2}/gi)].map((m) => m[0].replace(/\s+/g, ' ').trim()).slice(0, 20);
  console.log(`probe event ${id}: HTTP ${res.status}, title "${extractTitle(html)}"\n${hints.join('\n') || '(no host/creator wording found)'}`);
})().catch((err) => { console.error(err); process.exit(1); });
else if (process.argv.includes('--index-inputs')) writeInputsIndex().then((n) => console.log(`inputs index: ${n} replays`));
else main().catch((err) => { console.error(err); process.exit(1); });
