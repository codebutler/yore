// Build the aria2/paced-fetcher URL list from the AUTHORITATIVE per-section
// _images.json manifests (the exact set of plates the articles reference,
// produced by the corpus ingest) — NOT from Commons categories, which are
// neither complete (articles reuse general-Commons images outside the EB1911
// category) nor exact. Each manifest entry is { name, file }: `file` is the
// canonical Commons filename (→ deterministic upload.wikimedia.org URL via md5),
// `name` is the on-disc name the reader looks up.
//
//   bun scripts/omnia/urllist-from-manifest.mjs <dir:manifest.json> …
//   e.g. bun scripts/omnia/urllist-from-manifest.mjs \
//          encyclopedia:data/omnia/encyclopedia/_images.json

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { canonicalFile } from "./wiki-images.js";

const OUT_DIR = "data/omnia-images";

function originalUrl(canonicalUnderscored) {
  const md5 = createHash("md5").update(canonicalUnderscored).digest("hex");
  return `https://upload.wikimedia.org/wikipedia/commons/${md5[0]}/${md5[0]}${md5[1]}/${encodeURIComponent(canonicalUnderscored)}`;
}

function loadManifest(path) {
  let raw = readFileSync(path);
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
  return JSON.parse(raw.toString("utf8"));
}

const sources = process.argv.slice(2).map((a) => {
  const i = a.indexOf(":");
  return { dir: a.slice(0, i), path: a.slice(i + 1) };
});
if (!sources.length) {
  console.error("usage: bun urllist-from-manifest.mjs <dir:manifest.json> [<dir:manifest.json> …]");
  process.exit(1);
}

mkdirSync(OUT_DIR, { recursive: true });
const lines = [];
let total = 0;
const seen = new Set();
for (const { dir, path } of sources) {
  const entries = loadManifest(path);
  let n = 0;
  for (const e of entries) {
    const name = e.name ?? e;
    const file = e.file ?? e;
    const key = `${dir}/${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(originalUrl(canonicalFile(file)), `  dir=${OUT_DIR}/${dir}`, `  out=${name}`);
    n++;
  }
  total += n;
  console.log(`${dir}: ${n} referenced plates`);
}
writeFileSync(`${OUT_DIR}/urls.txt`, lines.join("\n") + "\n");
console.log(`\nWrote ${total} URLs → ${OUT_DIR}/urls.txt (authoritative referenced set)`);
