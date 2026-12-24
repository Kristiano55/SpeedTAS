// scripts/lib/events.mjs — TAS Exchange events: titles, results, times, replay ids (port of the Worker).
// Part of scripts/update-data.mjs (see the top of that file for what a run does).
import { REPORT, cleanText, get, safeName } from './common.mjs';
import { byExpectedAuthor } from './maps.mjs';
import { toSeconds } from './names.mjs';
import { AUTO_IMPORT, EVENT_HOSTS, EVENT_LOOKAHEAD, EVENT_RENAME_CHECKS, EVENT_RETRY_MAX, EVENT_SCAN_FROM, EVENT_SCAN_KNOWN, EVENT_SETS, REPLAY_BACKFILL, RESULT_RECHECKS, RESULT_RETRY_DAYS, STUCK_EVENT_DAYS } from './config.mjs';

export const stripTags = (s) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

export function extractTitle(html) {
  const m = html.match(/<title>([^<]*)<\/title>/i);
  return m ? stripTags(m[1]).replace(/\s*[|\-–—]\s*TMTAS Exchange\s*$/i, '').trim() : '';
}

/* Reads one JavaScript literal (object, array, string, number, true/false/null, void 0) starting at `from`, without ever
   running it. SvelteKit writes a page's data as such a literal, which JSON.parse can't read (keys have no quotes).
   Throws on anything else, so code in the page is never mistaken for data. Returns {value, end}. */
export function readLiteral(src, from = 0) {
  let i = from;
  const fail = () => { throw new Error(`not a plain literal at ${i}`); };
  const space = () => { while (/\s/.test(src[i] || '')) i++; };
  const take = (re) => { re.lastIndex = i; const m = re.exec(src); if (m) i = re.lastIndex; return m && m[0]; };
  const ESC = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };
  const string = () => {
    const q = src[i++];
    let out = '';
    while (src[i] !== q) {
      if (i >= src.length) fail();
      if (src[i] !== '\\') { out += src[i++]; continue; }
      const c = src[i + 1];
      i += 2;
      if (c === 'u' || c === 'x') {
        const hex = take(c === 'u' ? /[0-9a-f]{4}/giy : /[0-9a-f]{2}/giy) || fail();
        out += String.fromCharCode(parseInt(hex, 16));
      } else out += c in ESC ? ESC[c] : c;
    }
    i++;
    return out;
  };
  const list = (close, item) => {
    i++; space();
    while (src[i] !== close) {
      item(); space();
      if (src[i] === ',') { i++; space(); } else if (src[i] !== close) fail();
    }
    i++;
  };
  const value = (depth) => {
    if (depth > 40) fail();
    space();
    if (src[i] === '{') {
      const out = Object.create(null);
      list('}', () => {
        const key = src[i] === '"' || src[i] === "'" ? string() : take(/[\w$]+/y) || fail();
        space();
        if (src[i++] !== ':') fail();
        out[key] = value(depth + 1);
      });
      return out;
    }
    if (src[i] === '[') { const out = []; list(']', () => out.push(value(depth + 1))); return out; }
    if (src[i] === '"' || src[i] === "'") return string();
    const word = take(/(?:null|true|false|undefined|void 0|-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(?![\w$.(])/iy) || fail();
    return word === 'null' ? null : word === 'true' ? true : word === 'false' ? false : /^(undefined|void 0)$/.test(word) ? undefined : Number(word);
  };
  return { value: value(0), end: i };
}

/* The event and its runs from the data in the page's start script: event:{id, name, end_time, ...},replays:[{id, time,
   author, status, ...}, ...]. Null when the page has no such data or it can't be read. */
export function readEventData(html) {
  for (const [, script] of html.matchAll(/<script(?![^>]*\bjson\b)[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const m of script.matchAll(/\bevent:(?=\{)/g)) {
      try {
        const event = readLiteral(script, m.index + m[0].length);
        const next = script.slice(event.end).match(/^\s*,\s*replays:\s*(?=\[)/);
        if (!next || !event.value.id) continue;
        const replays = readLiteral(script, event.end + next[0].length).value;
        if (replays.every((r) => r && typeof r === 'object' && 'time' in r && 'author' in r)) return { event: event.value, replays };
      } catch { /* not this one */ }
    }
  }
  return null;
}

/* Milliseconds as the board shows them: hundredths, cut (15735 -> "15.73", 111710 -> "1:51.71"). */
export function boardTime(ms) {
  const cs = Math.floor(ms / 10), h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, s = String(Math.floor(cs / 100) % 60), two = (x) => String(x).padStart(2, '0');
  return `${h ? `${h}:${two(m)}:${two(s)}` : m ? `${m}:${two(s)}` : s}.${two(cs % 100)}`;
}

/* Results from the page's own data: each player's fastest run that counts, in time order. `left` lists runs that don't
   count (disqualified, or a status this robot doesn't know). */
export function resultsFromData({ event, replays }, now = new Date()) {
  const runs = [], left = [];
  let hidden = 0;
  for (const r of replays) {
    const name = cleanText(r.author || '');
    if (r.disqualification_reason || (r.status && r.status !== 'active')) { left.push({ name, status: r.disqualification_reason ? 'disqualified' : cleanText(r.status) }); continue; }
    if (!Number.isFinite(r.time) || r.time <= 0 || !name || /^hidden$/i.test(name)) { hidden++; continue; }
    runs.push({ ms: r.time, entrant: name, id: r.id });
  }
  const seen = new Set(), results = [];
  for (const r of runs.sort((a, b) => a.ms - b.ms)) {
    if (seen.has(r.entrant.toLowerCase())) continue;
    seen.add(r.entrant.toLowerCase());
    results.push({ pos: results.length + 1, entrant: r.entrant, time: boardTime(r.ms), ...(event.allow_replay_download && Number.isInteger(r.id) ? { replay: r.id } : {}) });
  }
  return { results, hidden, left, open: Number.isFinite(event.end_time) && event.end_time * 1000 > now.getTime() };
}

/* What an event page says: {results, hidden, open, left}. The page's data comes first. The results table is how TAS
   Exchange showed them until late 2026, kept in case it comes back; `unreadable` means the page has neither. */
export function readEventPage(html, now = new Date()) {
  const data = readEventData(html);
  if (data) return resultsFromData(data, now);
  return { ...parseEventPage(html), left: [], open: false, unreadable: !/<table\b|<tr\b/i.test(html) };
}

/* The old results board: <tr> rows whose first cell holds the position. A row without a real time is left out: hidden runs
   say "Hidden" as the time, or as the name with the upload date next to it. `hidden` counts those rows. */
export function parseEventPage(html) {
  const results = [];
  let hidden = 0;
  for (const [, row] of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripTags(m[1]));
    if (cells.length < 3) continue;
    const pos = cells[0].match(/#?(\d+)/);
    if (/^hidden$/i.test(cells[1]) || /hidden/i.test(cells[2])) { hidden++; continue; }
    if (!pos || toSeconds(cells[2]) == null) continue;
    const replay = row.match(/\/events\/\d+\/replays\/(\d+)\/download/); // present only when downloads are enabled
    results.push({ pos: parseInt(pos[1], 10), entrant: cells[1], time: cells[2], ...(replay ? { replay: Number(replay[1]) } : {}) });
  }
  return { results, hidden };
}
export const parseEventResults = (html) => parseEventPage(html).results;

/* The event's creator from the page data, else the host from the line under the title ("SpeedTAS Season2 #45 by Kristiano · TMNF / TMUF"); '' when not found. */
export function extractHost(html) {
  const data = readEventData(html);
  if (data && data.event.creator_username) return cleanText(data.event.creator_username);
  const text = stripTags(html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<title>[\s\S]*?<\/title>/i, ' '));
  const m = text.match(/SpeedTAS[^·•]*?#\s*\d+\s+by\s+([^·•]+?)\s*[·•]/i);
  return m ? m[1] : '';
}

export const editionOf = (title) => { const m = title.match(/#\s*0*(\d+)/); return m ? m[1] : null; };

/* {set, ed} for an official event title, else null. */
export function slotOf(title) {
  const set = Object.keys(EVENT_SETS).find((s) => EVENT_SETS[s].test(title || '')), ed = editionOf(title || '');
  return set && ed ? { set, ed } : null;
}

/* One event page. 404/410 = no such event; anything else that isn't 200 (5xx, 429, 403 bot wall, network) is an
   error, so the id is tried again on a later run instead of being skipped for good. */
export async function fetchEventPage(id) {
  try {
    const res = await get(`https://tmtas.exchange/events/${id}`);
    if (res.status === 404 || res.status === 410) return { missing: true };
    if (!res.ok) return { error: res.status };
    return { html: await res.text() };
  } catch (err) { return { error: String(err) }; }
}

const DAY = 86400e3;

/* Older files counted reads ("checks", given up after 4). Now an event without results carries the day it was first
   seen and is re-read for RESULT_RETRY_DAYS from then; old entries without results get a fresh window. "Hidden" rows that
   older runs stored as results are dropped, so those events are read again too. */
export function migrateEventState(events, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  for (const evs of Object.values(events)) {
    if (!evs || typeof evs !== 'object') continue;
    for (const ev of Object.values(evs)) {
      if (!ev || typeof ev !== 'object') continue;
      const real = (ev.results || []).filter((r) => !/^hidden$/i.test(r.entrant || ''));
      if (real.length < (ev.results || []).length) { ev.results = real; delete ev.replaysChecked; if (!real.length) ev.firstSeen = today; }
      if (!('checks' in ev)) continue;
      if (!(ev.results || []).length && !ev.firstSeen) ev.firstSeen = today;
      delete ev.checks;
    }
  }
  return events;
}

/* An event is worth another read while it is inside its retry window: its times may still be hidden, or a run may be
   corrected, removed or added after the first read. */
export function wantsResults(ev, now = new Date()) {
  if (!ev.firstSeen) return !(ev.results && ev.results.length);
  return now.getTime() - Date.parse(ev.firstSeen + 'T00:00:00Z') <= RESULT_RETRY_DAYS * DAY;
}

export async function updateEvents(state, events, { fetchPage = fetchEventPage, now = new Date() } = {}) {
  let requests = 0;
  const today = now.toISOString().slice(0, 10);
  migrateEventState(events, now);
  state.retry = state.retry || {};
  state.hosts = state.hosts || {}; // event id -> host as last read, so a skipped event stays skipped on later runs
  const ids = Object.keys(state.titles).map(Number);
  // First run: walk every id from EVENT_SCAN_FROM. Later runs: ids that errored before, then ids past the newest known event.
  let missRun = 0, reached = 0, errors = 0, refused = 0;
  const seen = (bid, p) => {
    if (p.html) {
      state.titles[bid] = extractTitle(p.html) || state.titles[bid] || ''; state.pages[bid] = p.html; delete state.retry[bid]; reached++;
      const host = extractHost(p.html);
      if (host) state.hosts[bid] = host; else delete state.hosts[bid];
      return true;
    }
    if (p.missing) { delete state.retry[bid]; reached++; return false; }
    errors++;
    if (p.error === 403 || p.error === 429) refused++;
    state.retry[bid] = (state.retry[bid] || 0) + 1;
    return false;
  };
  const newest = ids.length ? Math.max(...ids) : 0;
  let id = newest ? newest + 1 : EVENT_SCAN_FROM;
  const retry = Object.keys(state.retry).map(Number).filter((r) => r < id && !(r in state.titles));
  for (let i = 0; i < retry.length; i += 6) {
    const batch = retry.slice(i, i + 6);
    const pages = await Promise.all(batch.map((bid) => fetchPage(bid)));
    requests += batch.length;
    batch.forEach((bid, j) => seen(bid, pages[j]));
  }
  const dropped = Object.entries(state.retry).filter(([, n]) => n >= EVENT_RETRY_MAX).map(([bid]) => bid);
  dropped.forEach((bid) => { delete state.retry[bid]; });
  if (dropped.length) REPORT.warnings.push(`TAS Exchange event id(s) ${dropped.join(', ')} failed ${EVENT_RETRY_MAX} times in a row; no longer retried.`);
  // The newest ids that aren't an edition: a draft event may have got its real title, or been published, since.
  // Recent editions are read again too: their number may have been corrected, their times published or a run removed.
  let left = 0;
  const recent = Object.values(events).flatMap((evs) => Object.values(evs || {})).filter((ev) => ev && wantsResults(ev, now)).map((ev) => ev.id).sort((a, b) => b - a);
  const recheck = [...new Set([
    ...Array.from({ length: EVENT_RENAME_CHECKS }, (_, i) => newest - i).filter((r) => r >= EVENT_SCAN_FROM && !slotOf(state.titles[r])),
    ...recent.filter(() => left++ < RESULT_RECHECKS),
  ])].filter((r) => !retry.includes(r) && !(r in state.pages));
  for (let i = 0; i < recheck.length; i += 6) {
    const batch = recheck.slice(i, i + 6);
    const pages = await Promise.all(batch.map((bid) => fetchPage(bid)));
    requests += batch.length;
    batch.forEach((bid, j) => { if (pages[j].html) seen(bid, pages[j]); }); // no answer: simply read again next run
  }
  while (id <= EVENT_SCAN_KNOWN || missRun < EVENT_LOOKAHEAD) {
    const batch = Array.from({ length: 6 }, (_, i) => id + i);
    const pages = await Promise.all(batch.map((bid) => fetchPage(bid)));
    requests += batch.length;
    batch.forEach((bid, i) => { if (seen(bid, pages[i])) missRun = 0; else missRun++; });
    id += batch.length;
  }
  // Every request failed (not "no such event", but no answer at all): the site is down or blocking us, not out of events.
  if (!reached && errors) {
    if (refused === errors) throw new Error(`TAS Exchange refused every request (${errors} x HTTP 403/429: rate limit or bot wall)`);
    throw new Error(`TAS Exchange did not answer (${errors} failed requests)`);
  }
  if (errors) REPORT.warnings.push(`TAS Exchange: ${errors} event page(s) failed${refused ? ` (${refused} refused with 403/429)` : ''}; retried next run.`);
  // An edition whose number was corrected on its event moves to the new number, with what was already read.
  const moved = {};
  for (const [set, evs] of Object.entries(events)) {
    for (const [ed, ev] of Object.entries(evs)) {
      const slot = ev.id in state.pages && slotOf(state.titles[ev.id]);
      if (!slot || (slot.set === set && slot.ed === ed)) continue;
      moved[ev.id] = ev;
      delete evs[ed];
      REPORT.changes.push(`${set} #${ed} is now ${slot.set} #${slot.ed} (TAS Exchange event ${ev.id} was renamed)`);
    }
  }
  // Match titles to editions; keep the highest id when an edition was posted twice. Events hosted by someone not in
  // EVENT_HOSTS are skipped (already stored events are never removed); a page without a host line is kept.
  const noHost = [], foreign = [];
  for (const [eid, title] of Object.entries(state.titles)) {
    const slot = slotOf(title);
    if (!slot) continue;
    const { set, ed } = slot, host = state.hosts[eid], fresh = eid in state.pages;
    if (host && !byExpectedAuthor([host], EVENT_HOSTS)) {
      foreign.push({ set, ed, fresh, recent: Number(eid) > id - EVENT_LOOKAHEAD - EVENT_RENAME_CHECKS, text: `TAS Exchange event ${eid} ${safeName(title)} is hosted by ${safeName(host)}, not ${EVENT_HOSTS.join(' or ')}; skipped. Add the host to EVENT_HOSTS in scripts/lib/config.mjs if it is official.` });
      continue;
    }
    if (!host && fresh) noHost.push(`${eid} ${safeName(title)}`); // recent editions are read on every run, so this stays reported
    events[set] = events[set] || {};
    const prev = events[set][ed];
    if (!prev || Number(eid) > prev.id) events[set][ed] = { id: Number(eid), results: [], firstSeen: today, ...moved[eid], title };
  }
  // Reported for as long as the event is recent and the edition has no official event; a look-alike of a known edition is only noted.
  for (const f of foreign) {
    if (f.recent && !(events[f.set] || {})[f.ed]) REPORT.attention.push(f.text);
    else if (f.fresh) REPORT.warnings.push(f.text);
  }
  if (noHost.length) REPORT.attention.push(`TAS Exchange event(s) with no "by <host> ·" line on the page (kept; check they are official, the page layout may have changed): ${noHost.join(', ')}.`);
  // Results: read pages we just fetched, then re-read the recent events (each run, for
  // RESULT_RETRY_DAYS after the event was first seen; at most RESULT_RECHECKS pages per run).
  let rechecks = 0;
  const waiting = [], unreadable = [], unknownStatus = [];
  for (const [set, evs] of Object.entries(events)) {
    for (const [ed, ev] of Object.entries(evs)) {
      if (!wantsResults(ev, now)) continue;
      let html = state.pages[ev.id];
      if (!html) {
        if (rechecks >= RESULT_RECHECKS) { waiting.push(`${set} #${ed}`); continue; }
        rechecks++; requests++;
        html = (await fetchPage(ev.id)).html;
      }
      if (html) {
        const read = readEventPage(html, now), complete = (ev.results || []).length > 0 && !ev.hidden;
        if (read.unreadable) unreadable.push(`${set} #${ed} (event ${ev.id})`);
        const odd = read.left.filter((r) => !/^disq/i.test(r.status));
        if (odd.length) unknownStatus.push(`${set} #${ed}: ${odd.map((r) => `${safeName(r.name)} (${r.status})`).join(', ')}`);
        if (read.open) { // still running: nothing counts yet, and the days of re-reading start at its end
          if (ev.firstSeen !== today) ev.firstSeen = today;
          if (!complete) { ev.results = []; ev.hidden = true; }
        } else if (!complete || (read.results.length && !read.hidden)) { // a full board that got hidden or emptied again: keep what we have
          ev.results = read.results;
          if (read.hidden) ev.hidden = true; else delete ev.hidden;
          if (read.results.length) ev.replaysChecked = true;
        }
      }
      if (ev.hidden || !(ev.results || []).length) waiting.push(`${set} #${ed}`);
    }
  }
  const stuck = Object.entries(events).filter(([set]) => set in AUTO_IMPORT).flatMap(([set, evs]) => Object.entries(evs)
    .filter(([, ev]) => (ev.hidden || !(ev.results || []).length) && ev.firstSeen && now.getTime() - Date.parse(ev.firstSeen + 'T00:00:00Z') > STUCK_EVENT_DAYS * DAY)
    .map(([ed, ev]) => ({ set, ed, id: ev.id })));
  if (unreadable.length) REPORT.attention.push(`TAS Exchange: no results could be read from the page of ${unreadable.join(', ')}. The page layout may have changed; until the robot is updated, fill in the sheet.`);
  if (unknownStatus.length) REPORT.attention.push(`TAS Exchange runs left out because of a status the robot doesn't know: ${unknownStatus.join('; ')}.`);
  if (waiting.length) REPORT.notes.push(`events: times still hidden for ${waiting.join(', ')}; re-read each run for ${RESULT_RETRY_DAYS} days after first seen.`);
  // Events read before replay ids were collected: re-read them once, a few per run.
  let backfill = 0;
  for (const set of Object.keys(events)) {
    for (const ev of Object.values(events[set])) {
      if (!ev.results || !ev.results.length || ev.replaysChecked || backfill >= REPLAY_BACKFILL) continue;
      const html = state.pages[ev.id] || (backfill++, requests++, (await fetchPage(ev.id)).html);
      if (!html) continue;
      const fresh = readEventPage(html, now).results;
      if (fresh.length) ev.results = fresh;
      ev.replaysChecked = true;
    }
  }
  delete state.pages;
  return { requests, stuck };
}
