// scripts/atlas/build-terrain-disc.mjs
// Builds the "Atlas Detailed Terrain" disc (pkgId atlas-terrain) — the optional
// streaming overlay that sharpens the Atlas coastline/lakes/rivers. WORLDWIDE
// Natural Earth 1:10m land + lakes + rivers, tiled into a PMTiles vector archive
// (tippecanoe) and packed into a read-only .iso — the same streaming mechanism
// as the vintage TIGER road discs (issue #288 + scripts/atlas/build-tiger-
// edition.mjs), but carrying polygon land/water + river lines instead of roads.
//
// The app (data-source.js openTerrainSource → tiled-source.js) range-reads only
// the visible tiles per viewport, so RAM/draw cost stay bounded by the screen.
// The renderer draws these detailed layers in place of the simple bundled
// world.json backdrop wherever tiles have loaded.
//
//   National-scope fixture for tests + local e2e (CONUS clip, committed):
//     bun scripts/atlas/build-terrain-disc.mjs --sample
//       → test-fixtures/atlas-terrain-sample.iso   (+ prints size & sha256)
//
//   Production worldwide disc (needs `tippecanoe` + `xorriso` on PATH):
//     bun scripts/atlas/build-terrain-disc.mjs [--out <path>] [--src <dir>]
//       → data/atlas/_dist/atlas-terrain.iso
//
//   Upload to R2 + flip the channel pointer — see the atlas-terrain-disc
//   workflow / .claude/rules/disc-packages.md.
//
// Natural Earth is public domain (naturalearthdata.com) — free to vendor.

import { execFile } from "node:child_process";
import { z } from "zod";
/** @typedef {readonly [number,number,number,number]} Bbox */
const collection = z.object({
  features: z
    .array(
      z.object({
        geometry: z.looseObject({ type: z.string(), coordinates: z.unknown() }).nullish(),
        properties: z.record(z.string(), z.unknown()).nullish(),
      }),
    )
    .optional(),
});
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildIso } from "../lib/iso-builder.ts";
import { sha256Hex } from "../../sdk/system/packages/internal/verify.ts";

const execFileP = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
export const VOLUME_LABEL = "Atlas Terrain";

const BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson";
// layer → { files[], type, rank? }. rivers keep a per-feature LOD rank so major
// rivers show nationwide and minor ones only when zoomed in.
/** @type {Record<string,{files:readonly string[],rank?:(properties:Record<string,unknown>)=>number}>} */
const SOURCES = {
  land: { files: ["ne_10m_land"] },
  water: { files: ["ne_10m_lakes"] },
  rivers: {
    files: ["ne_10m_rivers_lake_centerlines", "ne_10m_rivers_north_america"],
    rank: (p) => Number(p.scalerank ?? p.strokeweig ?? p.rank ?? 8),
  },
};

// CONUS clip for the --sample fixture (keeps the committed test .iso small).
/** @type {Bbox} */
const SAMPLE_BBOX = [-128, 22, -66, 50.5];
/** @param {Bbox} b
 * @param {number} lon
 * @param {number} lat */
const inBox = (b, lon, lat) => lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];
/** @param {Bbox} b
 * @param {unknown} c
 * @returns {boolean} */
function anyIn(b, c) {
  if (!Array.isArray(c)) throw new TypeError("GeoJSON coordinates must be arrays");
  /** @type {unknown} */
  const longitude = c[0];
  if (typeof longitude === "number") {
    /** @type {unknown} */
    const latitude = c[1];
    if (typeof latitude !== "number")
      throw new TypeError("GeoJSON position latitude must be numeric");
    return inBox(b, longitude, latitude);
  }
  return c.some(/** @param {unknown} value */ (value) => anyIn(b, value));
}

/** @param {string} dir
 * @param {string} name */
async function fetchSource(dir, name) {
  const dest = join(dir, `${name}.geojson`);
  if (existsSync(dest)) return dest;
  process.stdout.write(`  fetching ${name}… `);
  const resp = await fetch(`${BASE}/${name}.geojson`);
  if (!resp.ok) throw new Error(`${name}: HTTP ${String(resp.status)}`);
  writeFileSync(dest, Buffer.from(await resp.arrayBuffer()));
  console.log("ok");
  return dest;
}

// Clip (sample only) + emit tippecanoe NDJSON, one GeoJSON Feature per line.
/** @param {readonly string[]} srcPaths
 * @param {string} ndjsonPath
 * @param {((properties:Record<string,unknown>)=>number) | undefined} rank
 * @param {Bbox | null} clip */
function toNdjson(srcPaths, ndjsonPath, rank, clip) {
  const lines = [];
  let n = 0;
  for (const srcPath of srcPaths) {
    const gj = collection.parse(JSON.parse(readFileSync(srcPath, "utf8")));
    for (const ft of gj.features || []) {
      if (!ft.geometry) continue;
      if (clip && !anyIn(clip, ft.geometry.coordinates)) continue;
      const props = rank ? { r: rank(ft.properties || {}) } : {};
      lines.push(JSON.stringify({ type: "Feature", geometry: ft.geometry, properties: props }));
      n++;
    }
  }
  writeFileSync(ndjsonPath, lines.join("\n") + "\n");
  return n;
}

// Static per-rank river bands (tippecanoe -j has no arithmetic): major rivers
// nationwide, minor ones once zoomed in. land/water kept in full.
function riverFilter() {
  return JSON.stringify({
    rivers: [
      "any",
      ["all", ["<=", "r", 2], [">=", "$zoom", 3]],
      ["all", ["<=", "r", 4], [">=", "$zoom", 5]],
      ["all", ["<=", "r", 6], [">=", "$zoom", 7]],
      [">=", "$zoom", 8],
    ],
  });
}

/** @param {string} work
 * @param {string[]} layerArgs
 * @param {number} maxZoom */
async function tileTerrain(work, layerArgs, maxZoom) {
  const pmtiles = join(work, "terrain.pmtiles");
  await execFileP(
    "tippecanoe",
    [
      "-o",
      pmtiles,
      "--force",
      "-Z",
      "0",
      "-z",
      String(maxZoom),
      "-j",
      riverFilter(),
      "--drop-rate=1",
      "--no-feature-limit",
      "--no-tile-size-limit",
      "--hilbert",
      "--coalesce-densest-as-needed",
      ...layerArgs,
    ],
    { maxBuffer: 1 << 28 },
  );
  return readFileSync(pmtiles);
}

// Pack the PMTiles + a streaming meta.json into a disc ISO (meta gzipped, read
// via readMaybeGzText — matches the vintage disc layout so openTerrainSource's
// readShard("/meta.json") + meta.tiles resolves the archive).
/** @param {Uint8Array} pmtilesBytes
 * @param {readonly number[]} bbox
 * @param {string} builtFrom */
export function packTerrainIso(pmtilesBytes, bbox, builtFrom) {
  const meta = {
    version: 1,
    volumeLabel: VOLUME_LABEL,
    format: "pmtiles",
    tiles: "/terrain.pmtiles",
    bbox,
    builtFrom,
  };
  const files = {
    "/terrain.pmtiles": pmtilesBytes,
    "/meta.json": new Uint8Array(gzipSync(Buffer.from(JSON.stringify(meta), "utf8"), { level: 9 })),
  };
  return buildIso({ volumeLabel: VOLUME_LABEL, files, joliet: true, rockRidge: true });
}

// Shared build core (also imported by the determinism test).
/** @param {{srcDir:string,sample:boolean}} options */
export async function buildTerrainIso({ srcDir, sample }) {
  const work = mkdtempSync(join(tmpdir(), "atlas-terrain-work-"));
  const clip = sample ? SAMPLE_BBOX : null;
  const layerArgs = [];
  /** @type {Record<string,number>} */
  const counts = {};
  for (const [layer, spec] of Object.entries(SOURCES)) {
    const paths = [];
    for (const f of spec.files) paths.push(await fetchSource(srcDir, f));
    const nd = join(work, `${layer}.ndjson`);
    counts[layer] = toNdjson(paths, nd, spec.rank, clip);
    layerArgs.push("-L", `${layer}:${nd}`);
  }
  const pmtiles = await tileTerrain(work, layerArgs, sample ? 5 : 9);
  const bbox = sample ? SAMPLE_BBOX : [-180, -85, 180, 85];
  const iso = packTerrainIso(
    pmtiles,
    bbox,
    sample ? "ne_10m (CONUS sample)" : "ne_10m (worldwide)",
  );
  rmSync(work, { recursive: true, force: true });
  return { iso, counts };
}

async function main() {
  const argv = process.argv.slice(2);
  const sample = argv.includes("--sample");
  const srcArg = argv.indexOf("--src");
  const srcDir = srcArg >= 0 ? argv[srcArg + 1] : mkdtempSync(join(tmpdir(), "atlas-terrain-"));
  if (!srcDir) throw new Error("--src requires a directory");
  mkdirSync(srcDir, { recursive: true });
  const outArg = argv.indexOf("--out");
  const out =
    outArg >= 0
      ? argv[outArg + 1]
      : sample
        ? join(HERE, "../../test-fixtures/atlas-terrain-sample.iso")
        : join(HERE, "../../data/atlas/_dist/atlas-terrain.iso");
  if (!out) throw new Error("--out requires a file path");
  mkdirSync(dirname(out), { recursive: true });

  console.log(`sources: ${srcDir}${sample ? " (CONUS sample)" : " (worldwide)"}`);
  const { iso, counts } = await buildTerrainIso({ srcDir, sample });
  writeFileSync(out, iso);
  const sha256 = await sha256Hex(iso);
  // Digest sidecar for the publish workflow (mirrors atlas-data.iso.json).
  writeFileSync(
    `${out}.json`,
    JSON.stringify({ bytes: iso.length, sha256, format: "pmtiles", layers: counts }, null, 2) +
      "\n",
  );
  console.log(
    `  layers: ${Object.entries(counts)
      .map(([k, v]) => `${k} ${String(v)}`)
      .join(", ")}`,
  );
  console.log(`\n${out}\n  ${iso.length.toLocaleString()} bytes  sha256=${sha256}`);
}

// Only run main() when invoked directly (the test imports buildTerrainIso).
if (import.meta.main) {
  main().catch(
    /** @param {unknown} e */ (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
