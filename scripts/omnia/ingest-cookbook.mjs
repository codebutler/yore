// Offline ingest: Fannie Farmer's "The Boston Cooking-School Cook Book" (1896)
// → vendored JSON. One Omnia "Cookbook" section, one entry per recipe.
//
// Source: Project Gutenberg #65061 (plain text, public domain), vendored at
// data/omnia/_sources/farmer-65061.txt. The book's layout is column-centered:
//   - ALL-CAPS centered lines  → chapter / section headers (skipped)
//   - Title-Case centered line, alone (blank above & below) → a recipe TITLE
//   - the consecutive centered block after it → the ingredient list
//   - the flush-left paragraphs that follow → the method
// We pair each recipe title with its ingredients + method. Chapter-intro prose
// is flush-left with no centered title, so it's naturally excluded.
//
//   bun scripts/omnia/ingest-cookbook.mjs

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const SRC = "data/omnia/_sources/farmer-65061.txt";
const OUT = "data/omnia/cookbook";
mkdirSync(OUT, { recursive: true });

let text = readFileSync(SRC, "utf8").replace(/\r\n/g, "\n");
text = text.replace(/^[\s\S]*?\*\*\* START OF[^\n]*\n/, "");
text = text.replace(/\*\*\* END OF[\s\S]*$/, "");
// Drop [Illustration: …] blocks (can span lines) — no images in this section.
text = text.replace(/\[Illustration:[\s\S]*?\]/g, "");

const INDENT = 6; // leading spaces that mark a "centered" (title/ingredient) line
const lines = text.split("\n");

/** @param {string} t */ function esc(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
// _italics_ → <em> (Webster/Gutenberg convention), collapse whitespace.
/** @param {string} s */ function inline(s) {
  return esc(s.replace(/\s+/g, " ").trim()).replace(/_([^_]+)_/g, "<em>$1</em>");
}
const leading = /** @param {string} l */ (l) => l.match(/^ */)?.[0].length ?? 0;
const isBlank = /** @param {string} l */ (l) => l.trim() === "";
/** @param {string} l */
const isCentered = (l) => !isBlank(l) && leading(l) >= INDENT;
const isAllCaps = /** @param {string} s */ (s) => /[A-Z]/.test(s) && s === s.toUpperCase();
// A plausible recipe title: Title-Case (has a lowercase letter), not a chapter
// header, short, doesn't start with a quantity digit/fraction.
/** @param {string} s */ function isTitle(s) {
  const t = s.trim();
  if (t.length < 2 || t.length > 60) return false;
  if (isAllCaps(t)) return false;
  if (!/[a-z]/.test(t)) return false;
  if (/^[\d¼½¾⅓⅔⅛]/.test(t)) return false;
  return /^[A-Z]/.test(t);
}

// Group into blocks separated by blank lines, tagged centered vs flush.
/** @type {string[][]} */
const blocks = [];
/** @type {string[] | null} */
let cur = null;
for (const l of lines) {
  if (isBlank(l)) {
    if (cur) blocks.push(cur);
    cur = null;
    continue;
  }
  if (!cur) cur = [];
  cur.push(l);
}
if (cur) blocks.push(cur);

/** @param {string} t */ function slug(t) {
  return t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}
/** @param {string} t */
function bucketOf(t) {
  const c = t.at(0)?.toLowerCase() ?? "_";
  return c >= "a" && c <= "z" ? c : "_misc";
}

const recipes = [];
for (let i = 0; i < blocks.length; i++) {
  const b = blocks[i];
  // A recipe title is a lone centered Title-Case line.
  if (b.length !== 1 || !isCentered(b[0]) || !isTitle(b[0])) continue;
  const title = b[0].trim();

  // Ingredients: the immediately-following block if it's all centered lines.
  let j = i + 1;
  /** @type {string[]} */
  let ingredients = [];
  if (
    j < blocks.length &&
    blocks[j].every(isCentered) &&
    !blocks[j].some((l) => isTitle(l) && blocks[j].length === 1)
  ) {
    ingredients = blocks[j].map(/** @param {string} l */ (l) => l.trim()).filter(Boolean);
    j++;
  }
  // Method: following flush-left blocks, until the next centered title block
  // or an ALL-CAPS section header.
  const method = [];
  for (; j < blocks.length; j++) {
    const nb = blocks[j];
    if (nb.length === 1 && isCentered(nb[0]) && isTitle(nb[0])) break; // next recipe
    if (nb.some(/** @param {string} l */ (l) => isCentered(l) && isAllCaps(l.trim()))) break; // section header
    if (nb.every(isCentered)) break; // a stray ingredient-shaped block → stop
    method.push(nb.join(" "));
  }
  // Require some body so we don't capture stray centered captions as recipes.
  if (!ingredients.length && !method.length) continue;
  recipes.push({ title, ingredients, method });
  i = j - 1;
}

/** @type {Map<string,{id:string,title:string,html:string}[]>} */
const buckets = new Map();
const index = [];
const seen = new Set();
let n = 0;
for (const r of recipes) {
  let id = slug(r.title) || `r-${String(n)}`;
  if (seen.has(id)) id = `${id}-${String(n)}`;
  seen.add(id);
  n++;
  const ing = r.ingredients.length
    ? `<ul class="omnia-ingredients">${r.ingredients.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>`
    : "";
  const method = r.method.map((p) => `<p>${inline(p)}</p>`).join("\n");
  const html = ing + (ing && method ? "\n" : "") + method;
  const bucket = bucketOf(r.title);
  const articles = buckets.get(bucket) ?? [];
  articles.push({ id, title: r.title, html });
  buckets.set(bucket, articles);
  index.push({ id, title: r.title, bucket });
}

for (const [bucket, arr] of buckets) {
  arr.sort((a, b) => a.title.localeCompare(b.title));
  writeFileSync(`${OUT}/${bucket}.json`, JSON.stringify(arr));
}
index.sort((a, b) => a.title.localeCompare(b.title));
writeFileSync(`${OUT}/index.json`, JSON.stringify(index));
console.log(
  `Cookbook: ${String(index.length)} recipes across ${String(buckets.size)} buckets → ${OUT}`,
);
