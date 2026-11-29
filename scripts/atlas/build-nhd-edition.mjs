// scripts/atlas/build-nhd-edition.mjs
// Builds the "Atlas Hydrography" disc (pkgId atlas-hydro) — the ultra-detailed
// "zoom to the creek" US water overlay, from USGS National Hydrography Dataset
// (NHD) public-domain data. Per-state NHD GeoDatabases → NHDWaterbody + NHDArea
// (polygons) + NHDFlowline (every stream, lines) → tippecanoe → streaming
// terrain.pmtiles → read-only .iso. Same mechanism as the vintage TIGER road
// discs (scripts/atlas/build-tiger-edition.mjs) and the NE terrain disc
// (build-terrain-disc.mjs); the app streams only the visible tiles per viewport.
//
// It attaches as ds.hydroTiled — a SECOND, composable overlay on top of the
// worldwide NE terrain disc: terrain supplies detailed coastline/land, NHD
// supplies the fine waterbodies + creeks. The renderer prefers NHD rivers where
// loaded (apps/atlas/index.js draw()).
//
//   Sample fixture (DC only — small, committed, for tests + local e2e):
//     bun scripts/atlas/build-nhd-edition.mjs --sample
//       → test-fixtures/atlas-hydro-sample.iso   (+ prints size & sha256)
//
//   National disc (CI — needs `gdal-bin` (ogr2ogr), `tippecanoe`, `xorriso`):
//     bun scripts/atlas/build-nhd-edition.mjs --states all [--out <path>]
//     bun scripts/atlas/build-nhd-edition.mjs --states "Delaware,Maryland"
//
//   Upload to R2 + flip the channel pointer — see the atlas-hydro-disc workflow.
//
// NHD is public domain (US Geological Survey). Staged state GDBs live at
// prd-tnm.s3.amazonaws.com/StagedProducts/Hydrography/NHD/State/GDB/.

import { execFile } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  readdirSync,
  statSync,
  createReadStream,
  createWriteStream,
} from "node:fs";
import { pipeline } from "node:stream/promises";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildIso } from "../lib/iso-builder.ts";
import { sha256Hex } from "../../sdk/system/packages/internal/verify.ts";

const execFileP = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
export const VOLUME_LABEL = "Atlas Hydro";

const NHD_BASE = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Hydrography/NHD/State/GDB";

// The 50 states + DC as USGS staged-product names (underscored). The national
// build iterates these; --states picks a subset, --sample is DC only.
export const STATES = [
  "Alabama",
  "Alaska",
  "Arizona",
  "Arkansas",
  "California",
  "Colorado",
  "Connecticut",
  "Delaware",
  "District_of_Columbia",
  "Florida",
  "Georgia",
  "Hawaii",
  "Idaho",
  "Illinois",
  "Indiana",
  "Iowa",
  "Kansas",
  "Kentucky",
  "Louisiana",
  "Maine",
  "Maryland",
  "Massachusetts",
  "Michigan",
  "Minnesota",
  "Mississippi",
  "Missouri",
  "Montana",
  "Nebraska",
  "Nevada",
  "New_Hampshire",
  "New_Jersey",
  "New_Mexico",
  "New_York",
  "North_Carolina",
  "North_Dakota",
  "Ohio",
  "Oklahoma",
  "Oregon",
  "Pennsylvania",
  "Rhode_Island",
  "South_Carolina",
  "South_Dakota",
  "Tennessee",
  "Texas",
  "Utah",
  "Vermont",
  "Virginia",
  "Washington",
  "West_Virginia",
  "Wisconsin",
  "Wyoming",
];

// NHD layer → our tile layer + geometry. Waterbody + Area are polygon water;
// Flowline is the stream/river network.
/** @type {Array<{nhd:string,out:"water"|"rivers",type:string}>} */
const LAYER_MAP = [
  { nhd: "NHDWaterbody", out: "water", type: "polygon" },
  { nhd: "NHDArea", out: "water", type: "polygon" },
  { nhd: "NHDFlowline", out: "rivers", type: "line" },
];

/** @param {string} url
 * @param {string} dest */
async function download(url, dest) {
  // curl handles the S3 redirect + large files better than fetch buffering.
  await execFileP("curl", ["-fsSL", "-o", dest, url], { maxBuffer: 1 << 28 });
}

/** @param {string} dir */
function findGdb(dir) {
  for (const name of readdirSync(dir)) if (name.endsWith(".gdb")) return join(dir, name);
  throw new Error(`no .gdb found in ${dir}`);
}

// ogr2ogr one NHD layer → LF-delimited GeoJSON features appended to `outPath`
// (reprojected to WGS84, flattened to 2D, only the fields we keep). Returns true
// if the layer existed. Some states lack NHDArea; tolerate a missing layer.
/** @param {string} gdb
 * @param {string} nhdLayer
 * @param {string} outPath */
async function ogrLayer(gdb, nhdLayer, outPath) {
  try {
    await execFileP(
      "ogr2ogr",
      [
        "-f",
        "GeoJSONSeq",
        "-t_srs",
        "EPSG:4326",
        "-dim",
        "XY",
        "-select",
        "gnis_name,fcode",
        "-nlt",
        "PROMOTE_TO_MULTI",
        "-lco",
        "RS=NO",
        outPath,
        gdb,
        nhdLayer,
      ],
      { maxBuffer: 1 << 30 },
    );
    // Size check only — a state's NDJSON can be multi-GB (Alaska's flowlines),
    // so reading it just to test emptiness OOM-aborts the process.
    return existsSync(outPath) && statSync(outPath).size > 0;
  } catch {
    return false;
  }
}

// The size of a file, 0 when absent.
/** @param {string} p */
const sizeOf = (p) => (existsSync(p) ? statSync(p).size : 0);

// tippecanoe → PMTiles. NHD is DENSE, so unlike the roads/terrain discs we let
// tippecanoe drop by density at low zoom (default drop-rate + drop/coalesce-
// densest-as-needed) so low-zoom tiles stay small; every feature survives at
// maxZoom (the "zoom to the creek" level).
/** @param {string} work
 * @param {string[]} layerArgs
 * @param {number} maxZoom */
async function tileHydro(work, layerArgs, maxZoom) {
  const pmtiles = join(work, "terrain.pmtiles");
  await execFileP(
    "tippecanoe",
    [
      "-o",
      pmtiles,
      "--force",
      "-Z",
      "4",
      "-z",
      String(maxZoom),
      "--drop-densest-as-needed",
      "--coalesce-densest-as-needed",
      "--simplification=10",
      "--hilbert",
      ...layerArgs,
    ],
    { maxBuffer: 1 << 28 },
  );
  return readFileSync(pmtiles);
}

/** @param {Uint8Array} pmtilesBytes
 * @param {readonly number[]} bbox
 * @param {string} builtFrom */
export function packHydroIso(pmtilesBytes, bbox, builtFrom) {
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

// Convert one state's GDB into the per-layer NDJSON files (appending).
// Appends STREAM (never readFileSync): a single state's NDJSON can be multi-GB
// — Alaska's flowlines OOM-aborted the national CI build when buffered whole.
// The state's zip/GDB are dropped once converted so 51 states don't accumulate
// on the runner disk.
/** @param {string} state
 * @param {string} cacheDir
 * @param {{water:string,rivers:string}} ndjson */
async function ingestState(state, cacheDir, ndjson) {
  const zip = join(cacheDir, `${state}.zip`);
  const gdbDir = join(cacheDir, state);
  if (!existsSync(gdbDir)) {
    if (!existsSync(zip)) await download(`${NHD_BASE}/NHD_H_${state}_State_GDB.zip`, zip);
    mkdirSync(gdbDir, { recursive: true });
    await execFileP("unzip", ["-oq", zip, "-d", gdbDir], { maxBuffer: 1 << 28 });
    rmSync(zip, { force: true });
  }
  const gdb = findGdb(gdbDir);
  for (const { nhd, out } of LAYER_MAP) {
    const tmp = join(cacheDir, `${state}.${nhd}.ndjson`);
    if (await ogrLayer(gdb, nhd, tmp)) {
      // stream-append to the combined per-out-layer NDJSON
      await pipeline(createReadStream(tmp), createWriteStream(ndjson[out], { flags: "a" }));
      rmSync(tmp, { force: true });
    }
  }
  rmSync(gdbDir, { recursive: true, force: true });
}

/** @param {{states:readonly string[],cacheDir:string}} options */
export async function buildHydroIso({ states, cacheDir }) {
  const work = mkdtempSync(join(tmpdir(), "atlas-hydro-work-"));
  const ndjson = { water: join(work, "water.ndjson"), rivers: join(work, "rivers.ndjson") };
  writeFileSync(ndjson.water, "");
  writeFileSync(ndjson.rivers, "");
  for (const state of states) {
    process.stdout.write(`  ${state}… `);
    await ingestState(state, cacheDir, ndjson);
    console.log("ok");
  }
  const layerArgs = [];
  for (const [out, path] of Object.entries(ndjson))
    if (sizeOf(path) > 0) layerArgs.push("-L", `${out}:${path}`);
  const maxZoom = states.length <= 1 ? 10 : 12;
  const pmtiles = await tileHydro(work, layerArgs, maxZoom);
  const iso = packHydroIso(
    pmtiles,
    [-125, 24, -66.5, 49.5],
    `NHD (${String(states.length)} states)`,
  );
  rmSync(work, { recursive: true, force: true });
  return iso;
}

async function main() {
  const argv = process.argv.slice(2);
  const sample = argv.includes("--sample");
  const statesArg = (() => {
    const i = argv.indexOf("--states");
    return i >= 0 ? argv[i + 1] : "";
  })();
  const states = sample
    ? ["District_of_Columbia"]
    : statesArg === "all"
      ? STATES
      : statesArg
        ? statesArg.split(",").map(/** @param {string} s */ (s) => s.trim())
        : null;
  if (!states) {
    console.error(
      "usage: bun scripts/atlas/build-nhd-edition.mjs --sample | --states all|<A,B,…> [--out <path>]",
    );
    process.exit(2);
  }
  const cacheDir = (() => {
    const i = argv.indexOf("--cache");
    return i >= 0 ? argv[i + 1] : mkdtempSync(join(tmpdir(), "atlas-hydro-src-"));
  })();
  if (!cacheDir) throw new Error("--cache requires a directory");
  mkdirSync(cacheDir, { recursive: true });
  const outArg = argv.indexOf("--out");
  const out =
    outArg >= 0
      ? argv[outArg + 1]
      : sample
        ? join(HERE, "../../test-fixtures/atlas-hydro-sample.iso")
        : join(HERE, "../../data/atlas/_dist/atlas-hydro.iso");
  if (!out) throw new Error("--out requires a file path");
  mkdirSync(dirname(out), { recursive: true });

  console.log(
    `states: ${String(states.length)}${sample ? " (DC sample)" : ""}  cache: ${cacheDir}`,
  );
  const iso = await buildHydroIso({ states, cacheDir });
  writeFileSync(out, iso);
  const sha256 = await sha256Hex(iso);
  writeFileSync(
    `${out}.json`,
    JSON.stringify({ bytes: iso.length, sha256, format: "pmtiles" }, null, 2) + "\n",
  );
  console.log(`\n${out}\n  ${iso.length.toLocaleString()} bytes  sha256=${sha256}`);
}

if (import.meta.main) {
  main().catch(
    /** @param {unknown} e */ (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
