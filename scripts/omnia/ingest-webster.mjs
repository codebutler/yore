// Offline ingest: Webster's Revised Unabridged Dictionary (1913) → JSON.
//
// Source: github.com/adambom/dictionary (MIT; text is PG/public domain),
// vendored verbatim at data/omnia/_sources/webster-1913-adambom.json as a
// flat { WORD: definition } map. We normalize the headwords to title-ish
// case, shard by first letter for lazy loading, and emit an index.
//
//   bun scripts/omnia/ingest-webster.mjs

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const SRC = "data/omnia/_sources/webster-1913-adambom.json";
const OUT = "data/omnia/dictionary";
mkdirSync(OUT, { recursive: true });

const raw = JSON.parse(readFileSync(SRC, "utf8"));
const buckets = new Map();
const index = [];

for (const [word, def] of Object.entries(raw)) {
  if (typeof def !== "string" || !def.trim()) continue;
  // Display headword: keep all-caps acronyms, else Capitalize.
  const display = word.length <= 3 ? word : word[0] + word.slice(1).toLowerCase();
  const letter = /[A-Z]/.test(word[0]) ? word[0].toLowerCase() : "_";
  if (!buckets.has(letter)) buckets.set(letter, []);
  buckets.get(letter).push({ word: display, def: def.trim() });
  index.push({ word: display, letter });
}

for (const [letter, arr] of buckets) {
  arr.sort((a, b) => a.word.localeCompare(b.word));
  writeFileSync(`${OUT}/${letter}.json`, JSON.stringify(arr));
}
index.sort((a, b) => a.word.localeCompare(b.word));
writeFileSync(`${OUT}/index.json`, JSON.stringify(index));
console.log(`Webster: ${index.length} entries across ${buckets.size} buckets → ${OUT}`);
