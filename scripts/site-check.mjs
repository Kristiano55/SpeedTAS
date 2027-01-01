// Browser check of the whole site, run by .github/workflows/site-check.yml on every push.
//   npm install --no-save playwright && npx playwright install chromium && node scripts/site-check.mjs
// Serves the repo locally, blocks every outside service (Worker, Discord, TAS Exchange, TMX, YouTube, Google) so a
// check never adds load to them, and opens every page on desktop and phone. Exits 1 on any failure.
// The local server answers like Cloudflare Pages: the headers from _headers (so the Content-Security-Policy is live
// and any violation fails the check), 404.html for an address with no file, /name for name.html.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';
import { createRequire } from 'node:module';

/* SIM_S3=1 (npm run sim): Season 3 is served from data/fixtures/s3-sample.json (11 editions, best 9 of 12),
   so the in-season pages are checked before the season starts. */
const SIM = process.env.SIM_S3 === '1';
if (SIM) console.log('Season 3 simulation: data/s3.json replaced by data/fixtures/s3-sample.json');

/* Accessibility audit with axe-core (installed next to playwright). Serious and critical WCAG 2 A/AA problems fail the check. */
let AXE = null;
try { AXE = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'); } catch { console.log('(axe-core not installed: accessibility audit skipped)'); }
async function audit(page, label) {
  if (!AXE) return;
  await page.evaluate(AXE); // not a <script> tag: the Content-Security-Policy (rightly) blocks inline scripts
  const found = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] })).violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} (${v.nodes.length}): ${v.nodes[0].target.join(' ')}`));
  check(!found.length, `${label}: no serious accessibility problems${found.length ? ' — ' + found.join(' | ') : ''}`);
}

const ROOT = process.cwd();
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.xml': 'application/xml', '.woff2': 'font/woff2', '.webp': 'image/webp' };
/* _headers, read the way Cloudflare Pages reads it: rules in file order, one * splat per path, "! Name" removes what an
   earlier rule set, the same header from two rules is joined with a comma (which the checks below treat as a mistake). */
const HEADER_RULES = [];
for (const line of (await readFile(join(ROOT, '_headers'), 'utf8')).split('\n')) {
  if (!line.trim() || line.trim().startsWith('#')) continue;
  if (!/^\s/.test(line)) { HEADER_RULES.push({ re: new RegExp('^' + line.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace('*', '.*') + '$'), set: [] }); continue; }
  const l = line.trim(), i = l.indexOf(':');
  HEADER_RULES[HEADER_RULES.length - 1].set.push(l.startsWith('! ') ? [l.slice(2).toLowerCase(), null] : [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()]);
}
function headersFor(path) {
  const h = {};
  for (const rule of HEADER_RULES) if (rule.re.test(path)) for (const [k, v] of rule.set) { if (v === null) delete h[k]; else h[k] = h[k] ? `${h[k]}, ${v}` : v; }
  return h;
}
const isFile = (f) => stat(f).then((s) => s.isFile(), () => false);
const server = http.createServer(async (req, res) => { try {
  const url = new URL(req.url, 'http://x').pathname;
  const path = normalize(decodeURIComponent(url)).replace(/^(\.\.[/\\])+/, '');
  let file = join(ROOT, path), status = 200;
  if (!(await isFile(file))) file = (await isFile(join(file, 'index.html'))) ? join(file, 'index.html') : (await isFile(file + '.html')) ? file + '.html' : null;
  if (!file || /(^|\/)(_headers|node_modules\/.*)$/.test(path)) { file = join(ROOT, '404.html'); status = 404; }
  const body = await readFile(file);
  res.writeHead(status, { ...headersFor(url), 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body);
} catch { res.writeHead(400); res.end('bad request'); } });
await new Promise((r) => server.listen(0, r));
const BASE = `http://localhost:${server.address().port}/index.html`;

const failures = [];
const fail = (what) => { failures.push(what); console.log('  ✗ ' + what); };
const ok = (what) => console.log('  ✓ ' + what);
const check = (cond, what) => (cond ? ok(what) : fail(what));

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined }); // CHROME_PATH: use an installed Chrome when running by hand
async function newPage(viewport, { blockCharts = false, slow = null, missing = null } = {}) {
  const ctx = await browser.newContext({ viewport });
  await ctx.route('**/*', async (route) => {
    const u = route.request().url();
    if (blockCharts && u.includes('/assets/vendor/chart')) return route.fulfill({ status: 503, body: '' }); // chart library missing
    if (missing && missing.test(u)) return route.fulfill({ status: 404, body: '' }); // a data file that isn't there
    if (slow && slow.test(u)) await new Promise((r) => setTimeout(r, 4000)); // a slow connection for this file
    if (SIM && /\/data\/s3\.json/.test(u)) return readFile('data/fixtures/s3-sample.json').then((body) => route.fulfill({ status: 200, body, contentType: 'application/json' }));
    if (u.startsWith('http://localhost')) return route.continue();
    return route.fulfill({ status: 503, body: '' }); // outside services: pretend they're down, the site must cope
  });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e.message || e).slice(0, 200)));
  /* Content-Security-Policy violations count as script errors (Chrome also logs "Refused to ..."). */
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.effectiveDirective} blocked ${e.blockedURI || 'inline'}`)));
  page.on('console', (m) => { if (/CSP violation|Content Security Policy/.test(m.text())) page.errors.push(m.text().slice(0, 200)); });
  return page;
}
const h1 = (page) => page.evaluate(() => (document.querySelector('h1') || {}).textContent || '');
/* Chart.js loads only once a chart box is near the screen: scroll to it first. */
const toChart = async (page, sel, wait = 1500) => { await page.evaluate((q) => { const el = document.querySelector(q); if (el) el.scrollIntoView({ block: 'center' }); }, sel); await page.waitForTimeout(wait); };
const srStatus = (page) => page.evaluate(() => (document.getElementById('srStatus') || {}).textContent || '');
const go = async (page, hash, wait = 1500) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(wait); };

try {
  /* ---------- desktop ---------- */
  console.log('Desktop');
  const d = await newPage({ width: 1440, height: 900 });
  await d.goto(BASE); await d.waitForTimeout(3000);
  check(/standings/i.test(await h1(d)), `home renders ("${await h1(d)}")`);
  for (const width of [1440, 1280, 1024]) { // Join & Rules is the first menu link, header on one row from 1280 px
    await d.setViewportSize({ width, height: 900 });
    check(await d.evaluate((w) => { const n = document.getElementById('nav'), r = (a) => a.getBoundingClientRect();
      const a = n.querySelector('a'), ok = a.matches('.nav-join') && r(a).width > 0 && r(a).left >= r(n).left - 1;
      return ok && n.scrollWidth <= n.clientWidth && (w < 1280 || document.querySelector('.site-header').getBoundingClientRect().height < 70); }, width), `Join & Rules is first in the menu, every link fits at ${width} px`);
  }
  await d.setViewportSize({ width: 1440, height: 900 });
  check(await d.evaluate(() => document.querySelectorAll('#leaderboardTable tbody tr:not(.empty-row)').length > 0 || /Season 3/.test(document.querySelector('h1').textContent)), 'home table has rows');
  await toChart(d, '#progressChart');
  check(await d.evaluate(() => !!(window.Chart && Chart.getChart(document.getElementById('progressChart')))), 'title-race chart drawn');
  // The card stays hidden on purpose until the newest map is on TMX (or times are in), often hours after an
  // edition. Only fail when maps.json already has that edition's map and the card still isn't showing.
  if (!SIM) check(await d.evaluate(async () => {
    const el = document.getElementById('latestMap');
    if (!el || !el.hidden) return true;
    const m = ((document.querySelector('.latest .btn[href^="#/edition/"]') || {}).getAttribute?.('href') || '').match(/^#\/edition\/([^/]+)\/(.+)$/);
    if (!m) return false;
    const maps = await fetch('data/maps.json').then(r => r.json()).catch(() => ({}));
    const key = typeof mapKeyFor === 'function' ? mapKeyFor(m[1]) : m[1];
    return !(maps[key] || {})[decodeURIComponent(m[2])];
  }), 'latest result shows its map (when the map is known)'); // sample S3 has no map data
  check(/ · SpeedTAS Stats$/.test(await d.title()), `tab title follows the page ("${await d.title()}")`);
  // Avatars: the site's own copy first (Discord as its fallback) while it holds the current picture, Discord first
  // once the picture changed; a copy that doesn't load falls back to Discord, then to initials.
  check(await d.evaluate(async () => {
    const name = 'Avatar Check', id = '123456789012345678', saved = [DISCORD_IDS[playerKey(name)], DISCORD_AVATARS[id], LOCAL_AVATARS[id]];
    DISCORD_IDS[playerKey(name)] = id; DISCORD_AVATARS[id] = `https://cdn.discordapp.com/avatars/${id}/abcdef12.png?size=128`; LOCAL_AVATARS[id] = 'abcdef12';
    const [first, alt] = avatarSources(name);
    LOCAL_AVATARS[id] = '0123abcd';
    const [first2, alt2] = avatarSources(name);
    LOCAL_AVATARS[id] = 'abcdef12';
    const box = document.createElement('div'); box.style.cssText = 'position:fixed;top:0;left:0'; box.innerHTML = avatarHTML(name, 40); document.body.appendChild(box); // on screen: lazy pictures load
    const seen = [box.firstElementChild.getAttribute('src')];
    new MutationObserver((ms) => ms.forEach((m) => m.target.src && seen.push(m.target.getAttribute('src')))).observe(box, { attributes: true, attributeFilter: ['src'], subtree: true });
    for (let i = 0; i < 40 && box.querySelector('img'); i++) await new Promise((r) => setTimeout(r, 50));
    const fell = !!box.querySelector('.avatar') && seen.length === 2;
    box.remove();
    [DISCORD_IDS[playerKey(name)], DISCORD_AVATARS[id], LOCAL_AVATARS[id]] = saved;
    return first === `data/avatars/${id}.webp?v=abcdef12` && /^https:\/\/cdn\.discordapp\.com\/avatars\/.*abcdef12\.webp\?size=128$/.test(alt)
      && first2 === alt && alt2 === `data/avatars/${id}.webp?v=0123abcd` && fell && seen[1] === alt;
  }), 'avatars: own copy first, then Discord, then initials');
  const more = await d.$('#boardMore');
  if (more) {
    await more.click(); await d.waitForTimeout(400);
    check(await d.evaluate(() => !document.querySelector('#leaderboardTable .extra-row') && !document.getElementById('boardMore')), '"Show all players" reveals the full table');
    check(/^Showing all \d+ players$/.test(await srStatus(d)), `"Show all players" is announced ("${await srStatus(d)}")`);
  }
  /* Table changes that keep focus where it is are announced in one polite status region outside main. */
  check(await d.evaluate(() => { const r = document.getElementById('srStatus'); return !!r && r.getAttribute('role') === 'status' && !main.contains(r); }), 'home has one polite status region outside the page content');
  await d.click('#leaderboardTable th[data-key="wins"]'); await d.waitForTimeout(400);
  check((await srStatus(d)) === 'Sorted by wins, highest first', `sorting is announced ("${await srStatus(d)}")`);
  await d.keyboard.press('Enter'); await d.waitForTimeout(400);
  check((await srStatus(d)) === 'Sorted by wins, lowest first', `sorting again by keyboard is announced ("${await srStatus(d)}")`);
  await d.click('#leaderboardTable th[data-key="name"]'); await d.waitForTimeout(400);
  check((await srStatus(d)) === 'Sorted by player name, A to Z', `first click on Player sorts A to Z ("${await srStatus(d)}")`);
  await d.click('#leaderboardTable th[data-key="avgPlacement"]'); await d.waitForTimeout(400);
  check((await srStatus(d)) === 'Sorted by average place, lowest first', `first click on average place shows the best first ("${await srStatus(d)}")`);
  await d.click('#leaderboardTable th[data-key="points"]'); await d.waitForTimeout(400); // back to the normal order for the checks below
  const rangeBtn = await d.$('[data-filter="5"]');
  if (rangeBtn) {
    await rangeBtn.click(); await d.waitForTimeout(400);
    check((await srStatus(d)) === 'Showing the last 5 editions', `range filter is announced ("${await srStatus(d)}")`);
    await d.click('[data-filter="all"]'); await d.waitForTimeout(400);
    check(/^Showing all \d+ editions?$/.test(await srStatus(d)), `"All editions" is announced ("${await srStatus(d)}")`);
  }
  await d.mouse.move(0, 0); // leave no hover state behind for the accessibility audits below
  /* "Data last changed N ago" by the table: the home page only, from data/updated.json, exact time in <time>. */
  check(await d.evaluate(() => { const el = document.getElementById('dataAge'), t = el && el.querySelector('time'); return !!t && !el.hidden && /^Data last changed (just now|\d+ (min|h|days) ago)$/.test(el.textContent) && !isNaN(Date.parse(t.getAttribute('datetime'))) && !!t.title; }), `home says when the data was last updated ("${await d.evaluate(() => (document.getElementById('dataAge') || {}).textContent || '')}")`);
  const routes = { '#/players': /player/i, '#/history': /history/i, '#/maps': /maps/i, '#/records': /records/i, '#/rivalries': /rival/i, '#/versus': /head/i, '#/videos': /video/i, '#/join': /join/i, '#/rules': /rules/i, '#/tm20/rules': /rules/i, '#/tm20': /TM2020/i, '#/': /standings/i };
  for (const [hash, re] of Object.entries(routes)) { await go(d, hash); check(re.test(await h1(d)), `${hash} renders ("${(await h1(d)).trim()}")`); await audit(d, hash); }
  const profile = await d.evaluate(() => (document.querySelector('#leaderboardTable tbody a') || {}).getAttribute?.('href'));
  if (profile) {
    await go(d, profile, 2500);
    check(await d.evaluate(() => document.querySelectorAll('.history-times tbody tr').length > 0), `profile ${profile} has placement history`);
    await toChart(d, '#chartPlacement');
    check(await d.evaluate(() => [...document.querySelectorAll('canvas')].some((c) => window.Chart && Chart.getChart(c))), 'profile charts drawn');
    check(await d.evaluate(() => document.querySelectorAll('.outlook .note').length > 0), 'profile shows its standing');
    check(await d.evaluate(() => !!document.getElementById('copyLink')), 'profile has a Copy link button');
    await audit(d, 'profile');
  } else fail('no profile link on the home table');
  const edition = await d.evaluate(async () => { location.hash = '#/history'; await new Promise((r) => setTimeout(r, 1500)); return (document.querySelector('a[href*="#/edition/"]') || {}).getAttribute?.('href'); });
  if (edition) {
    await go(d, edition, 2500);
    check(await d.evaluate(() => document.querySelectorAll('.results-table tbody tr').length > 0), `edition ${edition} has results`);
    await audit(d, 'edition page');
    check(!(await d.isVisible('#resultsPost')), 'results post sits behind "Organiser tools"');
    await d.click('.race-actions .org-tools summary'); await d.click('#resultsPost'); await d.waitForTimeout(400);
    const post = await d.evaluate(() => (document.querySelector('.post-text') || {}).textContent || '');
    check(/Results of/.test(post), 'results post opens');
    check(await d.evaluate(() => { const dlg = document.querySelector('dialog.modal'); return !!dlg && dlg.open && dlg.matches(':modal') && dlg.contains(document.activeElement); }), 'results post is a modal dialog with focus inside');
    await d.keyboard.press('Tab'); await d.keyboard.press('Tab'); await d.keyboard.press('Tab'); await d.keyboard.press('Tab'); await d.keyboard.press('Tab');
    check(await d.evaluate(() => document.querySelector('dialog.modal').contains(document.activeElement)), 'Tab stays inside the dialog');
    const hasShare = await d.evaluate(() => fetch('data/share/index.json').then((r) => r.ok));
    if (hasShare && !SIM) check(/\/share\/e\//.test(post), 'results post links to the edition\'s share page');
    check(await d.evaluate(() => !!document.getElementById('copyLink')), 'edition has a Copy link button');
    await d.keyboard.press('Escape'); await d.waitForTimeout(200);
    check(await d.evaluate(() => !document.querySelector('dialog.modal') && document.activeElement && document.activeElement.id === 'resultsPost'), 'Esc closes the dialog and focus returns to its button');
  } else fail('no edition link on the history page');
  if (SIM) {
    await go(d, '#/player/s3/Sneak', 2500);
    check(await d.evaluate(() => /Counting results/.test((document.querySelector('.outlook') || {}).textContent || '')), 'Season 3 sample: profile shows its counting results (best 9 of 12)');
    await go(d, '#/players/s3', 2000);
    check(await d.evaluate(() => document.querySelectorAll('a[href*="/player/s3/"]').length > 5), 'Season 3 sample: player directory lists Season 3 players');
    await go(d, '#/edition/s3/11', 2000);
    check(await d.evaluate(() => document.querySelectorAll('.results-table tbody tr').length > 0), 'Season 3 sample: edition #11 has results');
    {
      await go(d, '#/player/s3/Sneak', 2500); // 10 results in the sample: one is dropped
      check(await d.evaluate(() => { const l = [...document.querySelectorAll('.strip .fc.dropped')]; return l.length > 0 && l.every((el) => getComputedStyle(el).opacity === '1' && getComputedStyle(el).textDecorationLine.includes('line-through') && /dropped/.test(el.textContent)); }), 'Season 3 sample: dropped results are readable, struck through and say "dropped" to screen readers');
      await toChart(d, '#chartCumulative');
      check(await d.evaluate(() => { const c = window.Chart && Chart.getChart(document.getElementById('chartCumulative')); if (!c) return false; const data = c.data.datasets[0].data; return String(data[data.length - 1]) === document.querySelector('.key-stats .stat .value').firstChild.textContent.trim(); }), 'Season 3 sample: cumulative chart ends on the counted points (dropped results left out)');
      check(await d.evaluate(() => !!document.querySelector('.strip-foot')), 'Season 3 sample: profile explains struck-through results');
    }
  }
  /* Link previews: every page in the share index exists, with its own title and picture, and opens the site. */
  const share = await d.evaluate(async () => {
    const idx = await fetch('data/share/index.json').then((r) => (r.ok ? r.json() : null));
    if (!idx) return null;
    const pages = [];
    for (const [game, seasons] of Object.entries(idx)) for (const [key, s] of Object.entries(seasons)) {
      const base = game === 'tm20' ? 'share/tm20' : 'share';
      pages.push(`${base}/s/${key}/`, ...Object.values(s.players).map((slug) => `${base}/p/${key}/${slug}/`), ...s.editions.map((e) => `${base}/e/${key}/${encodeURIComponent(e)}/`));
    }
    const bad = [];
    for (const path of pages) {
      const html = await fetch(path + 'index.html').then((r) => (r.ok ? r.text() : ''));
      const img = await fetch(path + 'card.jpg').then((r) => r.ok);
      if (!/<meta property="og:title" content="[^"]+ · SpeedTAS">/.test(html) || !/og:image" content="[^"]+card\.jpg\?v=/.test(html) || !/location\.replace\("https:[^"]+#\//.test(html) || !img) bad.push(path);
    }
    return { count: pages.length, bad };
  });
  if (share) check(share.count > 0 && !share.bad.length, `${share.count} share pages have their own preview${share.bad.length ? ' — broken: ' + share.bad.slice(0, 5).join(', ') : ''}`);
  /* TM2020 inputs: their own files, in the TM2020 TAS format with the seed (not TMNF scripts). */
  await go(d, '#/tm20/edition/s2/1', 3000);
  const tmInputs = await d.$('[data-inputs]');
  if (tmInputs) {
    await tmInputs.click(); await d.waitForTimeout(800);
    const shown = await d.evaluate(() => ({ note: (document.querySelector('.inputs-note') || {}).textContent || '', text: (document.querySelector('.inputs-text') || {}).textContent || '' }));
    check(/TM2020 TAS format/.test(shown.note) && /^0 seed -?\d+\n/.test(shown.text) && !/ press /.test(shown.text), 'TM2020 inputs are in the TM2020 format with the seed');
    await d.keyboard.press('Escape');
  } else check(!(await d.evaluate(() => fetch('data/inputs/tm20/index.json').then((r) => r.ok ? r.json() : []).then((ids) => ids.length))), 'TM2020 edition shows its saved inputs');
  await go(d, '#/'); await d.keyboard.press('/'); await d.keyboard.type('a'); await d.waitForTimeout(800);
  check(await d.evaluate(() => document.querySelectorAll('#searchResults a').length > 0), 'search finds results');
  await go(d, '#/records', 2500);
  check(await d.evaluate(() => document.querySelectorAll('#raceRecords .record-card').length >= 5), 'race records drawn');
  await d.keyboard.press('/'); await d.keyboard.type('zzqqxx'); await d.waitForTimeout(400);
  check(await d.evaluate(() => /No player or edition matches/.test(document.getElementById('searchResults').textContent)), 'search with no match says so');
  await d.keyboard.press('Escape'); await d.evaluate(() => { const s = document.getElementById('globalSearch'); s.value = ''; s.blur(); });

  /* ---------- fixes from the 17 Dec 2026 review ---------- */
  for (const [hash, re] of [['#/nowhere', /not found/i], ['#/player', /not found/i], ['#/?utm_source=x', /standings/i]]) {
    await go(d, hash); check(re.test(await h1(d)), `${hash} shows "${(await h1(d)).trim()}"`);
  }
  check(await d.evaluate(() => document.activeElement === document.querySelector('main h1')), 'after a page change focus is on the new heading');
  check(await d.evaluate(() => { const a = document.getElementById('skipLink'); a.focus(); a.click(); return document.activeElement === document.querySelector('main h1'); }), '"Skip to content" moves focus to the page');
  await go(d, '#/');
  check(await d.evaluate(() => startAnnounced(SEASON_INFO.s3) || (!document.getElementById('countdown') && !/\b20\d\d-\d\d-\d\d\b/.test(SEASON_INFO.s3.start || '') && !SCHEDULE_BREAKS.length)), 'Season 3 date: no countdown and no date in the config until announced');
  check(await d.evaluate(() => !document.querySelector('a a')), 'no link inside another link (history cards, home)');
  await go(d, '#/history/s2', 2000);
  check(await d.evaluate(() => { const l = document.querySelector('.history-link'); return !!l && /2nd .+, 3rd /.test(l.getAttribute('aria-label') || '') && !document.querySelector('a a'); }), 'history cards name the whole podium and keep links apart');
  await go(d, '#/versus/s2/Sneak/Rio', 2000);
  check(await d.evaluate(() => { const first = document.querySelector('.h2h-matchups tbody td'); return !!first && first.textContent.trim() === '45'; }), 'Head2Head: latest shared editions start with the newest (#45)');
  check(await d.evaluate(() => [...document.querySelectorAll('.fighter-name a')].every((a) => a.getAttribute('href').startsWith('#/player/s2/'))), 'Head2Head player links keep the season');
  await d.selectOption('#selB', 'Sneak');
  check(await d.evaluate(() => document.getElementById('selA').value === 'Rio' && document.getElementById('selB').value === 'Sneak' && location.hash === '#/versus/s2/Rio/Sneak'), 'Head2Head: picking the other side\'s player swaps the two');
  await go(d, '#/versus/s2/Sneak/Sneak', 2000);
  check(await d.evaluate(() => document.getElementById('selA').value === 'Sneak' && document.getElementById('selB').value !== 'Sneak'), 'Head2Head never compares a player with themselves');
  /* ---------- fixes from the 24 Dec 2026 review ---------- */
  for (const [ed, place, both, gap] of [[23, 1, ['Skycrafter', 'Vogtek'], 2], [54, 3, ['happytas', 'Magnus'], 0]]) {
    await go(d, `#/edition/s1/${ed}`, 1500);
    check(await d.evaluate(([place, both, gap]) => both.every((n) => document.querySelector(`.pod.p${place}`).textContent.includes(n)) && (!gap || /Tie for P/.test(document.querySelector(`.pod.p${gap}`).textContent)), [place, both, gap]), `Season 1 #${ed}: both players tied for P${place} are on the podium`);
  }
  await go(d, '#/history/s1', 1500);
  check(await d.evaluate(() => [...document.querySelectorAll('.history-link')].some((l) => /^Edition 23: won by (Skycrafter and Vogtek|Vogtek and Skycrafter)/.test(l.getAttribute('aria-label')))), 'history card names both winners of a shared win');
  await go(d, '#/players/both', 1500);
  check(await d.evaluate(async () => {
    const dir = [...document.querySelectorAll('.player-card-link .pname')].map((x) => x.textContent), all = await loadAllTmnfSeasons();
    const rows = comparisonRows(...all.map(([, x]) => seasonStats(x))), comb = computeAll(combinedSeasonData(all)).ranked;
    return dir.length > 80 && dir.join() === rows.map((r) => r.name).join() && dir.join() === comb.map((p) => p.name).join() && rows.every((r, i) => r.total === comb[i].points && r.wins === comb[i].wins && r.played === comb[i].played);
  }), 'all-time order, points, wins and races are the same in the directory, profiles, records and Head2Head');
  await go(d, '#/player/s2/Magnus', 2000);
  check(await d.evaluate(() => /17\.58/.test((document.querySelector('tr[data-ted="22"] .t-time') || {}).textContent || '')), "a run the host uploaded counts for its player on the profile (Magnus, Season 2 #22)");
  await go(d, '#/player/s2/Midnight', 2000);
  check(await d.evaluate(() => { const t = document.querySelector('tr[data-ted="45"]'); return /14\.54/.test(t.textContent) && /\+0\.00/.test(t.querySelector('.t-gap').textContent); }), 'second place on the winner\'s hundredth is not called the winner (Midnight, Season 2 #45)');
  /* ---------- fixes from the 22 Dec 2026 review ---------- */
  await go(d, '#/edition/1', 2000);
  check(!/not found/i.test(await d.evaluate(() => main.textContent)), 'an edition link without a season opens');
  await go(d, '#/tm20/player/s2/Elliot', 3000);
  check(await d.evaluate(() => [...document.querySelectorAll('.history-times tr[data-tseason] .t-time')].some((c) => /^\d/.test(c.textContent))), 'TM2020 profile of a player with a merged spelling shows their times');
  await go(d, '#/tm20/maps', 3000);
  check(await d.evaluate(() => document.querySelectorAll('.map-tile').length > 0 && !/Faster than the all-time/.test(main.textContent)), 'TM2020 maps: a record cut to hundredths is not "beaten" by the same run');
  await go(d, '#/records/s1', 2500);
  check(await d.evaluate(() => { const l = [...document.querySelectorAll('#recordContent a[href*="/player/"]')]; return l.length > 0 && l.every((a) => a.getAttribute('href').startsWith('#/player/s1/')); }), 'record holders link to their Season 1 profile');
  if (!SIM) {
    await go(d, '#/records/s3', 2000);
    check(await d.evaluate(() => document.querySelectorAll('#recordContent .empty-state').length === 1 && !document.querySelector('#recordContent .record-card')), 'Season 3 records without results: one empty message');
  }
  await go(d, '#/maps/s2', 2500);
  check(await d.evaluate(() => document.querySelectorAll('.map-tile').length > 0 && !/[\u{1F300}-\u{1FAFF}]/u.test(document.querySelector('main').textContent)), 'maps page has tiles and no emoji');
  for (const hash of ['#/join', '#/rules', '#/tm20/join']) {
    await go(d, hash, 1000);
    check(await d.evaluate(() => !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(document.querySelector('main').textContent) && document.querySelector('.site-footer a.active[aria-current="page"]')), `${hash} has no emoji and is marked in the footer`);
  }
  check(await d.evaluate(() => document.body.classList.contains('game-tm20') && document.querySelector('main a[data-game="tmnf"]').getAttribute('href') === '#/' && document.querySelector('.site-footer a[data-route="/join"]').getAttribute('href') === '#/tm20/join'), '#/tm20/join keeps the TM2020 theme, its TMNF link and TM2020 footer links');
  for (const [timezoneId, want] of [['Europe/London', /^Saturday, 18:00 Sunday, 18:00$/], ['Asia/Tokyo', /^Sunday, 0?[23]:00 Monday, 0?[23]:00$/]]) { // edition times follow the visitor's clock
    const z = await browser.newContext({ timezoneId, locale: 'en-GB' }), p = await z.newPage();
    await p.goto(BASE + '#/join'); await p.waitForSelector('.info-slots time');
    const got = await p.evaluate(() => [...document.querySelectorAll('.info-slots time')].map((t) => t.textContent).join(' '));
    check(want.test(got), `edition times in ${timezoneId}: ${got}`);
    await z.close();
  }
  await go(d, '#/tm20/history/s1', 3000);
  check(await d.evaluate(() => /TM2020/.test(document.querySelector('.kicker').textContent)), '#/tm20/history/s1 stays on TM2020 data');
  await go(d, '#/player/all/xinferno', 3000); // S1 "Inferno" + S2 "xinferno", merged by the one-letter rule
  check(await d.evaluate(() => /^P\d+$/.test((document.querySelector('.rank-tag .pos') || {}).textContent || '')), 'all-time profile of a one-letter rename shows its all-time position');
  check(await d.evaluate(() => (document.querySelector('#nav a[aria-current="page"]') || {}).dataset?.route === '/players'), 'profile highlights Players in the menu');
  await go(d, '#/edition/s2/5', 2500);
  check(await d.evaluate(() => (document.querySelector('#nav a[aria-current="page"]') || {}).dataset?.route === '/history'), 'edition page highlights History in the menu');
  await go(d, '#/standings/s1', 3000);
  check(/Season 1 final standings/i.test(await h1(d)), `#/standings/s1 shows Season 1 final standings ("${(await h1(d)).trim()}")`);
  check(await d.evaluate(() => { // 23 pts each: Kristiano has a win, Magnus none (countback)
    const names = [...document.querySelectorAll('#leaderboardTable tbody tr b')].map((b) => b.textContent);
    return names.indexOf('Kristiano') > -1 && names.indexOf('Kristiano') < names.indexOf('Magnus');
  }), 'equal season points: more wins ranks higher');
  check(await d.evaluate(() => !!document.querySelector('[data-table-season="s1"].active') && !document.getElementById('liveSlot')), 'season page marks its season and has no live banner');
  check(await d.evaluate(() => !document.getElementById('dataAge')), 'season archive page has no "Data last changed" line');
  await d.click('[data-table-season="s2"]'); await d.waitForTimeout(2000);
  check(/Season 2/i.test(await h1(d)), 'season switcher opens Season 2');
  check((await srStatus(d)) === 'Showing Season 2 standings', `season switcher is announced ("${await srStatus(d)}")`);
  await go(d, '#/', 1500);
  await go(d, '#/videos', 2500);
  check(await d.evaluate(() => document.querySelectorAll('.video-card').length > 0), 'videos list from the saved file when YouTube is down');
  check(await d.evaluate(async () => { const cards = [...document.querySelectorAll('.video-card-title')].map((c) => c.textContent), saved = Object.values((await repoVideos()).videos), own = saved.filter((v) => /speed\s*tas/i.test(v.title)); return cards.length === own.length && cards.every((t) => /speed\s*tas/i.test(t)); }), 'videos page shows every SpeedTAS video and no other uploads');
  await d.click('.video-card'); await d.waitForTimeout(500); // the YouTube player (frame-src in the Content-Security-Policy)
  check(await d.evaluate(() => !!document.querySelector('.video-card iframe, dialog iframe, iframe[src*="youtube"]')), 'a video opens its YouTube player');
  /* Live Google Sheet read as JSONP (<script> from docs.google.com, script-src): answered here with an empty sheet. */
  await d.context().route(/docs\.google\.com\/.*gviz/, (route) => route.fulfill({ contentType: 'text/javascript', body: `${new URL(route.request().url()).searchParams.get('tqx').split(':')[1]}({"status":"ok","table":{"cols":[],"rows":[]}})` }));
  check(await d.evaluate(() => fetchViaJSONP('Editions', 5000).then((r) => r && r.status === 'ok', () => false)), 'live Google Sheet (JSONP) loads under the Content-Security-Policy');
  check(!d.errors.length, `no script errors on desktop${d.errors.length ? ': ' + d.errors.join(' | ') : ''}`);

  /* ---------- phone ---------- */
  console.log('Phone');
  const m = await newPage({ width: 390, height: 844 });
  await m.goto(BASE); await m.waitForTimeout(3000);
  check(await m.evaluate(() => !window.Chart && !document.querySelector('script[src*="vendor/chart"]')), 'phone home: Chart.js waits until the chart is near the screen');
  check(await m.evaluate(() => !document.querySelector('main .page-skel') && !main.querySelector('.loader')), 'phone home: header placeholder and loader are gone');
  await toChart(m, '#progressChart');
  check(await m.evaluate(() => !!(window.Chart && Chart.getChart(document.getElementById('progressChart')))), 'phone home: title-race chart drawn once scrolled to');
  await m.evaluate(() => window.scrollTo(0, 0));
  check(await m.isVisible('#menuBtn'), 'menu button visible');
  check(await m.evaluate(() => { const el = document.querySelector('#leaderboardTable .player-sub'); return !!el && getComputedStyle(el).display !== 'none'; }), 'phone table shows races and gap under each name');
  await m.click('#menuBtn'); await m.waitForTimeout(300);
  check(await m.isVisible('#nav a[data-route="/videos"]'), 'menu shows every page');
  await m.click('#nav a[data-route="/records"]'); await m.waitForTimeout(1500);
  check(/records/i.test(await h1(m)) && !(await m.evaluate(() => document.body.classList.contains('menu-open'))), 'menu navigates and closes');
  for (const hash of ['#/', '#/players', '#/history', '#/maps', '#/rivalries', '#/versus', '#/join', '#/rules']) {
    await go(m, hash);
    check(!(await m.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), `${hash} fits the phone screen`);
    await audit(m, `${hash} on phone`);
  }
  await go(m, '#/');
  for (const width of [390, 768, 360]) {
    await m.setViewportSize({ width, height: 844 }); await m.waitForTimeout(300);
    check(await m.evaluate(() => { const c = document.querySelector('#leaderboardTable tbody tr:not(.empty-row) .pts-cell'); if (!c) return true; const w = c.closest('.table-wrap').getBoundingClientRect(); return c.getBoundingClientRect().right <= w.right + 1; }), `standings table shows Points without scrolling at ${width} px`);
  }
  /* Phone first screen: the standings table starts within about a screen and a half (it was ~2.3 screens down). */
  for (const hash of ['#/', '#/standings/s1']) {
    await go(m, hash, 2500);
    for (const width of [360, 390]) {
      await m.setViewportSize({ width, height: 844 }); await m.waitForTimeout(300);
      const top = await m.evaluate(() => { const t = document.getElementById('leaderboardTable'); return t ? Math.round(t.getBoundingClientRect().top + scrollY) : -1; });
      check(top > 0 && top <= 844 * 1.6, `${hash} at ${width} px: standings table starts ${top} px down (at most 1.6 screens)`);
    }
  }
  await go(m, '#/');
  await m.setViewportSize({ width: 390, height: 844 });
  check(!m.errors.length, `no script errors on phone${m.errors.length ? ': ' + m.errors.join(' | ') : ''}`);

  /* ---------- Cloudflare Pages files: _headers, 404.html, robots.txt, share pages, old address ---------- */
  console.log('Headers, 404 page, share page, old address');
  const ORIGIN = BASE.replace(/\/index\.html$/, '');
  const head = (path) => fetch(ORIGIN + path).then((r) => ({ status: r.status, h: Object.fromEntries(r.headers), text: r.text() }));
  const cc = async (path) => (await head(path)).h['cache-control'] || '(none)';
  for (const [path, want] of [['/assets/site.css', 'public, max-age=31536000, immutable'], ['/assets/js/01-config.js', 'public, max-age=31536000, immutable'],
    ['/assets/fonts/barlow-latin-400-normal.woff2', 'public, max-age=604800'], ['/assets/vendor/chart-4.4.0.umd.js', 'public, max-age=604800'],
    ['/data/s2.json', 'public, max-age=60, must-revalidate'], ['/data/og/standings.png', 'public, max-age=31536000, immutable'], ['/index.html', '(none)']]) {
    const got = await cc(path); check(got === want, `${path} cache: ${got}`);
  }
  const unstamped = [];
  for (const pageFile of ['index.html', '404.html']) for (const m of (await readFile(pageFile, 'utf8')).matchAll(/(?:href|src)="\/?(assets\/(?!fonts\/)[^"]+)"/g)) if (!/\?v=\w+$/.test(m[1])) unstamped.push(m[1]);
  check(!unstamped.length, `every stylesheet and script link (cached for a year) carries a ?v= stamp${unstamped.length ? ': ' + unstamped.join(', ') : ''}`);
  const root = await head('/');
  check(['content-security-policy', 'strict-transport-security', 'permissions-policy', 'x-content-type-options', 'referrer-policy'].every((k) => root.h[k]) && root.h['content-security-policy'].split('default-src').length === 2, 'site pages send the security headers, each once');
  const shareCsp = (await head('/share/s/s1/')).h['content-security-policy'] || '';
  check(/^default-src 'none'/.test(shareCsp) && !/default-src 'self'/.test(shareCsp), 'share pages get their own Content-Security-Policy');
  const robots = await head('/robots.txt');
  check(robots.status === 200 && /^Sitemap: https:\/\/\S+\/sitemap\.xml$/m.test(await robots.text), 'robots.txt points to the sitemap');
  const missingPage = await head('/no/such/page');
  check(missingPage.status === 404 && /Page <em>not found<\/em>/.test(await missingPage.text), 'an address with no file answers 404 with 404.html');
  check((await head('/share/s/s1/')).status === 200 && (await head('/results_generator')).status === 200 && (await head('/sitemap.xml')).status === 200, 'share pages, /results_generator and sitemap.xml still resolve');
  const x = await newPage({ width: 1440, height: 900 });
  await x.goto(ORIGIN + '/no/such/page'); await x.waitForTimeout(500);
  check(/not found/i.test(await h1(x)) && await x.evaluate(() => getComputedStyle(document.body).backgroundColor === 'rgb(10, 11, 13)'), '404 page in the site\'s look');
  check(await x.evaluate(() => ['/#/', '/#/players', '/#/history'].every((h) => document.querySelector(`main a[href="${h}"]`))), '404 page links to Standings, Players and History');
  await audit(x, '404 page');
  await x.context().route(/^https:\/\/speedtas-tm\.pages\.dev\//, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>site</h1>' }));
  await x.goto(ORIGIN + '/share/s/s1/').catch(() => {}); await x.waitForTimeout(800);
  check(x.url() === 'https://speedtas-tm.pages.dev/#/standings/s1', `share page opens the season on the site (${x.url()})`);
  await x.goto(ORIGIN + '/results_generator');
  await x.evaluate(() => localStorage.setItem('speedtas_results_generator_cfg', JSON.stringify({ pattern_tmnf: 'SpeedTAS Season2', role_tmnf: '42' })));
  await x.reload(); await x.waitForTimeout(800);
  check(await x.evaluate(() => { const c = cfg(); return new RegExp(c.pattern, 'i').test('SpeedTAS S3 #4') && c.roleId === '42' && c.placementsSheetId !== c.sheetId; }), 'results generator uses Season 3, also with settings saved during Season 2');
  check(await x.evaluate(() => !!document.getElementById('cfgWorkerBase')), 'results generator works under its Content-Security-Policy');
  check(!x.errors.length, `no script errors or CSP violations on the 404 page, share page and results generator${x.errors.length ? ': ' + x.errors.join(' | ') : ''}`);
  /* The old GitHub Pages address forwards to the same page on pages.dev, #/ part included; the test copy doesn't move. */
  const g = await newPage({ width: 1440, height: 900 });
  let arrived = true;
  await g.context().route(/^https:\/\/kristiano55\.github\.io\/SpeedTAS(-Testing)?\//, async (route) => route.fulfill({ response: await route.fetch({ url: ORIGIN + new URL(route.request().url()).pathname.replace(/^\/SpeedTAS(-Testing)?/, '') }) }));
  await g.context().route(/^https:\/\/speedtas-tm\.pages\.dev\//, (route) => (arrived === false ? route.fulfill({ status: 204 }) : route.fulfill({ contentType: 'text/html', body: '<h1>new address</h1>' })));
  await g.goto('https://kristiano55.github.io/SpeedTAS/#/player/s2/Rio'); await g.waitForTimeout(1500);
  check(g.url() === 'https://speedtas-tm.pages.dev/#/player/s2/Rio', `old address forwards with its #/ part (${g.url()})`);
  arrived = false; // 204: the forward goes nowhere, the visitor sees where the site went
  await g.goto('https://kristiano55.github.io/SpeedTAS/#/players', { waitUntil: 'commit' }); await g.waitForTimeout(1500);
  check(await g.evaluate(() => { const a = document.querySelector('.moved-note a'); return !!a && a.href === 'https://speedtas-tm.pages.dev/#/players' && /moved to/.test(a.parentNode.textContent); }), 'old address shows a "SpeedTAS has moved" link when forwarding fails');
  await g.goto('https://kristiano55.github.io/SpeedTAS-Testing/#/players'); await g.waitForTimeout(2500);
  check(g.url().startsWith('https://kristiano55.github.io/SpeedTAS-Testing/') && /player/i.test(await h1(g)) && !(await g.$('.moved-note')), 'the SpeedTAS-Testing copy stays where it is');

  /* ---------- slow and missing data files ---------- */
  console.log('Slow Season 1, no events.json');
  const s = await newPage({ width: 1440, height: 900 }, { slow: /\/data\/s1\.json/, missing: /\/data\/(events|times|updated)\.json/ });
  await s.goto(BASE + '#/players'); await s.waitForTimeout(1000); // Season 1 (preloading in the background) is still on its way
  check(await s.evaluate(() => !window.Chart && !document.querySelector('script[src*="vendor/chart"]')), 'Chart.js is not loaded on a page without charts');
  await go(s, '#/history/s1', 200); await go(s, '#/maps/s2', 4500);
  check(/maps/i.test(await h1(s)) && (await s.evaluate(() => location.hash)) === '#/maps/s2', `a slow season load doesn't paint over the next page ("${(await h1(s)).trim()}")`);
  check(await s.evaluate(() => document.querySelectorAll('.map-tile').length > 0), 'maps page works without events.json and times.json');
  await go(s, '#/', 2500);
  check(await s.evaluate(() => { const el = document.getElementById('dataAge'); return !!el && el.hidden; }), 'no "Data last changed" line without updated.json');
  check(!s.errors.length, `no script errors with slow and missing files${s.errors.length ? ': ' + s.errors.join(' | ') : ''}`);

  /* ---------- clicks before the first load is done; an old season that can't be loaded ---------- */
  console.log('Slow current season, Season 1 unavailable');
  const [e, f, r] = await Promise.all([newPage({ width: 1440, height: 900 }, { slow: /\/data\/s3\.json/ }), newPage({ width: 1440, height: 900 }, { slow: /\/data\/s3\.json/ }), newPage({ width: 1440, height: 900 }, { missing: /\/data\/s1\.json/ })]);
  await r.addInitScript(() => { delete window.DecompressionStream; }); // no saved copy either
  await Promise.all([e, f, r].map((p) => p.goto(BASE)));
  await e.waitForTimeout(300);
  await Promise.all([go(e, '#/tm20', 6000), go(f, '#/players/s2', 6000), r.waitForTimeout(3000)]);
  check(/TM2020/i.test(await h1(e)) && (await e.evaluate(() => RAW.editions.length > 0)), `TM2020 opened during the first load shows its standings ("${(await h1(e)).trim()}")`);
  await go(e, '#/history/s2', 1500);
  check(/history/i.test(await h1(e)) && (await e.evaluate(() => document.querySelectorAll('.history-item').length > 40 && RAW === DATA.tmnf)), 'and TMNF works after that');
  check(/directory/i.test(await h1(f)), 'a page clicked during the first load opens when the data is in');
  await go(e, '#/tm20', 1500); await e.click('#refreshBtn'); await e.waitForTimeout(200); await go(e, '#/history/s3', 700);
  check(await e.evaluate(() => GAME === 'tmnf' && RAW === DATA.tmnf && RAW !== DATA.tm20 && !/Thoman · 3rd QQ/.test(document.getElementById('app').textContent)), 'Refresh on TM2020, then TMNF: no TM2020 results under Season 3');
  check(await r.evaluate(() => new Promise((done) => { let n = 0; new MutationObserver(() => n++).observe(document.getElementById('app'), { childList: true }); setTimeout(() => done(n < 3 && !!document.querySelector('h1')), 1000); })), 'the home page stays put when Season 1 cannot be loaded');
  check(![e, f, r].some((p) => p.errors.length), `no script errors in those cases${[e, f, r].map((p) => p.errors.join(' | ')).join(' ')}`);

  /* ---------- chart library missing ---------- */
  console.log('Without Chart.js');
  const n = await newPage({ width: 1440, height: 900 }, { blockCharts: true });
  await n.goto(BASE); await n.waitForTimeout(3000); await toChart(n, '#progressChart');
  check(await n.evaluate(() => document.querySelectorAll('.chart-box .chart-fallback').length > 0), 'empty chart explains itself');
  check(!n.errors.length, `no script errors without Chart.js${n.errors.length ? ': ' + n.errors.join(' | ') : ''}`);
} catch (err) {
  fail('check crashed: ' + err.message);
} finally {
  await browser.close();
  server.close();
}
console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll checks passed');
process.exit(failures.length ? 1 : 0);
