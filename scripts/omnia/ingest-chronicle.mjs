// Offline ingest: William Hone's "The Every-Day Book" (1826) → vendored JSON.
// One Omnia "Chronicle" section, one entry per calendar day (Jan 1 … Dec 31) —
// an "on this day" miscellany of anecdote, custom, and history.
//
// Source: Project Gutenberg #53275 (plain text, public domain), vendored at
// data/omnia/_sources/hone-everyday-53275.txt. Volume 1 alone runs the full
// year. Each day is headed by a PG emphasis marker, ~January 1.~ ; we split on
// exactly those date headers (NOT the ~…~ sub-headings inside a day's body),
// and the text up to the next date header is that day's entry.
//
//   bun scripts/omnia/ingest-chronicle.mjs

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const SRC = "data/omnia/_sources/hone-everyday-53275.txt";
const OUT = "data/omnia/chronicle";
mkdirSync(OUT, { recursive: true });

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTH_NUM = new Map(MONTHS.map((m, i) => [m, i + 1]));

let text = readFileSync(SRC, "utf8").replace(/\r\n/g, "\n");
text = text.replace(/^[\s\S]*?\*\*\* START OF[^\n]*\n/, "");
text = text.replace(/\*\*\* END OF[\s\S]*$/, "");

// Split on date headers: a line that is exactly ~Month D.~ (PG emphasis around
// the day heading). The capture keeps month + day so we can label each chunk.
const HEADER =
  /^~(January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2})\.~\s*$/gm;

const marks = [];
let m;
while ((m = HEADER.exec(text)) !== null) {
  marks.push({ month: m[1], day: Number(m[2]), start: m.index, bodyStart: HEADER.lastIndex });
}

/** @param {string} t */ function esc(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
// Some days open with a saint's-day "calendar table": lines grouped by a
// typographic brace in the source, e.g.
//        { A close holiday at all public
//   _X._ { offices except the Excise, Customs,
//        { and Stamps.
// Flattening leaves stray "{" inline. Reflow each brace-run into one line:
// lift any left-column italic label, then join the right-column note text.
/** @param {string} text */
function reflowBraceTables(text) {
  const lines = text.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; ) {
    if (!lines[i].includes("{")) {
      out.push(lines[i]);
      i++;
      continue;
    }
    const lefts = [];
    const rights = [];
    let j = i;
    for (; j < lines.length && lines[j].includes("{"); j++) {
      const k = lines[j].indexOf("{");
      const left = lines[j].slice(0, k).trim();
      const right = lines[j].slice(k + 1).trim();
      if (left) lefts.push(left);
      if (right) rights.push(right);
    }
    out.push(`${lefts.join(" ")} ${rights.join(" ")}`.trim());
    i = j;
  }
  return out.join("\n");
}

// Turn a day's raw text into simple HTML: drop illustrations, lift ~…~
// sub-headings to <strong>, _italics_ to <em>, paragraphs on blank lines, and
// drop the "* * *" thematic-break rows.
/** @param {string} raw */ function toHtml(raw) {
  let t = reflowBraceTables(raw.replace(/\[Illustration:[\s\S]*?\]/g, ""));
  const paras = t.split(/\n{2,}/);
  const out = [];
  for (let p of paras) {
    p = p.replace(/\n/g, " ").replace(/\s+/g, " ").trim();
    if (!p) continue;
    if (/^[*\s]+$/.test(p)) continue; // * * * * * divider
    // A whole-line ~heading~ → <strong>; otherwise strip stray markers.
    const head = p.match(/^~([^~]+)~$/);
    if (head) {
      out.push(`<p class="omnia-chronicle-head"><strong>${esc(head[1].trim())}</strong></p>`);
      continue;
    }
    let html = esc(p)
      // PG superscript notation in quoted manuscript text: 10^{d} → 10<sup>d</sup>;
      // then strip any residual caret/brace remnants (never literal in prose).
      .replace(/\^\{([^}]+)\}/g, "<sup>$1</sup>")
      .replace(/\^(\w)/g, "<sup>$1</sup>")
      .replace(/[\^{}]/g, "")
      .replace(/~([^~]+)~/g, "<strong>$1</strong>")
      .replace(/_([^_]+)_/g, "<em>$1</em>");
    out.push(`<p>${html}</p>`);
  }
  return out.join("\n");
}

/** @param {string} t */ function slug(t) {
  return t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

// Build one entry per (month, day). If a date header recurs, concatenate the
// bodies (defensive — the source is one-per-day in practice).
/** @type {Map<string,{month:string,day:number,raw:string}>} */
const byKey = new Map();
for (let i = 0; i < marks.length; i++) {
  const cur = marks[i];
  const end = i + 1 < marks.length ? marks[i + 1].start : text.length;
  const body = text.slice(cur.bodyStart, end);
  const key = `${String(cur.month)}-${String(cur.day)}`;
  const prior = byKey.get(key);
  if (!prior) byKey.set(key, { month: cur.month, day: cur.day, raw: body });
  else prior.raw += "\n\n" + body;
}

/** @param {string} month */
function monthNumber(month) {
  const value = MONTH_NUM.get(month);
  if (value === undefined) throw new Error(`Unknown calendar month: ${month}`);
  return value;
}

const entries = [...byKey.values()].sort(
  (a, b) => monthNumber(a.month) - monthNumber(b.month) || a.day - b.day,
);

/** @type {Map<string,{id:string,title:string,html:string}[]>} */
const buckets = new Map();
const index = [];
for (const e of entries) {
  const title = `${e.month} ${String(e.day)}`;
  const id = slug(title);
  const bucket = e.month.toLowerCase();
  const html = toHtml(e.raw) || "<p>(no entry)</p>";
  const articles = buckets.get(bucket) ?? [];
  articles.push({ id, title, html });
  buckets.set(bucket, articles);
  index.push({ id, title, bucket });
}

// Shards are keyed by month; write them and the chronological index.
for (const [bucket, arr] of buckets) {
  // keep day order within a month
  arr.sort((a, b) => Number(a.title.split(" ")[1]) - Number(b.title.split(" ")[1]));
  writeFileSync(`${OUT}/${bucket}.json`, JSON.stringify(arr));
}
writeFileSync(`${OUT}/index.json`, JSON.stringify(index));
console.log(
  `Chronicle: ${String(index.length)} days across ${String(buckets.size)} months → ${OUT}`,
);
