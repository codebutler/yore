// scripts/atlas/fetch-sources.mjs
// Fetches the public-domain Natural Earth 1:10m GeoJSON the detailed Atlas Data
// disc is built from (issue #288 mechanism). Natural Earth is public domain;
// the GeoJSON is mirrored in the nvkelso/natural-earth-vector repo, so this is
// a plain build-time download (like Omnia's scripts/omnia/fetch-*.mjs) — never
// a runtime fetch. Writes the four layers into <dir> (default /tmp/atlas-src)
// under the filenames build-atlas-data-iso.mjs --source expects.
//
//   bun scripts/atlas/fetch-sources.mjs [dir]
//   bun scripts/build-atlas-data-iso.mjs --source <dir>
//
// TIGER/Line counties + primary/secondary roads (the next detail tier) convert
// to GeoJSON with `ogr2ogr` and drop into the same dir as tiger_*.json — the
// build script picks them up automatically when present.

// @ts-nocheck — build-time Node script (not part of the browser SDK surface).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson";
const LAYERS = [
  "ne_10m_admin_1_states_provinces",
  "ne_10m_lakes",
  "ne_10m_roads",
  "ne_10m_populated_places",
];

const dir = process.argv[2] || "/tmp/atlas-src";
mkdirSync(dir, { recursive: true });

for (const layer of LAYERS) {
  const url = `${BASE}/${layer}.geojson`;
  process.stdout.write(`fetching ${layer}… `);
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`${layer}: HTTP ${resp.status}`);
  const buf = new Uint8Array(await resp.arrayBuffer());
  writeFileSync(join(dir, `${layer}.json`), buf);
  console.log(`${(buf.length / 1048576).toFixed(1)} MB`);
}
console.log("wrote sources to", dir);
