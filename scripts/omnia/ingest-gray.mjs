// Offline ingest: Gray's Anatomy of the Human Body (1918, 20th ed.) → JSON.
//
// Source: Internet Archive item "anatomyofhumanbo1918gray" (Henry Gray,
// public domain), OCR full text vendored at
// data/omnia/_sources/gray-anatomy-1918.txt. The book is organized into the
// classic anatomical divisions (Embryology, Osteology, Syndesmology, Myology,
// Angiology, Neurology, Splanchnology, Surface Anatomy) and, within each, a
// run of centered ALL-CAPS section headings ("THE ANIMAL CELL.", "THE
// VERTEBRAL COLUMN.", …). We treat each such heading as one entry; its body is
// the prose that follows up to the next heading. The OCR carries running page
// headers and bare page numbers between blocks — those are filtered out.
//
// Output matches the bucketed-section shape consumed by makeBucketedSection in
// js/apps/omnia/index.js: index.json = [{ id, title, bucket }] plus per-bucket
// <bucket>.json shards = [{ id, title, html }], bucketed by the title's first
// letter (leading "The " stripped so browse distributes across A–Z).
//
// Figure-caption blocks ("Fig. 5. — …") become <figure data-omnia-img> markup
// keyed by figure number (see gray-figures.js) and every referenced plate is
// recorded in anatomy/_images.json — mirroring how the EB1911 ingest emits
// figures + encyclopedia/_images.json for the optional "Omnia Images" disc
// (#291/#323). The scans themselves are fetched at build time by
// scripts/omnia/fetch-gray-images.mjs.
//
//   bun scripts/omnia/ingest-gray.mjs

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseFigureCaption, figureMarkup, commonsFile, onDiscName } from "./gray-figures.js";

const SRC = "data/omnia/_sources/gray-anatomy-1918.txt";
const OUT = "data/omnia/anatomy";
mkdirSync(OUT, { recursive: true });

let text = readFileSync(SRC, "utf8").replace(/\r\n/g, "\n");

// Trim front matter (title page, contents) and back matter (the alphabetical
// index). The body proper opens with the Introduction's first paragraph and
// ends where the index heading "INDEX." begins.
const bodyStart = text.indexOf("THE  term  human  anatomy");
if (bodyStart >= 0) text = text.slice(bodyStart);
const indexAt = text.indexOf("\nINDEX.\n");
if (indexAt >= 0) text = text.slice(0, indexAt);

// The major divisions double as section headings; list them so a bare
// running-header occurrence is recognized as pollution (dropped) while the
// genuine "DIVISION." heading still starts an entry.
const DIVISIONS = new Set([
  "INTRODUCTION",
  "EMBRYOLOGY",
  "OSTEOLOGY",
  "SYNDESMOLOGY",
  "MYOLOGY",
  "ANGIOLOGY",
  "NEUROLOGY",
  "SPLANCHNOLOGY",
  "CONTENTS",
  "BIBLIOGRAPHY",
  "THE ARTERIES",
  "THE VEINS",
  "THE LYMPHATIC SYSTEM",
]);

// Blocks: runs of non-blank lines separated by blank lines. Each block is
// either a heading, a prose paragraph, or page pollution.
const rawBlocks = text.split(/\n{2,}/);

function collapse(s) {
  return s.replace(/\s+/g, " ").trim();
}

// Mend OCR soft hyphens at line breaks ("ren- dered" → "rendered") and tidy
// stray spaced punctuation.
function mend(s) {
  return s
    .replace(/([a-z])-\s+([a-z])/g, "$1$2")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function letters(s) {
  return s.replace(/[^A-Za-z]/g, "");
}
function isAllCaps(s) {
  const L = letters(s);
  if (L.length < 2) return false;
  let up = 0;
  for (const c of L) if (c >= "A" && c <= "Z") up++;
  return up / L.length >= 0.85;
}

// A running page header or bare page number — never content.
function isPollution(s) {
  if (/^[\(\[]?\s*\d+\s*[\)\]]?$/.test(s)) return true; // page number
  if (/^[IVXLC]+$/.test(s)) return true; // roman numeral page marker
  if (isAllCaps(s) && /\d/.test(s)) return true; // "THE OVUM 37", "34 INTRODUCTION"
  // Bare division running header (no period) reprinted at the top of a page.
  if (isAllCaps(s) && DIVISIONS.has(s.replace(/[.\s]+$/, "").toUpperCase())) {
    return !s.trim().endsWith(".");
  }
  return false;
}

// A centered section heading: ALL CAPS, ends with a period, reasonable length.
function isHeading(s) {
  if (!isAllCaps(s)) return false;
  if (!s.trim().endsWith(".")) return false;
  const core = s.replace(/[.\s]+$/, "");
  return core.length >= 3 && core.length <= 90;
}

const SMALL = new Set([
  "of",
  "the",
  "and",
  "in",
  "to",
  "or",
  "a",
  "an",
  "for",
  "with",
  "at",
  "on",
  "by",
  "from",
]);

// ALL-CAPS heading → readable Title Case, preserving any parenthetical Latin.
function titleCase(s) {
  const core = s
    .replace(/[.\s]+$/, "")
    .replace(/^[^A-Za-z(]+/, "")
    .trim();
  const words = core.toLowerCase().split(/\s+/);
  return words
    .map((w, i) => {
      if (i > 0 && SMALL.has(w)) return w;
      return w.replace(/[a-z]/, (c) => c.toUpperCase());
    })
    .join(" ")
    .replace(/\(\s*/g, "(")
    .replace(/\s*\)/g, ")")
    .replace(/\s+;/g, ";");
}

function esc(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function slug(t) {
  return (
    t
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64) || "x"
  );
}
// Bucket/sort key: drop a leading article so entries spread across A–Z.
function sortTitle(t) {
  return t.replace(/^the\s+/i, "").trim() || t;
}
function bucketOf(t) {
  const c = (sortTitle(t)[0] || "_").toLowerCase();
  return c >= "a" && c <= "z" ? c : "_misc";
}

// Walk blocks, accumulating prose under the most recent heading. A heading
// reprinted across a page break (same text as the open entry) is ignored.
// A para is either a prose string or a figure object { fig: <html> }; figures
// are emitted in flow where their caption block appeared.
const entries = [];
const images = new Map(); // figure number → { name, file }
let cur = null;
for (const raw of rawBlocks) {
  const s = collapse(raw);
  if (!s) continue;
  if (isPollution(s)) continue;
  if (isHeading(s)) {
    const key = s.replace(/[.\s]+$/, "").toUpperCase();
    if (cur && cur.key === key) continue; // page-break reprint
    const title = sortTitle(titleCase(s));
    if (letters(title).length < 3) {
      cur = null; // degenerate heading (figure label / OCR artifact)
      continue;
    }
    cur = { key, title, paras: [] };
    entries.push(cur);
    continue;
  }
  // A figure-caption block → <figure> markup + a recorded plate ref. (Pull it
  // out before treating the block as prose so captions don't pollute the body.)
  const fig = parseFigureCaption(s);
  if (fig) {
    if (cur) {
      images.set(fig.num, { name: onDiscName(fig.num), file: commonsFile(fig.num) });
      cur.paras.push({ fig: figureMarkup(fig.num, fig.caption) });
    }
    continue;
  }
  if (cur) cur.paras.push(mend(s));
}

// Drop headings that gathered too little prose (stray captions / artifacts);
// figures don't count toward the body-length threshold.
const proseLen = (e) => e.paras.reduce((n, p) => n + (typeof p === "string" ? p.length + 1 : 0), 0);
const kept = entries.filter((e) => proseLen(e) >= 200);

const buckets = new Map();
const index = [];
const seen = new Set();
let n = 0;
for (const e of kept) {
  let id = slug(e.title);
  if (seen.has(id)) id = `${id}-${n}`;
  seen.add(id);
  n++;
  const html = e.paras.map((p) => (typeof p === "string" ? `<p>${esc(p)}</p>` : p.fig)).join("\n");
  const bucket = bucketOf(e.title);
  if (!buckets.has(bucket)) buckets.set(bucket, []);
  buckets.get(bucket).push({ id, title: e.title, html });
  index.push({ id, title: e.title, bucket });
}

for (const [bucket, arr] of buckets) {
  arr.sort((a, b) => a.title.localeCompare(b.title));
  writeFileSync(`${OUT}/${bucket}.json`, JSON.stringify(arr));
}
index.sort((a, b) => a.title.localeCompare(b.title));
writeFileSync(`${OUT}/index.json`, JSON.stringify(index));

// Manifest of every referenced plate, for the Commons fetcher + the optional
// "Omnia Images" disc (#323). Sorted by figure number for determinism.
const imageList = [...images.entries()].sort((a, b) => a[0] - b[0]).map(([, ref]) => ref);
writeFileSync(`${OUT}/_images.json`, JSON.stringify(imageList));

console.log(
  `Gray's Anatomy: ${index.length} sections across ${buckets.size} buckets, ` +
    `${imageList.length} figure plates → ${OUT}`,
);
