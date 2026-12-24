# SpeedTAS stats site

Standings, results, records and rivalries for SpeedTAS, the one-hour Trackmania TAS competition.
Live site: **SpeedTAS** (https://speedtas-tm.pages.dev/, also at https://kristiano55.github.io/SpeedTAS/). **SpeedTAS-Testing** is the old test copy; its data
robot only runs when started by hand. GitHub Pages, plain HTML/CSS/JS, no build step. Link previews take their address
from the repo the Action runs in.

## Files

| Path | What it is |
|---|---|
| `index.html` | The page shell: header, link-preview tags, and the list of styles/scripts |
| `404.html` | "Page not found" for any address with no file (Cloudflare Pages); no scripts |
| `_headers` | Cloudflare Pages headers: Content-Security-Policy, security headers, cache times (stamped assets a year, data a minute) |
| `robots.txt` | Allows everything and names the sitemap (written by `scripts/share-pages.mjs` with `sitemap.xml`) |
| `assets/site.css` | All styles, starting with the self-hosted fonts |
| `assets/fonts/` | Barlow, Barlow Condensed, JetBrains Mono (OFL, latin + latin-ext); never renamed, so not version-stamped |
| `assets/vendor/` | Chart.js 4.4.0 (MIT), served from this site so the charts don't depend on a CDN; loaded when the first chart is drawn |
| `assets/js/` | The app, split by section and loaded in this order (they share one global scope): |
| &nbsp;&nbsp;`01-config.js` | Sheet IDs, points, seasons and schedule, shared state, the `main` element |
| &nbsp;&nbsp;`02-names.js` | `escapeHtml` and player identity (aliases, spelling matches, Discord IDs, cross-season rows) |
| &nbsp;&nbsp;`03-sources.js` | TM2020 data, TAS Exchange events and times, maps, edition videos, the Discord results post |
| &nbsp;&nbsp;`04-season-data.js` | Champions, the shareable season card, game/season themes, sheet loading, avatars |
| &nbsp;&nbsp;`05-stats.js` | Standings and player stats (`computeAll`, best-of scoring), custom profile pictures |
| &nbsp;&nbsp;`06-view-helpers.js` | Small shared bits of HTML (form chips, avatars, season pickers), pop-ups (`openModal`, native `<dialog>`), avatar modal, colours |
| &nbsp;&nbsp;`07-home.js` | Standings page, countdown, who-can-still-win, live Saturday banner |
| &nbsp;&nbsp;`08-charts-pages.js` | Charts, players, profiles, history, edition pages, Head2Head |
| &nbsp;&nbsp;`09-records.js` | Records and rivalries |
| &nbsp;&nbsp;`10-videos.js` | Videos page (Worker → YouTube feed → saved `data/videos.json`), How to join and Rules pages |
| &nbsp;&nbsp;`11-router.js` | Reading the address, the phone menu, picking the page to draw (render counter, "Page not found") |
| &nbsp;&nbsp;`12-boot.js` | Search, refresh, status banner, manual import, start-up, tab titles, focus after a page change, skip link |
| `data/` | Results, events, maps, videos, avatars, map thumbnails and the preview image, written by the data Action |
| `scripts/update-data.mjs` | The data Action's run order, self-test and command line |
| `scripts/lib/*.mjs` | Its parts: config, sheets, events, names, inputs, maps, media, guard, common |
| `scripts/project-map.mjs` | Writes `docs/project-map.md` (every part, file and function) from the code and `scripts/project-map.json` |
| `data/fixtures/s3-sample.json` | Season 3 sample data for `npm run sim` (never loaded by the site) |
| `scripts/og-image.mjs` | Draws `data/og/standings.png` (top 10) for Discord/X link previews |
| `scripts/stamp-assets.mjs` | Adds `?v=<hash>` to every asset link in `index.html` and `404.html` |
| `scripts/site-check.mjs` | Opens every page on desktop and phone with the `_headers` headers and fails on errors or CSP violations (run on every push by `site-check.yml`) |

## Editing

- **Commands** (`package.json`): `npm run setup` once, then `npm run check` after any change (stamps assets, rebuilds
  the project map, self-test, full site check) and `npm run sim` (site check with Season 3 sample data).
- After changing anything in `assets/`, run `node scripts/stamp-assets.mjs` (part of `npm run check`) so browsers fetch the new files
  (the data Action also runs it).
- The script files run in order. Code that runs immediately at load must only use things from the same or an
  earlier file; inside functions and event handlers anything can be used. Adding a file: add it to `index.html`
  in the right place and to the table above.
- Colours live in the CSS variables at the top of `assets/site.css`; the charts read them from there too.
- Every outside service is optional: the site must still work (with a note) when the Worker, Google Sheets,
  YouTube, Discord or TAS Exchange is down. The site check blocks all of them to make sure.
- Every push runs the Site check workflow; a red ✗ on the commit means something broke (GitHub emails you).
  It also runs an accessibility audit (axe-core) on every page. Run it by hand:
  `npm install --no-save playwright axe-core && npx playwright install chromium && node scripts/site-check.mjs`
- The data Action (`.github/workflows/update-data.yml`) keeps `data/` up to date on its own:
  - **When:** every 30 minutes on Saturday 17:17–21:47 UTC (covers the edition in summer and winter time), Sunday 12:17 UTC,
    and a Wednesday maintenance run. Or by hand from the Actions tab ("Run workflow").
  - **Safe:** a source that's down keeps its previous file. Sheet data that would lose editions the site already has is
    refused (run by hand with "allow removals" if you deleted them on purpose). The new data is tested with the full
    site check before it's published; if the site breaks with it, nothing is published.
  - **Quiet:** a file is only rewritten when its content changes, so runs without news make no commit. Commit messages
    say what changed ("data: s3 #4 added; s3 times for #4").
  - **Alerts:** any problem (a source down, refused sheet data, a Saturday edition still without results the next day,
    a failed site check) opens a GitHub issue labelled `data-update` (GitHub emails you). So does anything you have to look
    at: a tie, an unknown name, an edition held back, an event by another host. A new comment comes only when the list
    changes, and the next clean run closes the issue.
  - **Auto-import:** a finished edition is added from TAS Exchange before it's in the sheet, except when a run is under a
    host's name (it may be another player's: fill in the sheet) or some times are still hidden. Events are read again for
    14 days, so corrected or removed runs are picked up.
  - **Season 3 maps** are found on TMX by name ("SpeedTAS 3 #4"); no pack id needed.
  - **Inputs:** TMNF runs are saved as TMInterface scripts (`data/inputs/<replay>.txt`). TM2020 runs are saved in
    the TM2020 TAS format with the seed (`data/inputs/tm20/<replay>.txt`), decoded from the event's replay download
    with TAS Exchange's own input extractor, which runs sandboxed (no token, no repository access).
    `node scripts/update-data.mjs --probe-tm20 <event> <replay>` decodes one TM2020 replay without saving anything.
  - **Link previews:** `scripts/share-pages.mjs` writes `share/` pages (one per player per season, edition and
    season table) with their own Discord/X title, text and JPEG picture, plus `sitemap.xml`. It draws the
    pictures with the site itself in headless Chromium, so the numbers always match. Pictures are redrawn only
    when their content changes; run the workflow with "rebuild share pages" to redraw all of them.
    "Copy link" on profiles and editions and the Discord results post use these links.
  - Each run's report is on the run's summary page in the Actions tab.