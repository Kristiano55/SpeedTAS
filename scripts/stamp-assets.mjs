// Stamps every assets/ link in index.html and 404.html with a short hash of that file (?v=...), so a browser never
// combines a new page with an old cached script or stylesheet (_headers caches stamped assets for a year). Run after
// editing anything in assets/:
//   node scripts/stamp-assets.mjs
// The data Action runs it too, as a safety net.
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const hashes = new Map();
let changed = 0;
for (const page of ['index.html', '404.html']) {
  let html = await readFile(page, 'utf8');
  const before = html;
  const refs = [...html.matchAll(/(?:href|src)="\/?(assets\/[^"?]+)(?:\?v=[^"]*)?"/g)].map((m) => m[1])
    .filter((f) => !f.startsWith('assets/fonts/')); // font files never change, and site.css links them without ?v
  for (const file of new Set(refs)) {
    if (!hashes.has(file)) hashes.set(file, createHash('sha1').update(await readFile(file)).digest('hex').slice(0, 10));
    html = html.replace(new RegExp(`((?:href|src)="\\/?${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?:\\?v=[^"]*)?"`, 'g'), `$1?v=${hashes.get(file)}"`);
  }
  if (html !== before) { await writeFile(page, html); changed++; }
}
console.log(`assets: ${hashes.size} files stamped${changed ? ` (${changed} page(s) updated)` : ', no change'}`);
