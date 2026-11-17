// Offline ingest: CIA World Factbook → vendored JSON ("World Nations").
//
// Source: github.com/factbook/factbook.json (CC0; a structured mirror of the
// public-domain US-Gov World Factbook). Fetched at build time by
// fetch-factbook.mjs into data/omnia/_sources/factbook/ (gitignored — not
// committed). Each country becomes one profile article:
// title = conventional short name, body = the Factbook sections (Geography,
// Government, Economy, …) flattened to readable prose. Same sharded shape as
// the other Omnia sections, so it rides the generic bucketed section + A–Z
// browse + virtualized list for free.
//
//   bun scripts/omnia/ingest-factbook.mjs
//
// The CIA retired the live World Factbook site in Feb 2026 — this snapshot is
// itself a small time capsule.

import { parseFactbookProfile, countryName, flattenField } from "./factbook-profile.js";
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";

const SRC = "data/omnia/_sources/factbook";
const OUT = "data/omnia/nations";
// Per-country media packed onto the MAIN Omnia disc: flag SVGs
// (fetch-nation-flags.mjs) and locator-map GIFs (fetch-nation-maps.mjs), both
// fetched at build time, gitignored, and keyed by FIPS code (the factbook.json
// filename). We emit an <img> only when the asset exists, so a disc built
// without one of them (e.g. offline) simply omits it.
const FLAGS_DIR = "data/omnia/nations-flags";
const MAPS_DIR = "data/omnia/nations-maps";
mkdirSync(OUT, { recursive: true });

if (!existsSync(SRC)) {
  console.error(`no ${SRC} — run scripts/omnia/fetch-factbook.mjs first`);
  process.exit(1);
}

const REGIONS = readdirSync(SRC).filter((r) => {
  try {
    return readdirSync(`${SRC}/${r}`).some(/** @param {string} f */ (f) => f.endsWith(".json"));
  } catch {
    return false;
  }
});

/** @param {string} t */
function esc(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** @param {Record<string,unknown>} d */
function profileHtml(d) {
  let html = "";
  for (const [section, body] of Object.entries(d)) {
    if (!body || typeof body !== "object") continue;
    let inner = "";
    for (const [field, val] of Object.entries(body)) {
      const text = flattenField(val).trim();
      if (text)
        inner += `<p class="omnia-fb-field"><strong>${esc(field)}.</strong> ${esc(text)}</p>`;
    }
    if (inner) html += `<h2>${esc(section)}</h2>${inner}`;
  }
  return html;
}

// Media header: flag + locator map, resolved off the mounted disc by the reader
// (data-omnia-nation = path under /nations-media/). Only assets present at build
// time are referenced.
/** @param {string} fips @param {string} name */
function mediaHtml(fips, name) {
  const parts = [];
  if (existsSync(`${FLAGS_DIR}/${fips}.svg`)) {
    parts.push(
      `<img class="omnia-flag" data-omnia-nation="flags/${fips}.svg" alt="Flag of ${esc(name)}">`,
    );
  }
  if (existsSync(`${MAPS_DIR}/${fips}.gif`)) {
    parts.push(
      `<img class="omnia-locator" data-omnia-nation="maps/${fips}.gif" alt="Locator map of ${esc(name)}">`,
    );
  }
  return parts.length ? `<div class="omnia-nation-media">${parts.join("")}</div>` : "";
}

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
let n = 0;
for (const region of REGIONS) {
  for (const file of readdirSync(`${SRC}/${region}`).filter(
    /** @param {string} f */ (f) => f.endsWith(".json"),
  )) {
    let d;
    try {
      d = parseFactbookProfile(readFileSync(`${SRC}/${region}/${file}`, "utf8"));
    } catch {
      continue;
    }
    const title = countryName(d);
    if (!title) continue; // oceans / World / unnamed entities — skip
    const fips = file.replace(/\.json$/, "");
    const html = mediaHtml(fips, title) + profileHtml(d);
    if (!html) continue;
    let id = slug(title);
    if (!id || seen.has(id)) {
      if (seen.has(id)) id = `${id}-${String(n)}`;
      else continue;
    }
    seen.add(id);
    n++;
    const bucket = bucketOf(title);
    const articles = buckets.get(bucket) ?? [];
    articles.push({ id, title, html });
    buckets.set(bucket, articles);
    index.push({ id, title, bucket });
  }
}

for (const [bucket, arr] of buckets) {
  arr.sort((a, b) => a.title.localeCompare(b.title));
  writeFileSync(`${OUT}/${bucket}.json`, JSON.stringify(arr));
}
index.sort((a, b) => a.title.localeCompare(b.title));
writeFileSync(`${OUT}/index.json`, JSON.stringify(index));
console.log(
  `World Nations: ${String(index.length)} countries across ${String(buckets.size)} buckets → ${OUT}`,
);
