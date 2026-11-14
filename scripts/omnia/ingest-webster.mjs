// Offline ingest: Webster's Revised Unabridged Dictionary (1913) → JSON.
//
// Source: github.com/adambom/dictionary (MIT; text is PG/public domain),
// vendored verbatim at data/omnia/_sources/webster-1913-adambom.json as a
// flat { WORD: definition } map. We normalize the headwords to title-ish
// case, shard by first letter for lazy loading, and emit an index.
//
//   bun scripts/omnia/ingest-webster.mjs

import { z } from "zod";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const SRC = "data/omnia/_sources/webster-1913-adambom.json";
const OUT = "data/omnia/dictionary";
mkdirSync(OUT, { recursive: true });

const raw = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(SRC, "utf8")));
/** @type {Map<string,{word:string,def:string}[]>} */
const buckets = new Map();
const index = [];

for (const [word, def] of Object.entries(raw)) {
  if (typeof def !== "string" || !def.trim()) continue;
  // Display headword: keep all-caps acronyms, else Capitalize.
  const first = word.at(0) ?? "";
  const display = word.length <= 3 ? word : first + word.slice(1).toLowerCase();
  const letter = /[A-Z]/.test(first) ? first.toLowerCase() : "_";
  const words = buckets.get(letter) ?? [];
  words.push({ word: display, def: def.trim() });
  buckets.set(letter, words);
  index.push({ word: display, letter });
}

for (const [letter, arr] of buckets) {
  arr.sort((a, b) => a.word.localeCompare(b.word));
  writeFileSync(`${OUT}/${letter}.json`, JSON.stringify(arr));
}
index.sort((a, b) => a.word.localeCompare(b.word));
writeFileSync(`${OUT}/index.json`, JSON.stringify(index));
console.log(
  `Webster: ${String(index.length)} entries across ${String(buckets.size)} buckets → ${OUT}`,
);
