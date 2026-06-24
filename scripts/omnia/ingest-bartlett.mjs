// Offline ingest: Bartlett's Familiar Quotations → vendored JSON.
//
// Source: Project Gutenberg #27889 (plain text, public domain), vendored at
// data/omnia/_sources/bartlett-27889.txt. In the body each quotation is an
// indented text block followed by an italicized source citation line
// (_Measure for Measure. Act ii. Sc. 2._). We pair each quote with its
// source; the alphabetical author index and the [n-m] footnotes don't match
// the pattern, so they're naturally excluded.
//
//   bun scripts/omnia/ingest-bartlett.mjs

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const SRC = "data/omnia/_sources/bartlett-27889.txt";
const OUT = "data/omnia/quotations";
mkdirSync(OUT, { recursive: true });

let text = readFileSync(SRC, "utf8").replace(/\r\n/g, "\n");
text = text.replace(/^[\s\S]*?\*\*\* START OF[^\n]*\n/, "");
text = text.replace(/\*\*\* END OF[\s\S]*$/, "");

// Blocks separated by blank lines.
const blocks = text
  .split(/\n{2,}/)
  .map((b) => b.replace(/\n/g, " ").replace(/\s+/g, " ").trim())
  .filter(Boolean);

const isFootnote = (b) => /^\[\d+-\d+\]/.test(b);
// A source citation is a single wholly-italic run: _…_ with no interior
// underscore pairs, reasonably short.
const isSource = (b) => /^_[^_]+_$/.test(b) && b.length < 240;

function esc(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function unital(s) {
  return s.replace(/^_/, "").replace(/_$/, "").trim();
}
function clean(s) {
  // Drop inline footnote markers like [46-2]; collapse spaces.
  return s
    .replace(/\[\d+-\d+\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const quotes = [];
let pending = null;
for (const b of blocks) {
  if (isFootnote(b)) {
    pending = null;
    continue;
  }
  if (isSource(b)) {
    if (pending) {
      const quote = clean(pending);
      if (quote.length >= 8) quotes.push({ quote, source: clean(unital(b)) });
    }
    pending = null;
  } else {
    // Italic-wrapped non-source (multi-sentence) or plain text: candidate quote.
    pending = b;
  }
}

function slug(t) {
  return t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}
function bucketOf(t) {
  const c = t[0]?.toLowerCase() ?? "_";
  return c >= "a" && c <= "z" ? c : "_misc";
}
function titleOf(q) {
  return q.length > 72 ? q.slice(0, 72).replace(/\s+\S*$/, "") + "…" : q;
}

const buckets = new Map();
const index = [];
const seen = new Set();
let n = 0;
for (const { quote, source } of quotes) {
  const title = titleOf(quote);
  let id = slug(quote) || `q-${n}`;
  if (seen.has(id)) id = `${id}-${n}`;
  seen.add(id);
  n++;
  const html =
    `<p class="omnia-quote">${esc(quote)}</p>` +
    (source ? `<p class="omnia-source">— ${esc(source)}</p>` : "");
  const bucket = bucketOf(title);
  if (!buckets.has(bucket)) buckets.set(bucket, []);
  buckets.get(bucket).push({ id, title, html });
  index.push({ id, title, bucket });
}

for (const [bucket, arr] of buckets) {
  arr.sort((a, b) => a.title.localeCompare(b.title));
  writeFileSync(`${OUT}/${bucket}.json`, JSON.stringify(arr));
}
index.sort((a, b) => a.title.localeCompare(b.title));
writeFileSync(`${OUT}/index.json`, JSON.stringify(index));
console.log(`Bartlett: ${index.length} quotations across ${buckets.size} buckets → ${OUT}`);
