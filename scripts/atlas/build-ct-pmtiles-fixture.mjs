// scripts/atlas/build-ct-pmtiles-fixture.mjs
// Rebuilds the committed Connecticut e2e fixture (test-fixtures/atlas-1992-ct.iso)
// in the STREAMING PMTiles format, so the tiled-source.js path is exercised end
// to end by the visual/e2e harness.
//
// The national vintage discs are built by build-tiger-edition.mjs from raw
// Census TIGER (needs GDAL ≤3.10 + Census FTP). For the local fixture we don't
// re-download CT — the durable source is the committed road/place geometry in
//   test-fixtures/atlas-1992-ct-{roads,places}.ndjson.gz
// (the exact tippecanoe input: one GeoJSON Feature per line, each carrying its
// per-class tippecanoe.minzoom). This builder tiles that NDJSON into a
// roads.pmtiles archive and packs the disc ISO using the SAME tippecanoe +
// ISO-packing helpers the national build uses (one source of truth for the tile
// flags + disc layout). It is non-destructive — it reads the .ndjson.gz sources
// and writes the .iso, never the reverse. Needs `tippecanoe` and `xorriso` on PATH.
//
//   bun scripts/atlas/build-ct-pmtiles-fixture.mjs
//     → test-fixtures/atlas-1992-ct.iso  (+ prints size & sha256)
//
// To refresh the NDJSON sources from new CT data, regenerate them in the same
// shape (Feature-per-line with tippecanoe.minzoom) and gzip them back in place.

import { tippecanoeToPmtiles, packPmtilesIso, lineGeometry } from "./build-tiger-edition.mjs";
import { z } from "zod";
import { sha256Hex } from "../../sdk/system/packages/internal/verify.ts";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** @param {string} p */
const fix = (p) => fileURLToPath(new URL(`../../test-fixtures/${p}`, import.meta.url));
const ROADS_SRC = fix("atlas-1992-ct-roads.ndjson.gz");
const PLACES_SRC = fix("atlas-1992-ct-places.ndjson.gz");
const OUT = fix("atlas-1992-ct.iso");

// Bbox covering every coordinate in the roads NDJSON (informational meta only —
// the renderer reads the archive's zoom range from the PMTiles header and frames
// the initial view from the base map).
/** @param {string} text */
function bboxOfNdjson(text) {
  /** @type {[number,number,number,number]} */
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const g = z.object({ geometry: lineGeometry }).parse(JSON.parse(line)).geometry;
    const lines = g.type === "MultiLineString" ? g.coordinates : [g.coordinates];
    for (const ln of lines)
      for (const [lon, lat] of ln) {
        if (lon < box[0]) box[0] = lon;
        if (lat < box[1]) box[1] = lat;
        if (lon > box[2]) box[2] = lon;
        if (lat > box[3]) box[3] = lat;
      }
  }
  return box;
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "ct-pmtiles-"));
  try {
    const roadsText = gunzipSync(readFileSync(ROADS_SRC)).toString("utf8");
    const placesText = gunzipSync(readFileSync(PLACES_SRC)).toString("utf8");
    const roadsPath = join(work, "roads.ndjson");
    const placesPath = join(work, "places.ndjson");
    writeFileSync(roadsPath, roadsText);
    writeFileSync(placesPath, placesText);

    // Cap the fixture at z12: the committed CT source is 3dp-rounded (~110m), so
    // there's no real detail past ~z12, and a lower max keeps the repo fixture
    // lean while still exercising streaming + the class LOD. The national build
    // uses full z14 on raw-resolution TIGER.
    const pmtilesOut = join(work, "roads.pmtiles");
    await tippecanoeToPmtiles({
      roadsNdjson: roadsPath,
      placesNdjson: placesPath,
      out: pmtilesOut,
      maxZoom: 12,
    });
    const pmtilesBytes = readFileSync(pmtilesOut);

    const image = packPmtilesIso({
      pmtilesBytes,
      bbox: bboxOfNdjson(roadsText),
      builtFrom: "TIGER/Line 1992 CT (test fixture, re-tiled from committed NDJSON source)",
      volumeLabel: "Atlas Data 1992",
    });
    writeFileSync(OUT, image);
    const sha256 = await sha256Hex(image);
    console.log(
      `wrote ${OUT} ${String(image.length)} bytes (pmtiles ${String(pmtilesBytes.length)}B)`,
    );
    console.log(`sha256 ${sha256}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
