// scripts/lib/config.mjs — Every source and limit in one place: sheet ids, TAS Exchange event sets and scan limits, TMX map packs, map search, auto-import.
// Part of scripts/update-data.mjs (see the top of that file for what a run does).

/* The site's public address: link previews (share/ pages, og tags), the canonical tag and sitemap.xml use it.
   LIVE_ADDRESS is the live site's own address (Cloudflare Pages); empty means it's still the github.io one.
   Any other copy of the repo (SpeedTAS-Testing) always uses its own github.io address. */
const LIVE_ADDRESS = 'https://speedtas-tm.pages.dev/';
const [OWNER, REPO] = (process.env.GITHUB_REPOSITORY || 'Kristiano55/SpeedTAS').split('/');
export const SITE = (REPO === 'SpeedTAS' && LIVE_ADDRESS) || `https://${OWNER.toLowerCase()}.github.io/${REPO}/`;

export const SHEETS = {
  // Current season. The sheet must be shared as "Anyone with the link can view".
  s3: { kind: 'gviz', id: '1Ylmj87seG1TF7ZRlnx8puwTFt39tAKdPF0JEpfhcTOc', sheet: 'Editions' },
  s2: { kind: 'gviz', id: '1g7M1IWvDlqmUkUWB6oSX-HKf7tCpAmaQK_nvNGBEppw', sheet: 'Editions' },
  s1: { kind: 'csv', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vT2PVKpC2mV_UWnXg6ouoPooQ6lgJlPLNIen11GniPy0q3m40b9CL_VTyhWP0V2cGEMItY7c75LLjZH/pub?output=csv' },
  tm20: { kind: 'csv', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRDvd1q6-1ze91Uv30Lm4nOjkx9Q-r2ceqkSetJIeILpYzBfRKlwU-wT6GhJ2Xh_b3XLLIYMrsBb1m_/pub?output=csv', mustStartWith: '👥' },
};

export const EVENT_SETS = {
  s2: /SpeedTAS Season2/i,
  s3: /SpeedTAS (Season ?3|S3)\b/i,
  tm20: /SpeedTAS TM20/i,
};

/* Who hosts the official events on TAS Exchange (the page shows "SpeedTAS Season2 #45 by Kristiano · TMNF / TMUF").
   An event by anyone else is skipped and reported, so a look-alike event can't feed the standings. Case and symbols
   are ignored. Add a name here if someone else hosts an official event. */
export const EVENT_HOSTS = ['Kristiano'];

export const EVENT_SCAN_FROM = 40;

      // lowest event id worth checking
export const EVENT_SCAN_KNOWN = 270;

    // events up to here already exist (Nov 2026): the first run reads them all, holes included
export const EVENT_LOOKAHEAD = 15;

      // this many missing ids in a row = past the newest event
export const RESULT_RECHECKS = 12;

      // most event pages re-read per run for hidden or corrected results
export const RESULT_RETRY_DAYS = 14;

  // an event is re-read on every run for this many days after it was first seen (hidden times, corrections, removed runs)
export const EVENT_RENAME_CHECKS = 10;

  // the newest event ids that aren't a SpeedTAS edition are read again each run: a draft may have been renamed since
export const STUCK_EVENT_DAYS = 8;

  // an event still without results this long after it was first seen is reported
export const EVENT_RETRY_MAX = 10;

  // an event id that errored (5xx, 429, 403, network) is retried on later runs, at most this many times
export const REPLAY_BACKFILL = 50;

      // most older events re-read per run to pick up their replay ids
export const INPUT_FETCHES = 120;

       // most input files downloaded per run (the backlog spreads over a few runs)
export const INPUT_PAUSE_MS = 250;

  // pause before each input download, to go easy on TAS Exchange
export const AUTO_IMPORT = { s3: 's3', tm20: 'tm20' };

export const MAP_PACKS = { s1: 11621132, s2: 13122890 };

/* Who uploads the official maps (every Season 1 and 2 map on TMX lists kristian55; every TM2020 map on TAS Exchange is by
   kristiano55). A map found by name search whose authors don't include one of these is skipped and reported, so a
   look-alike upload can't take an edition's place. Add a name here if a guest builds an official map. */
export const MAP_AUTHORS = { tmnf: ['kristian55'], tm20: ['kristiano55'] };

export const MAP_SEARCH = { s3: { query: 'SpeedTAS 3', name: /^\s*SpeedTAS\s*(?:S(?:eason)?\s*)?3\s*#\s*0*(\d+)\b/i, authors: MAP_AUTHORS.tmnf } };

export const MAP_SEASONS = [...new Set([...Object.keys(MAP_PACKS), ...Object.keys(MAP_SEARCH)])];

export const MAP_FIELDS = 'TrackId,TrackName,Authors[],AuthorTime,WRReplay.ReplayTime,WRReplay.User.Name,HasThumbnail';

/* TAS Exchange name -> sheet name, for names the history can't work out on its own. Keys are lower-case, letters/digits only. */
export const MANUAL_ALIASES = {};
