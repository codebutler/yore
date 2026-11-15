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

import { z } from "zod";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { canonicalFile } from "./wiki-images.js";

const OUT_DIR = "data/omnia-images";

/** @param {string} canonicalUnderscored */
function originalUrl(canonicalUnderscored) {
  const md5 = createHash("md5").update(canonicalUnderscored).digest("hex");
  return `https://upload.wikimedia.org/wikipedia/commons/${String(md5[0])}/${String(md5[0])}${String(md5[1])}/${encodeURIComponent(canonicalUnderscored)}`;
}

/** @param {string} path */
function loadManifest(path) {
  let raw = readFileSync(path);
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
  return z
    .array(z.union([z.string(), z.object({ name: z.string(), file: z.string() })]))
    .parse(JSON.parse(raw.toString("utf8")));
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
    const name = typeof e === "string" ? e : e.name;
    const file = typeof e === "string" ? e : e.file;
    const key = `${dir}/${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(originalUrl(canonicalFile(file)), `  dir=${OUT_DIR}/${dir}`, `  out=${name}`);
    n++;
  }
  total += n;
  console.log(`${dir}: ${String(n)} referenced plates`);
}
writeFileSync(`${OUT_DIR}/urls.txt`, lines.join("\n") + "\n");
console.log(`\nWrote ${String(total)} URLs → ${OUT_DIR}/urls.txt (authoritative referenced set)`);
