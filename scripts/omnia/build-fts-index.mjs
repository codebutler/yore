// Build-time inverted index for Omnia full-text search (issue #287).
//
// Reads the already-built encyclopedia shards (data/omnia/encyclopedia/<bucket>.json,
// each {id, title, html}[]) — produced by ingest-eb1911.mjs — strips each
// article body to plain text, tokenizes it (js/omnia/fts.js, the SAME tokenizer
// the app queries with), and emits a word→articles inverted index sharded by
// the token's first letter:
//
//   data/omnia/encyclopedia/fts/meta.json   {version, docs, terms, shards[]}
//   data/omnia/encyclopedia/fts/docs.json   [slugId, …]  (docNum → article id)
//   data/omnia/encyclopedia/fts/<key>.json  { token: [[docNum, tf], …], … }
//
// docNum is an index into docs.json; the app maps it back to a title-index
// entry by id. Postings are sorted by docNum, shards are key-sorted, and the
// token keys within a shard are sorted — so a clean tree yields byte-identical
// output (there's a determinism test in build-fts-index.test.js).
//
// The shards ride along on the "omnia" disc image (build-omnia-iso-package.mjs
// recurses encyclopedia/fts/), so full-text mode loads zero bytes from the
// network — it fetches the relevant fts/<key>.json slices off the mounted
// volume, exactly like the article shards.
//
//   bun scripts/omnia/build-fts-index.mjs
//
// This is a BUILD-TIME script. Run it after ingest-eb1911.mjs, then rebuild +
// re-upload the disc and bump the registry version (see .claude/rules/disc-packages.md).

import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tokenize, shardKey } from "../../js/omnia/fts.js";

const ENC_DIR = fileURLToPath(new URL("../../data/omnia/encyclopedia/", import.meta.url));
const OUT_DIR = `${ENC_DIR}fts/`;
const VERSION = 1;

// Minimal HTML → text: drop tags, decode the handful of entities our ingest
// emits, collapse whitespace. The bodies are our own sanitized markup, not
// arbitrary HTML, so a regex strip is sufficient (and fast over ~40k articles).
export function stripHtml(html) {
  return (html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ");
}

// Build the index from an array of {id, title, html} articles. Pure (no I/O)
// so the test can drive it with a synthetic corpus. Returns the files to write.
export function buildIndex(articles) {
  const docs = []; // docNum → slug id
  // token → Map<docNum, tf>
  const postings = new Map();
  for (const art of articles) {
    const docNum = docs.length;
    docs.push(art.id);
    // Title text is indexed alongside the body so a headword-only term still
    // matches in full-text mode; the title boost is applied at query time.
    const text = `${art.title} ${stripHtml(art.html)}`;
    for (const tok of tokenize(text)) {
      let m = postings.get(tok);
      if (!m) postings.set(tok, (m = new Map()));
      m.set(docNum, (m.get(docNum) || 0) + 1);
    }
  }

  // Partition tokens into shards by first letter, emitting deterministic
  // (sorted) postings + token order.
  const shards = new Map(); // key → { token: [[docNum,tf],…] }
  for (const [tok, m] of postings) {
    const key = shardKey(tok);
    let s = shards.get(key);
    if (!s) shards.set(key, (s = {}));
    s[tok] = [...m.entries()].sort((a, b) => a[0] - b[0]);
  }

  const files = {};
  const shardKeys = [...shards.keys()].sort();
  for (const key of shardKeys) {
    const obj = shards.get(key);
    const sorted = {};
    for (const tok of Object.keys(obj).sort()) sorted[tok] = obj[tok];
    files[`${key}.json`] = JSON.stringify(sorted);
  }
  files["docs.json"] = JSON.stringify(docs);
  files["meta.json"] = JSON.stringify({
    version: VERSION,
    docs: docs.length,
    terms: postings.size,
    shards: shardKeys,
  });
  return files;
}

function main() {
  if (!existsSync(ENC_DIR)) {
    console.error(`no ${ENC_DIR} — run ingest-eb1911.mjs first`);
    process.exit(1);
  }
  const articles = [];
  const names = readdirSync(ENC_DIR)
    .filter((n) => n.endsWith(".json") && n !== "index.json" && !n.startsWith("_"))
    .sort();
  for (const name of names) {
    const arr = JSON.parse(readFileSync(`${ENC_DIR}${name}`, "utf8"));
    for (const a of arr) articles.push(a);
  }
  console.log(`indexing ${articles.length} articles from ${names.length} buckets…`);

  const files = buildIndex(articles);
  mkdirSync(OUT_DIR, { recursive: true });
  let bytes = 0;
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(`${OUT_DIR}${name}`, content);
    bytes += Buffer.byteLength(content);
  }
  const meta = JSON.parse(files["meta.json"]);
  console.log(
    `built fts index: ${meta.terms} terms over ${meta.docs} docs, ` +
      `${meta.shards.length} shards, ${(bytes / 1e6).toFixed(1)} MB → ${OUT_DIR}`,
  );
}

if (import.meta.main) main();
