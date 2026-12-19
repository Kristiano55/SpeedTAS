// Browser check of the whole site, run by .github/workflows/site-check.yml on every push.
//   npm install --no-save playwright && npx playwright install chromium && node scripts/site-check.mjs
// Serves the repo locally, blocks every outside service (Worker, Discord, TAS Exchange, TMX, YouTube, Google) so a
// check never adds load to them, and opens every page on desktop and phone. Exits 1 on any failure.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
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
  await page.addScriptTag({ content: AXE });
  const found = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] })).violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} (${v.nodes.length}): ${v.nodes[0].target.join(' ')}`));
  check(!found.length, `${label}: no serious accessibility problems${found.length ? ' — ' + found.join(' | ') : ''}`);
}

const ROOT = process.cwd();
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const server = http.createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(join(ROOT, path === '/' ? 'index.html' : path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' }); res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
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
  await d.click('#leaderboardTable th[data-key="points"]'); await d.waitForTimeout(400); // back to the normal order for the checks below
  const rangeBtn = await d.$('[data-filter="5"]');
  if (rangeBtn) {
    await rangeBtn.click(); await d.waitForTimeout(400);
    check((await srStatus(d)) === 'Showing the last 5 editions', `range filter is announced ("${await srStatus(d)}")`);
    await d.click('[data-filter="all"]'); await d.waitForTimeout(400);
    check(/^Showing all \d+ editions?$/.test(await srStatus(d)), `"All editions" is announced ("${await srStatus(d)}")`);
  }
  await d.mouse.move(0, 0); // leave no hover state behind for the accessibility audits below
  /* "Data updated N ago" by the table: the home page only, from data/updated.json, exact time in <time>. */
  check(await d.evaluate(() => { const el = document.getElementById('dataAge'), t = el && el.querySelector('time'); return !!t && !el.hidden && /^Data updated (just now|\d+ (min|h|days) ago)$/.test(el.textContent) && !isNaN(Date.parse(t.getAttribute('datetime'))) && !!t.title; }), `home says when the data was last updated ("${await d.evaluate(() => (document.getElementById('dataAge') || {}).textContent || '')}")`);
  const routes = { '#/players': /player/i, '#/history': /history/i, '#/maps': /maps/i, '#/records': /records/i, '#/rivalries': /rival/i, '#/versus': /head/i, '#/videos': /video/i, '#/tm20': /TM2020/i, '#/': /standings/i };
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
  await go(d, '#/records/s1', 2500);
  check(await d.evaluate(() => { const l = [...document.querySelectorAll('#recordContent a[href*="/player/"]')]; return l.length > 0 && l.every((a) => a.getAttribute('href').startsWith('#/player/s1/')); }), 'record holders link to their Season 1 profile');
  if (!SIM) {
    await go(d, '#/records/s3', 2000);
    check(await d.evaluate(() => document.querySelectorAll('#recordContent .empty-state').length === 1 && !document.querySelector('#recordContent .record-card')), 'Season 3 records without results: one empty message');
  }
  await go(d, '#/maps/s2', 2500);
  check(await d.evaluate(() => document.querySelectorAll('.map-tile').length > 0 && !/[\u{1F300}-\u{1FAFF}]/u.test(document.querySelector('main').textContent)), 'maps page has tiles and no emoji');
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
  check(await d.evaluate(() => !document.getElementById('dataAge')), 'season archive page has no "Data updated" line');
  await d.click('[data-table-season="s2"]'); await d.waitForTimeout(2000);
  check(/Season 2/i.test(await h1(d)), 'season switcher opens Season 2');
  check((await srStatus(d)) === 'Showing Season 2 standings', `season switcher is announced ("${await srStatus(d)}")`);
  await go(d, '#/', 1500);
  await go(d, '#/videos', 2500);
  check(await d.evaluate(() => document.querySelectorAll('.video-card').length > 0), 'videos list from the saved file when YouTube is down');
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
  for (const hash of ['#/', '#/players', '#/history', '#/maps', '#/rivalries', '#/versus']) {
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

  /* ---------- slow and missing data files ---------- */
  console.log('Slow Season 1, no events.json');
  const s = await newPage({ width: 1440, height: 900 }, { slow: /\/data\/s1\.json/, missing: /\/data\/(events|times|updated)\.json/ });
  await s.goto(BASE + '#/players'); await s.waitForTimeout(1000); // Season 1 (preloading in the background) is still on its way
  check(await s.evaluate(() => !window.Chart && !document.querySelector('script[src*="vendor/chart"]')), 'Chart.js is not loaded on a page without charts');
  await go(s, '#/history/s1', 200); await go(s, '#/maps/s2', 4500);
  check(/maps/i.test(await h1(s)) && (await s.evaluate(() => location.hash)) === '#/maps/s2', `a slow season load doesn't paint over the next page ("${(await h1(s)).trim()}")`);
  check(await s.evaluate(() => document.querySelectorAll('.map-tile').length > 0), 'maps page works without events.json and times.json');
  await go(s, '#/', 2500);
  check(await s.evaluate(() => { const el = document.getElementById('dataAge'); return !!el && el.hidden; }), 'no "Data updated" line without updated.json');
  check(!s.errors.length, `no script errors with slow and missing files${s.errors.length ? ': ' + s.errors.join(' | ') : ''}`);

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
