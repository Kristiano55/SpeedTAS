# SpeedTAS — notes for Claude

Trackmania TAS competition stats site (players get one hour to TAS a map). Vanilla HTML/CSS/JS,
no build step: https://speedtas-tm.pages.dev/ (Cloudflare Pages, auto-deploys every push to main; the github.io copy still works) · repo Kristiano55/SpeedTAS (live since 28 Nov 2026;
Kristiano55/SpeedTAS-Testing is the old test copy, push to both until Kristiano says otherwise).

## Find things fast
- **Read `docs/project-map.md` first.** It lists every part, file, line range and function (generated from the
  code, always current). Open only the lines you need; don't read or grep whole files to orient yourself.
- Website: `index.html`, `assets/site.css`, `assets/js/01-…12-*.js` (classic scripts, one shared global scope,
  load order matters only for code that runs at load). Data robot: `scripts/update-data.mjs` (run order + CLI)
  with parts in `scripts/lib/`. Link previews: `scripts/share-pages.mjs`, `scripts/og-image.mjs`.

## Commands
- `npm run setup` once per session (playwright + axe-core + chromium; nothing is committed).
- `npm run check` after any change: stamps assets, rebuilds the map, self-test, full site check. CI fails if
  `index.html` stamps or `docs/project-map.md` are stale, so commit both with the change.
- `npm run sim` site check with Season 3 sample data (`data/fixtures/s3-sample.json`).
- `npm test` offline parser self-test. `node scripts/update-data.mjs --probe-tm20 <event> <replay>` / `--probe-maps`.
- Locally set `CHROME_PATH=/usr/bin/google-chrome` if playwright's own browser isn't installed.

## Rules
- Never change results, points, ranking, tie-breaks, name aliases, season boundaries or historical data unless
  Kristiano asks explicitly. Keep TMNF and TM2020 data, selectors and themes separate.
- No frameworks or new site dependencies. Escape every sheet value and player name. No secrets in the repo.
- Keep every route and feature working (home, players, profiles, history, editions, maps, records, rivalries,
  versus, videos, #/tm20, Copy link, results post, inputs, share pages).
- When done and `npm run check` passes: commit and push straight to `main` (Kristiano's standing instruction),
  then say what changed and what was tested. End commit messages with the Co-Authored-By line.
- New function in a new file or section? Add it to `scripts/project-map.json`, or the map check fails.
- A page that writes into `main` after an async load takes `const live = renderTicket()` first and checks `live()`
  before writing, so a slow load never paints over the page the visitor moved on to. Pop-ups use `openModal()`.

## Facts that are easy to get wrong
- TAS Exchange numbers TMNF and TM2020 replays separately; its replayData API only knows TMNF. TM2020 inputs come
  from `/events/<event>/replays/<replay>/download` (see `docs/project-map.md` → Inputs).
- Event titles must look like "SpeedTAS S3 #4" / "SpeedTAS Season 3 #4"; S3 maps "SpeedTAS 3 #4" on TMX.
- Season 2 ends with #45 (28 Nov 2026, counts for points). S2 "Edition 100" is a deliberate special. Season 3:
  best 9 of 12. The planned start is in Kristiano's notes, not public: `start: null`, `SCHEDULE_BREAKS = []` and
  `announced: false` in `assets/js/01-config.js` keep it out of the served files. Don't write the date anywhere in
  this repo (code, docs, commits) until Kristiano says it's public; then fill those three in.
- Data commits come from `speedtas-bot` (update-data.yml: Saturday every 30 min 17:17–21:47 UTC, Sunday,
  Wednesday). Problems and things to check (ties, unknown names, held-back editions) open a GitHub issue
  labelled `data-update`; the next clean run closes it.

- TAS Exchange event pages have no results table (since late 2026): the runs sit in the page's start script as a JavaScript
  literal (`event:{...},replays:[...]`, times in ms). `readEventPage` in `scripts/lib/events.mjs` parses it without running it,
  and nothing is taken before `end_time`. A page it can't read opens an issue. The Worker's `/event-results` still looks for the table.
- The robot never scores a run under a host's name (`EVENT_HOSTS`): Kristiano uploads for others and sometimes competes,
  so that edition waits for the sheet.
- Hosting files: `_headers` (cache + Content-Security-Policy; a new external origin must be added there or the site
  check fails), `404.html`, `robots.txt` (written by share-pages.mjs). Player pictures are saved in `data/avatars/`.
- The robot is also started by a Cloudflare Worker cron (`docs/robot-cron-worker.js`), GitHub's schedule is the backup.

## Working from Claude's workspace
- tmtas.exchange, tmnf.exchange and github.io are usually unreachable from the workspace shell. Test
  network-dependent changes on a branch: push it, `gh workflow run update-data.yml --ref <branch>`, read the log.
  Branch runs commit to the branch and never open issues. Branches can't be deleted from here; tell Kristiano.
- Decisions, postmortems and the improvement log live in the Claude project docs ("SpeedTAS Season 3").
