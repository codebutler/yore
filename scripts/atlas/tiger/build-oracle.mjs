// scripts/atlas/tiger/build-oracle.mjs
// The Census oracle over a UChicago-first disc build, before it is published:
// a sample of the archives the build read from UChicago (its
// `<iso>.sources.json`, written by build-tiger-edition.mjs --source uchicago;
// Middlesex CT first, the rest spread evenly across the sorted paths, so
// across states) is fetched from the Census archive one at a time and
// compared by sha256 — the same oracle mirror.mjs runs over a source mirror
// (archive.mjs `runCensusOracle`), which compares a shapefile zip whose whole
// sha256 differs by its data members.
//
//   bun scripts/atlas/tiger/build-oracle.mjs data/atlas/_dist/atlas-2002.iso.sources.json
//
// Exits 0 when Census agreed with every sample it served and checked at
// least one; 1 on a disagreement or when nothing was checked (uchicago.ts
// `publishRefusal`); 2 on usage. The vintage workflow runs it before any
// upload when `publish` is set and `source` is uchicago.

import { readFileSync } from "node:fs";
import { curlTo, runCensusOracle } from "./archive.mjs";
import { isSourceYear, parseManifest } from "./sources.ts";
import { publishRefusal } from "./uchicago.ts";

const [path] = process.argv.slice(2);
if (!path) {
  console.error("usage: bun scripts/atlas/tiger/build-oracle.mjs <iso>.sources.json");
  process.exit(2);
}
const text = readFileSync(path, "utf8");
const year = /** @type {{year?: unknown}} */ (JSON.parse(text)).year;
if (typeof year !== "number" || !isSourceYear(year)) {
  console.error(`${path}: not a TIGER build's sources list`);
  process.exit(2);
}
const manifest = parseManifest(text, year);
const fromUchicago = manifest.files.filter((f) => f.source === "uchicago").length;
console.error(
  `[${String(year)}] oracle over the build: ${String(manifest.files.length)} archives, ${String(fromUchicago)} from UChicago`,
);
// A shapefile zip Census re-packaged (2024) is compared by its data members:
// the build kept no zips, so the UChicago copy is fetched again from the URL
// the build read, and must still be the bytes it listed.
const result = await runCensusOracle(
  manifest,
  (line) => {
    console.error(line);
  },
  async (f, scratchFile) => {
    const got = await curlTo(f.url, scratchFile);
    return got.status === 200 ? scratchFile : null;
  },
);
console.error(
  `[${String(year)}] oracle: ${String(result.checked)} matched Census; ${String(result.unchecked.length)} unchecked`,
);
const refusal = publishRefusal(year, result);
if (refusal) {
  console.error(refusal);
  process.exit(1);
}
