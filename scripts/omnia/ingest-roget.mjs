// Offline ingest: Roget's Thesaurus (1911) → vendored JSON.
//
// Source: Project Gutenberg #10681 (plain text, public domain), vendored at
// data/omnia/_sources/roget-10681.txt. Roget is organized as ~1,000 numbered
// concept categories (e.g. "17. Similarity — N. similarity, …"), each listing
// synonym groups by part of speech (N./Adj./Adv./V./Phr.). We treat each
// category as one entry: title = the concept name, body = its grouped lists.
//
//   bun scripts/omnia/ingest-roget.mjs

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const SRC = "data/omnia/_sources/roget-10681.txt";
const OUT = "data/omnia/thesaurus";
mkdirSync(OUT, { recursive: true });

let text = readFileSync(SRC, "utf8").replace(/\r\n/g, "\n");
// Strip the Project Gutenberg header/footer.
text = text.replace(/^[\s\S]*?\*\*\* START OF[^\n]*\n/, "");
text = text.replace(/\*\*\* END OF[\s\S]*$/, "");

const lines = text.split("\n");
const EMDASH = "—";

// A category header starts with "<num>[a-z]. " and contains an em dash that
// separates the concept name from the "N." synonym list. Section/class
// headers ("3. PARTIAL RELATION", "CLASS I.") lack the em dash → skipped.
/** @param {string} line */ function parseHeader(line) {
  const m = line.match(/^(\d+[a-z]?)\.\s+(.+)$/);
  if (!m || !m[2].includes(EMDASH)) return null;
  let name = m[2].slice(0, m[2].indexOf(EMDASH)).trim();
  name = name.replace(/^\[[^\]]*\]\s*/, "").trim(); // drop a leading [gloss]
  if (!name) return null;
  return { num: m[1], name, rest: m[2].slice(m[2].indexOf(EMDASH) + 1).trim() };
}

/** @param {string} t */ function esc(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** @param {string[]} buf */
function bodyHtml(buf) {
  // Group into paragraphs on blank lines; keep the POS markers as-is.
  return buf
    .join("\n")
    .split(/\n{2,}/)
    .map(/** @param {string} p */ (p) => p.replace(/\n/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p)}</p>`)
    .join("\n");
}

const cats = [];
/** @type {{num:string,name:string,buf:string[]} | null} */
let cur = null;
for (const line of lines) {
  const h = parseHeader(line);
  if (h) {
    if (cur) cats.push(cur);
    cur = { num: h.num, name: h.name, buf: [h.rest] };
  } else if (cur) {
    cur.buf.push(line);
  }
}
if (cur) cats.push(cur);

/** @param {string} t */ function slug(t) {
  return t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
/** @param {string} t */
function bucketOf(t) {
  const c = t.at(0)?.toLowerCase() ?? "_";
  return c >= "a" && c <= "z" ? c : "_misc";
}

/** @type {Map<string,{id:string,title:string,html:string}[]>} */
const buckets = new Map();
const index = [];
const seen = new Set();
for (const c of cats) {
  const html = bodyHtml(c.buf);
  if (!html) continue;
  let id = slug(c.name);
  if (!id) continue;
  if (seen.has(id)) id = `${id}-${c.num}`;
  seen.add(id);
  const bucket = bucketOf(c.name);
  const articles = buckets.get(bucket) ?? [];
  articles.push({ id, title: c.name, html });
  buckets.set(bucket, articles);
  index.push({ id, title: c.name, bucket });
}

for (const [bucket, arr] of buckets) {
  arr.sort((a, b) => a.title.localeCompare(b.title));
  writeFileSync(`${OUT}/${bucket}.json`, JSON.stringify(arr));
}
index.sort((a, b) => a.title.localeCompare(b.title));
writeFileSync(`${OUT}/index.json`, JSON.stringify(index));
console.log(
  `Roget: ${String(index.length)} categories across ${String(buckets.size)} buckets → ${OUT}`,
);
