// Offline fetch: the CIA World Factbook structured mirror for "World Nations".
//
// Source: github.com/factbook/factbook.json (CC0; a structured mirror of the
// public-domain US-Gov World Factbook). Previously this tree lived in the repo
// as ~260 committed JSON files; it's now fetched at build time into
// data/omnia/_sources/factbook/ (gitignored) and consumed by
// ingest-factbook.mjs — derived content kept out of the repo, like the EB1911
// plates and the Wayback maps.
//
// This is a BUILD-TIME script (the app never reaches the network); it runs in
// the "Rebuild Omnia disc" workflow before ingest-factbook.mjs.
//
//   bun scripts/omnia/fetch-factbook.mjs

import { mkdirSync, writeFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

const OUT = "data/omnia/_sources/factbook";
const TARBALL = "https://codeload.github.com/factbook/factbook.json/tar.gz/refs/heads/master";

// Already populated (e.g. cached locally)? Leave it — a re-run is idempotent.
if (existsSync(OUT) && readdirSync(OUT).some((r) => /^[a-z-]+$/.test(r))) {
  console.log(`factbook: ${OUT} already present — skipping fetch`);
  process.exit(0);
}

mkdirSync(OUT, { recursive: true });
const tmp = `${OUT}/.factbook.tar.gz`;

console.log("factbook: downloading tarball…");
const res = await fetch(TARBALL);
if (!res.ok) throw new Error(`factbook tarball HTTP ${String(res.status)}`);
writeFileSync(tmp, new Uint8Array(await res.arrayBuffer()));

// Strip the top-level "factbook.json-master/" wrapper so the region dirs land
// directly under OUT (africa/, europe/, …). The READMEs etc. land too; the
// ingest only reads dirs that contain country JSON, so they're harmless.
console.log("factbook: extracting…");
execFileSync("tar", ["xzf", tmp, "--strip-components=1", "-C", OUT]);
rmSync(tmp);

const regions = readdirSync(OUT).filter((r) => {
  try {
    return readdirSync(`${OUT}/${r}`).some(/** @param {string} f */ (f) => f.endsWith(".json"));
  } catch {
    return false;
  }
});
let files = 0;
for (const r of regions)
  files += readdirSync(`${OUT}/${r}`).filter(
    /** @param {string} f */ (f) => f.endsWith(".json"),
  ).length;
console.log(
  `factbook: ${String(files)} country files across ${String(regions.length)} regions → ${OUT}`,
);
