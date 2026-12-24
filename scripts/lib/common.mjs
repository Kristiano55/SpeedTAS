// scripts/lib/common.mjs — Shared by every part of the data update: output folder, user agent, HTTP get, JSON read/write, the run report.
// Part of scripts/update-data.mjs (see the top of that file for what a run does).
import { readFile, writeFile } from 'node:fs/promises';

export const OUT = 'data';

export const UA = `SpeedTAS data updater (github.com/${process.env.GITHUB_REPOSITORY || 'Kristiano55/SpeedTAS'})`;

export const FETCH_TIMEOUT_MS = 15000;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* Milliseconds a Retry-After header asks for (seconds or an HTTP date); 2 s when there is none. */
export function retryAfterMs(value, now = Date.now()) {
  if (value == null || value === '') return 2000;
  if (/^\s*\d+(\.\d+)?\s*$/.test(value)) return Math.round(parseFloat(value) * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? 2000 : Math.max(0, at - now);
}

/* HTTP request with a 15 s timeout (one hung server can't stall the run). A 429 or 503 is tried once more after the
   wait the server asks for (Retry-After, at most a minute; longer waits are not worth it, the next run retries). */
export async function get(url, opts = {}) {
  const { timeout = FETCH_TIMEOUT_MS, headers = {}, ...rest } = opts;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...rest, headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(timeout) });
    if (attempt === 0 && (res.status === 429 || res.status === 503)) {
      const wait = retryAfterMs(res.headers.get('retry-after'));
      if (wait <= 60000) {
        await res.body?.cancel().catch(() => {});
        await sleep(wait);
        continue;
      }
    }
    return res;
  }
}

/* problems = a source failed or was refused; attention = data is fine but Kristiano has to look at something (a tie, an
   unknown name, an edition held back). Both open the "data update" issue; warnings only show in the run's own report. */
export const REPORT = { problems: [], attention: [], warnings: [], changes: [], notes: [] };

/* A player, map or edition name as it may appear in the run report (which becomes a GitHub issue): no mentions,
   links or HTML, shown as code. */
export const cleanText = (s) => String(s).replace(/[@[\]<>`]/g, '').replace(/\s+/g, ' ').trim();

export const safeName = (s) => `\`${cleanText(s)}\``;

export async function readJson(f, d) { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return d; } }

export const writeJson = (f, data) => writeFile(f, JSON.stringify(data, null, 1) + '\n');

/* Rewrites a data file only when its content (ignoring updatedAt) changed, so a run without news makes no commit. */
export async function writeJsonIfChanged(f, data, now) {
  const { updatedAt, ...prev } = await readJson(f, {});
  const { updatedAt: _, ...next } = data;
  if (JSON.stringify(prev) === JSON.stringify(next)) return false;
  await writeJson(f, { ...next, updatedAt: now });
  return true;
}
