// scripts/lib/maps.mjs — Map details (TMX packs or name search), TAS records, map pictures.
// Part of scripts/update-data.mjs (see the top of that file for what a run does).
import { writeFile, mkdir, access } from 'node:fs/promises';
import { OUT, REPORT, get, safeName } from './common.mjs';
import { MAP_AUTHORS, MAP_FIELDS, MAP_PACKS, MAP_SEARCH, MAP_SEASONS } from './config.mjs';

/* Edition number from a map name: "SpeedTAS 2 #7", "SpeedTAS nº12", "SpeedTAS n43". */
export function editionFromMapName(name) {
  const m = String(name).match(/(?:#|n[º°o]?)\s*0*(\d+)\s*(?:\D*)$/i) || String(name).match(/#\s*0*(\d+)/);
  return m ? m[1] : null;
}

export async function fetchPack(packId) {
  const tracks = [];
  let after = null;
  for (let i = 0; i < 10; i++) {
    const res = await get(`https://tmnf.exchange/api/tracks?packid=${packId}&count=100&fields=${encodeURIComponent(MAP_FIELDS)}${after ? `&after=${after}` : ''}`);
    if (!res.ok) throw new Error(`TMX HTTP ${res.status}`);
    const j = await res.json();
    tracks.push(...j.Results);
    if (!j.More || !j.Results.length) break;
    after = j.Results[j.Results.length - 1].TrackId;
  }
  return tracks;
}

/* True when one of a map's authors is an expected uploader (no list = anyone). Case and symbols are ignored. */
export function byExpectedAuthor(authors, expected) {
  if (!expected || !expected.length) return true;
  const key = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const want = new Set(expected.map(key));
  return (authors || []).some((a) => want.has(key(a)));
}

const tmxAuthors = (t) => (t.Authors || []).map((a) => a.User && a.User.Name).filter(Boolean);

/* Maps whose name matches a season's pattern ("SpeedTAS 3 #4"), from TMX's name search. With `authors`, maps by
   anyone else are left out (and listed in `skipped`). */
export async function searchTracks({ query, name, authors }, skipped = []) {
  const tracks = [];
  let after = null;
  for (let i = 0; i < 5; i++) {
    const res = await get(`https://tmnf.exchange/api/tracks?name=${encodeURIComponent(query)}&count=100&fields=${encodeURIComponent(MAP_FIELDS)}${after ? `&after=${after}` : ''}`);
    if (!res.ok) throw new Error(`TMX search HTTP ${res.status}`);
    const j = await res.json();
    for (const t of (j.Results || []).filter((x) => name.test(x.TrackName || ''))) {
      if (byExpectedAuthor(tmxAuthors(t), authors)) tracks.push(t); else skipped.push(t);
    }
    if (!j.More || !(j.Results || []).length) break;
    after = j.Results[j.Results.length - 1].TrackId;
  }
  // The same edition uploaded twice: keep the first upload (lowest id), which is the one used on the day.
  const byEd = {};
  tracks.sort((a, b) => a.TrackId - b.TrackId).forEach((t) => { const ed = t.TrackName.match(name)[1]; if (!byEd[ed]) byEd[ed] = t; });
  return byEd;
}

export async function fetchTasTracks() {
  const all = [];
  for (let from = 1; from < 1000; from += 50) {
    const res = await get(`https://tmtas.exchange/api/tracks?name=SpeedTAS&amount=50&fromResultIndex=${from}`);
    if (!res.ok) throw new Error(`TAS Exchange HTTP ${res.status}`);
    const j = await res.json();
    all.push(...(j.results || []));
    if (all.length >= (j.total || 0) || !(j.results || []).length) break;
  }
  return all;
}

export async function updateMaps(previous, { fetchTas = fetchTasTracks, fetchPackFn = fetchPack, searchFn = searchTracks } = {}) {
  const maps = { ...previous };
  delete maps.updatedAt;
  let tas = [], tasOk = true;
  try { tas = await fetchTas(); } catch (err) { tasOk = false; console.warn(`maps: TAS Exchange records unavailable (${err.message})`); REPORT.warnings.push(`TAS records for maps unavailable this run (${err.message}); kept the previous records.`); }
  const tasByTmx = Object.fromEntries(tas.filter((t) => t.tmx_id).map((t) => [String(t.tmx_id), t]));
  // When TAS Exchange couldn't be read, each map keeps the TAS record it had (an outage must not wipe them).
  const prevTas = {};
  for (const season of MAP_SEASONS) for (const m of Object.values(previous[season] || {})) if (m && m.tmx) prevTas[String(m.tmx)] = m.tas || null;
  const tasRecord = (t) => (t && t.tas_time ? { track: t.track_id, time: t.tas_time, by: t.author || null } : null);
  const mapEntry = (t) => ({
    tmx: t.TrackId, name: t.TrackName.trim(), authors: tmxAuthors(t),
    authorTime: t.AuthorTime || null, wr: t.WRReplay ? { time: t.WRReplay.ReplayTime, by: t.WRReplay.User ? t.WRReplay.User.Name : null } : null,
    thumb: !!t.HasThumbnail, tas: tasOk ? tasRecord(tasByTmx[String(t.TrackId)]) : (prevTas[String(t.TrackId)] ?? null),
  });
  for (const [season, search] of Object.entries(MAP_SEARCH)) {
    if (MAP_PACKS[season]) continue;
    try {
      const skipped = [];
      const found = await searchFn(search, skipped);
      if (skipped.length) REPORT.warnings.push(`${season} maps: skipped ${skipped.map((t) => `${safeName(t.TrackName)} by ${safeName(tmxAuthors(t).join(', ') || 'unknown')}`).join('; ')} (not uploaded by ${search.authors.join(' or ')}; add the author to MAP_AUTHORS in scripts/lib/config.mjs if it is official).`);
      if (!Object.keys(found).length) { console.log(`maps ${season}: no maps on TMX yet`); continue; }
      maps[season] = Object.fromEntries(Object.entries(found).map(([ed, t]) => [ed, mapEntry(t)]));
    } catch (err) { console.warn(`maps ${season}: kept the previous data (${err.message})`); REPORT.warnings.push(`${season} maps: kept the previous data (${err.message}).`); }
  }
  for (const [season, pack] of Object.entries(MAP_PACKS)) {
    try {
      const tracks = await fetchPackFn(pack);
      const used = new Set(tracks.map((t) => editionFromMapName(t.TrackName)).filter(Boolean));
      const out = {};
      tracks.forEach((t, i) => {
        let ed = editionFromMapName(t.TrackName);
        if (!ed && !used.has(String(i + 1))) ed = String(i + 1); // e.g. "SpeedTAS GS Edition": its place in the pack
        if (!ed) return;
        out[ed] = mapEntry(t);
      });
      maps[season] = out;
    } catch (err) { console.warn(`maps ${season}: kept the previous data (${err.message})`); REPORT.warnings.push(`${season} maps: kept the previous data (${err.message}).`); }
  }
  // TM2020 maps aren't in a TMX pack; TAS Exchange knows them by name ("SpeedTAS #4") with a Nadeo thumbnail.
  // Only maps by the expected author count, so a look-alike upload can't replace an edition's map.
  const tm20 = {}, tm20Skipped = [];
  tas.filter((t) => t.tmx_exchange === 'tm2020').forEach((t) => {
    const name = String(t.track_name).replace(/\$[0-9a-f]{3}|\$[a-z]/gi, '').trim();
    const ed = editionFromMapName(name);
    if (!ed) return;
    if (!byExpectedAuthor([t.track_author], MAP_AUTHORS.tm20)) { tm20Skipped.push(`${safeName(name)} by ${safeName(t.track_author || 'unknown')}`); return; }
    tm20[ed] = { name, authors: [t.track_author].filter(Boolean), authorTime: t.author_time || null, thumbUrl: t.thumbnail_url || null, tas: tasRecord(t) };
  });
  if (tm20Skipped.length) REPORT.warnings.push(`tm20 maps: skipped ${tm20Skipped.join('; ')} (not uploaded by ${MAP_AUTHORS.tm20.join(' or ')}; add the author to MAP_AUTHORS in scripts/lib/config.mjs if it is official).`);
  if (Object.keys(tm20).length) maps.tm20 = tm20;
  return maps;
}

export const THUMB_FETCHES = 150;

 // most new pictures downloaded per run
export const exists = (f) => access(f).then(() => true, () => false);

export async function saveThumbs(maps) {
  await mkdir(`${OUT}/thumbs`, { recursive: true });
  let fetched = 0, failed = 0;
  for (const season of MAP_SEASONS) {
    for (const map of Object.values(maps[season] || {})) {
      if (!map.tmx || !map.thumb) continue;
      const base = `thumbs/tmx-${map.tmx}`;
      const known = ['jpg', 'png', 'webp'].map((x) => `${base}.${x}`);
      let file = null;
      for (const f of known) if (await exists(`${OUT}/${f}`)) { file = f; break; }
      if (!file && fetched < THUMB_FETCHES) {
        try {
          const res = await get(`https://tmnf.exchange/trackshow/${map.tmx}/image/1`);
          const type = res.headers.get('content-type') || '';
          if (!res.ok || !type.startsWith('image/')) throw new Error(`HTTP ${res.status} ${type}`);
          const ext = type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg';
          file = `${base}.${ext}`;
          await writeFile(`${OUT}/${file}`, Buffer.from(await res.arrayBuffer()));
          fetched++;
        } catch (err) { failed++; console.warn(`thumb ${map.tmx}: ${err.message}`); }
      }
      if (file) map.thumbFile = `${OUT}/${file}`; else delete map.thumbFile;
    }
  }
  return { fetched, failed };
}
