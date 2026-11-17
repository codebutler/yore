// scripts/atlas/build-tiger-edition.mjs
// Builds a VINTAGE "annual edition" Atlas Data disc from legacy U.S. Census
// TIGER/Line data — the throwback shelf (Atlas USA '92 / '00 / '06). Each year
// is a separate disc package (atlas-1992 / atlas-2000 / atlas-2006) the user
// installs on demand; data-source.js picks the active edition.
//
// Pre-2007 TIGER/Line is the legacy record-type (ASCII RT/F5x) format, read via
// GDAL's OGR "TIGER" driver. NOTE: that driver was REMOVED from GDAL core in
// 3.11 — needs GDAL ≤3.10 (e.g. conda-forge `gdal=3.8`) or the gdal-extra-drivers
// plugin. A bare `apt install gdal-bin` on a current runner ships 3.12 → no
// driver → every layer reads empty. ogrLayer() shells out to whatever `ogr2ogr`
// is on PATH, so point PATH at a 3.10-or-older GDAL.
//
// OUTPUT FORMAT — streaming PMTiles (NOT a whole-array JSON disc). The national
// street networks are FAR too dense to load as one array (1992 ≈ 29.5M road
// segments); loading them whole froze the app. Instead this fetches each
// county's zip, converts the CompleteChain (roads) + Landmarks (places) layers
// with ogr2ogr, classifies roads by CFCC, and streams them out as full-
// resolution GeoJSON NDJSON. tippecanoe then tiles that into a `roads.pmtiles`
// vector-tile archive with per-class level-of-detail (interstates nationwide,
// local streets only once you zoom into a city), packed into the disc ISO with
// a `format:"pmtiles"` meta.json. The app (tiled-source.js) range-reads only the
// handful of tiles in the current viewport, so RAM + draw cost are bounded by
// the screen, never the country. Land context (state outlines + lakes) is
// borrowed at runtime from the vendored base map, so the disc carries only the
// tile archive + meta — no whole-array land shards.
//
//   Sample (one or more states, runnable locally — needs `gdal-bin`, tippecanoe
//   and xorriso):
//     bun scripts/atlas/build-tiger-edition.mjs --year 1992 --states 09 \
//       --out data/atlas/_dist/atlas-1992-sample.iso
//
//   National (CI): --states all  (≈3200 counties — the publish workflow path)
//
//   --ndjson <dir> keeps the intermediate NDJSON (roads-<year>.ndjson /
//   places-<year>.ndjson + meta) in <dir> for inspection; otherwise it is
//   written to a temp dir and removed after tippecanoe consumes it.
//
// CFCC road classes (legacy TIGER): A1=primary, A2=secondary, A3=arterial/
// connecting, A4=local street, A0/other. EVERY class is kept — tippecanoe's
// per-feature minzoom is the level-of-detail lever, not a class filter.

import { VOLUME_LABEL } from "../build-atlas-data-iso.mjs";
import { buildIso } from "../lib/iso-builder.ts";
import { sha256Hex } from "../../sdk/system/packages/internal/verify.ts";
import { execFile } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  appendFileSync,
} from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
const position = z.tuple([z.number(), z.number()]).rest(z.number());
const line = z.array(position);
export const lineGeometry = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("LineString"), coordinates: line }),
  z.looseObject({ type: z.literal("MultiLineString"), coordinates: z.array(line) }),
]);
const ogrCollection = z.object({
  features: z.array(
    z.object({
      properties: z.object({
        CFCC: z.union([z.string(), z.number()]).nullish(),
        LANAME: z.string().nullish(),
        FENAME: z.string().nullish(),
      }),
      geometry: z.looseObject({ type: z.string(), coordinates: z.unknown() }).nullable(),
    }),
  ),
});
/** @typedef {[number, number, ...number[]]} Position */
/** @typedef {[number,number,number,number]} Bbox */
/** @typedef {{base:string,stateDir:(state:string)=>string,countyUrl:(base:string,state:string,county:string)=>string}} Archive */

const execFileP = promisify(execFile);

// Task concurrency for per-county work. ogr2ogr conversion is CPU-bound and runs
// LOCALLY, so it can fan out wide (uses the cores); the census downloads must
// stay gentle — census rate-limits a single IP on sustained volume. So POOL
// drives the conversion fan-out, and a separate NET semaphore caps how many
// curls hit census at once (the difference between a ~6h sequential build and a
// ~15min one, without tripping the throttle).
const POOL = Number(process.env.ATLAS_POOL || 6);
const NET = Number(process.env.ATLAS_NET || 3);

// Run `worker` over `items` with at most `limit` in flight at a time.
/** @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {(item:T)=>Promise<unknown>} worker */
async function pool(items, limit, worker) {
  let next = 0;
  async function run() {
    while (next < items.length) await worker(items[next++]);
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

// Counting semaphore — caps concurrent census connections regardless of POOL.
/** @param {number} n */
function semaphore(n) {
  let active = 0;
  /** @type {Array<()=>void>} */
  const waiters = [];
  /** @template T
   * @param {()=>Promise<T>} fn */
  return async function withSlot(fn) {
    if (active >= n)
      await new Promise((r) => {
        waiters.push(() => {
          r(undefined);
        });
      });
    active++;
    try {
      return await fn();
    } finally {
      active--;
      waiters.shift()?.();
    }
  };
}
const net = semaphore(NET);

// Progress written SYNCHRONOUSLY to ATLAS_PROGRESS — bun block-buffers stdout to
// a pipe, so a file append is the only reliable live signal during a long build.
const progressFile = process.env.ATLAS_PROGRESS;
/** @param {string} msg */
function logp(msg) {
  console.log(msg);
  if (progressFile) {
    try {
      appendFileSync(progressFile, msg + "\n");
    } catch {
      /* non-fatal */
    }
  }
}

// FIPS state code → USPS abbreviation (the 2000/2006 archives are keyed by it).
/** @type {Readonly<Record<string,string | undefined>>} */
const FIPS_ABBR = {
  "01": "al",
  "02": "ak",
  "04": "az",
  "05": "ar",
  "06": "ca",
  "08": "co",
  "09": "ct",
  10: "de",
  11: "dc",
  12: "fl",
  13: "ga",
  15: "hi",
  16: "id",
  17: "il",
  18: "in",
  19: "ia",
  20: "ks",
  21: "ky",
  22: "la",
  23: "me",
  24: "md",
  25: "ma",
  26: "mi",
  27: "mn",
  28: "ms",
  29: "mo",
  30: "mt",
  31: "ne",
  32: "nv",
  33: "nh",
  34: "nj",
  35: "nm",
  36: "ny",
  37: "nc",
  38: "nd",
  39: "oh",
  40: "ok",
  41: "or",
  42: "pa",
  44: "ri",
  45: "sc",
  46: "sd",
  47: "tn",
  48: "tx",
  49: "ut",
  50: "vt",
  51: "va",
  53: "wa",
  54: "wv",
  55: "wi",
  56: "wy",
};

// Legacy archive layout on the Census FTP, per year. The three vintages differ:
//   1992 → TIGER1992/<statefp>/<countyfips>.zip
//   2000 → tiger2k/<abbr-lower>/tgr<countyfips>.zip
//   2006 → tiger2006se/<ABBR-UPPER>/TGR<countyfips>.ZIP
/** @param {string} state */
function stateAbbr(state) {
  const abbr = FIPS_ABBR[state];
  if (!abbr) throw new Error(`Unknown state FIPS: ${state}`);
  return abbr;
}
/** @type {Readonly<Record<number,Archive | undefined>>} */
const ARCHIVES = {
  1992: {
    base: "https://www2.census.gov/geo/tiger/TIGER1992",
    stateDir: (st) => st,
    countyUrl: (base, st, c) => `${base}/${st}/${c}.zip`,
  },
  2000: {
    base: "https://www2.census.gov/geo/tiger/tiger2k",
    stateDir: (st) => stateAbbr(st),
    countyUrl: (base, st, c) => `${base}/${stateAbbr(st)}/tgr${c}.zip`,
  },
  2006: {
    base: "https://www2.census.gov/geo/tiger/tiger2006se",
    stateDir: (st) => stateAbbr(st).toUpperCase(),
    countyUrl: (base, st, c) => `${base}/${stateAbbr(st).toUpperCase()}/TGR${c}.ZIP`,
  },
};

// Census FTP rate-limits a single IP on sustained volume (the NET semaphore caps
// concurrency; this is the per-request resilience). Retry the THROTTLE symptoms
// (timeouts, 5xx, 429, refused) but NOT 404 — a genuinely-absent vintage county
// must skip instantly, not retry for minutes. Short --max-time so a stalled
// request fails fast and retries soon, riding out a throttle window within the
// retry budget rather than hanging on one long attempt.
const CURL_RETRY = ["--retry", "12", "--retry-delay", "4", "--retry-connrefused"];

// FIPS state code → list of its county FIPS, scraped from the year's archive.
// Throws (fails the build loudly) if the listing can't be fetched after retries
// — never silently drop a whole state.
/** @param {number} year
 * @param {string} st */
async function countiesOf(year, st) {
  const a = ARCHIVES[year];
  if (!a) throw new Error(`Unsupported TIGER year: ${String(year)}`);
  const url = `${a.base}/${a.stateDir(st)}/`;
  const { stdout } = await net(() =>
    execFileP("curl", ["-sS", "--max-time", "25", ...CURL_RETRY, url], { maxBuffer: 1 << 24 }),
  );
  // county zips are 5-digit FIPS, optionally tgr-prefixed, any case (.zip/.ZIP)
  /** @type {Set<string>} */
  const codes = new Set();
  for (const m of stdout.matchAll(/(?:tgr)?(\d{5})\.zip/gi)) {
    const code = m.at(1);
    if (code) codes.add(code);
  }
  return [...codes].sort();
}

// Download + unzip one county into a temp dir; return that dir, or null if the
// county archive genuinely doesn't exist for this vintage (404 after retries).
/** @param {number} year
 * @param {string} st
 * @param {string} cty
 * @param {string} workRoot */
async function fetchCounty(year, st, cty, workRoot) {
  const a = ARCHIVES[year];
  if (!a) throw new Error(`Unsupported TIGER year: ${String(year)}`);
  const url = a.countyUrl(a.base, st, cty);
  const dir = join(workRoot, cty);
  mkdirSync(dir, { recursive: true });
  const zip = join(dir, "c.zip");
  try {
    await net(() => execFileP("curl", ["-fsS", "--max-time", "25", ...CURL_RETRY, "-o", zip, url]));
    await execFileP("unzip", ["-o", "-q", zip, "-d", dir]);
    return dir;
  } catch {
    return null; // genuinely absent county (skip — bounded + asserted in main)
  }
}

// Convert one county dir's layer to GeoJSON via the OGR TIGER driver.
/** @param {string} dir
 * @param {string} layer */
async function ogrLayer(dir, layer) {
  const out = join(dir, `${layer}.json`);
  /** @type {unknown} */
  let value;
  try {
    await execFileP("ogr2ogr", ["-f", "GeoJSON", "-skipfailures", out, dir, layer]);
    if (!existsSync(out)) return null;
    value = JSON.parse(readFileSync(out, "utf8"));
  } catch {
    return null;
  }
  return value === null ? null : ogrCollection.parse(value);
}

// ── Full-resolution NDJSON extraction (for the PMTiles pipeline) ──────────────
// Keeps the RAW ogr2ogr geometry (only rounded to ~0.1m — lossless for TIGER, no
// pre-simplification) so tippecanoe does the per-zoom generalization and tiles
// can show real street detail at high zoom. Streamed per-county, never
// accumulated in RAM.

/** @param {number} n */
const r6 = (n) => Math.round(n * 1e6) / 1e6; // 6dp ≈ 0.1m — lossless for TIGER
/** @param {unknown} value */
function roundGeom(value) {
  const g = lineGeometry.parse(value);
  /** @param {Position[]} line
   * @returns {Position[]} */
  const rl = (line) => line.map(([x, y]) => [r6(x), r6(y)]);
  if (g.type === "LineString") g.coordinates = rl(g.coordinates);
  else g.coordinates = g.coordinates.map(rl);
  return g;
}

// Extend a [minLon,minLat,maxLon,maxLat] box in place by every coord of a geom.
/** @param {Bbox} box
 * @param {z.infer<typeof lineGeometry>} g */
function extendBbox(box, g) {
  const lines = g.type === "MultiLineString" ? g.coordinates : [g.coordinates];
  for (const line of lines)
    for (const [lon, lat] of line) {
      if (lon < box[0]) box[0] = lon;
      if (lat < box[1]) box[1] = lat;
      if (lon > box[2]) box[2] = lon;
      if (lat > box[3]) box[3] = lat;
    }
}

// CFCC road class → tile class letter. EVERY road (CFCC "A*") is kept — the
// whole street network; the per-class level-of-detail (which classes appear at
// which zoom) is applied at tiling time by ROAD_PLACE_FILTER below, NOT here.
/** @param {string} cfcc */
function roadClass(cfcc) {
  if (cfcc[0] !== "A") return null;
  switch (cfcc[1]) {
    case "1":
      return "P"; // primary / interstate
    case "2":
      return "S"; // secondary / US-state highway
    case "3":
      return "A"; // arterial / connecting
    case "4":
      return "L"; // local neighborhood street
    default:
      return "O"; // other (ramps, 4WD, trails…)
  }
}

// Level-of-detail: the zoom each class first appears at — interstates
// nationwide, local streets only once you zoom into a city. Applied as a
// tippecanoe per-zoom feature-filter (-j), NOT as a per-feature
// `tippecanoe.minzoom` member: that member silently collapses dense tiles to a
// single feature (a tippecanoe quirk — verified at maxzoom, where nothing
// should ever drop), whereas the filter is a pure per-zoom keep/drop predicate
// that preserves every qualifying road. PLACE_MINZOOM gates the places layer.
const ROAD_MINZOOM = { P: 4, S: 6, A: 8, L: 10, O: 11 };
const PLACE_MINZOOM = 7;

// tippecanoe `-j` filter: keep road `cls` at/above its ROAD_MINZOOM, places at
// PLACE_MINZOOM. `$zoom` is tippecanoe's per-tile zoom variable.
function roadPlaceFilter() {
  return JSON.stringify({
    roads: [
      "any",
      ...Object.entries(ROAD_MINZOOM).map(([c, z]) => [
        "all",
        ["==", "cls", c],
        [">=", "$zoom", z],
      ]),
    ],
    places: [">=", "$zoom", PLACE_MINZOOM],
  });
}

// One county → NDJSON strings (one GeoJSON Feature per line) for roads + places,
// plus the feature counts and a bbox covering its road geometry. Full geometry,
// all road classes.
/** @param {string} dir
 * @param {Bbox} box */
async function ingestCountyRaw(dir, box) {
  let roads = "";
  let places = "";
  let nRoads = 0;
  let nPlaces = 0;
  const cc = await ogrLayer(dir, "CompleteChain");
  if (cc) {
    for (const f of cc.features) {
      if (!f.geometry) continue;
      const cls = roadClass(String(f.properties.CFCC || ""));
      if (!cls) continue;
      const geometry = roundGeom(f.geometry);
      extendBbox(box, geometry);
      // No per-feature `tippecanoe.minzoom` — LOD is the -j filter at tiling
      // time (see ROAD_MINZOOM); the member collapses dense tiles to 1 feature.
      roads += JSON.stringify({ type: "Feature", properties: { cls }, geometry }) + "\n";
      nRoads++;
    }
  }
  const lm = await ogrLayer(dir, "Landmarks");
  if (lm) {
    for (const f of lm.features) {
      if (!f.geometry || f.geometry.type !== "Point") continue;
      const name = f.properties.LANAME || f.properties.FENAME;
      if (!name) continue;
      const [lon, lat] = position.parse(f.geometry.coordinates);
      places +=
        JSON.stringify({
          type: "Feature",
          properties: { name, cls: "place" },
          geometry: { type: "Point", coordinates: [r6(lon), r6(lat)] },
        }) + "\n";
      nPlaces++;
    }
  }
  return { roads, places, nRoads, nPlaces };
}

// ── tippecanoe → PMTiles + ISO packing (shared with the fixture builder) ──────

// Tile the roads/places NDJSON into a PMTiles vector-tile archive. The roads
// layer MUST be named "roads" and places "places" — tiled-source.js reads
// tile.layers.roads / tile.layers.places by those exact names.
//
// Level-of-detail is the per-zoom `-j` feature-filter (ROAD_MINZOOM): primary
// roads from z4, local streets only from z10, etc. Everything that passes the
// filter at a given zoom MUST be kept (no thinning), so:
//   -j <filter>     class-based LOD as a keep/drop predicate (see roadPlaceFilter).
//   --drop-rate=1   never probabilistically drop features below maxzoom. The
//                   default (2.5) deletes most of a dense network at low zooms.
//   -pf / -pk       no feature-count / tile-size cap (don't drop to fit a tile).
// -Z0 lets the archive's real minimum zoom fall out of where features first
// appear (primary roads at z4). Per-zoom line simplification (vertex thinning)
// stays on — that shrinks geometry without dropping whole roads.
/** @param {{roadsNdjson:string, placesNdjson?:string, out:string, maxZoom?:number}} options */
export async function tippecanoeToPmtiles({ roadsNdjson, placesNdjson, out, maxZoom = 14 }) {
  const args = [
    "-o",
    out,
    "--force",
    "-Z",
    "0",
    "-z",
    String(maxZoom),
    "-j",
    roadPlaceFilter(),
    "--drop-rate=1",
    "--no-feature-limit",
    "--no-tile-size-limit",
    "--hilbert",
    "-L",
    `roads:${roadsNdjson}`,
  ];
  // Skip an empty places layer — tippecanoe errors on a zero-feature input file.
  if (placesNdjson && existsSync(placesNdjson) && readFileSync(placesNdjson, "utf8").length > 0)
    args.push("-L", `places:${placesNdjson}`);
  await execFileP("tippecanoe", args, { maxBuffer: 1 << 28 });
}

// Pack a PMTiles archive + a streaming meta.json into a disc ISO. The disc
// carries ONLY the tile archive and meta — the renderer borrows land context
// (states/lakes) from the vendored base map at runtime, and reads the archive's
// min/max zoom straight from the PMTiles header (so meta.bbox is informational).
/** @param {{pmtilesBytes:Uint8Array, bbox:readonly number[], builtFrom:string, volumeLabel?:string}} options */
export function packPmtilesIso({ pmtilesBytes, bbox, builtFrom, volumeLabel = VOLUME_LABEL }) {
  const meta = {
    version: 1,
    volumeLabel,
    format: "pmtiles",
    tiles: "/roads.pmtiles",
    bbox,
    builtFrom,
  };
  const files = {
    "/roads.pmtiles": pmtilesBytes,
    "/meta.json": new Uint8Array(gzipSync(Buffer.from(JSON.stringify(meta), "utf8"), { level: 9 })),
  };
  return buildIso({ volumeLabel, files, joliet: true, rockRidge: true });
}

async function main() {
  const argv = process.argv.slice(2);
  /** @overload
   * @param {string} k
   * @param {string} d
   * @returns {string} */
  /** @overload
   * @param {string} k
   * @returns {string | undefined} */
  /** @param {string} k
   * @param {string} [d] */
  function arg(k, d) {
    const i = argv.indexOf(k);
    return i !== -1 && argv[i + 1] ? argv[i + 1] : d;
  }
  const year = Number(arg("--year"));
  const statesArg = arg("--states", "");
  if (!ARCHIVES[year] || !statesArg) {
    console.error(
      "usage: bun scripts/atlas/build-tiger-edition.mjs --year 1992|2000|2006 --states <fips,fips|all> [--out <path>] [--ndjson <dir>]",
    );
    process.exit(2);
  }
  const states = statesArg === "all" ? allStateFips() : statesArg.split(",");

  // NDJSON intermediate: kept in --ndjson <dir> for inspection, else a temp dir
  // removed after tippecanoe consumes it.
  const keepNdjson = arg("--ndjson", "");
  const ndjsonDir = keepNdjson || mkdtempSync(join(tmpdir(), `tiger-ndjson-${String(year)}-`));
  mkdirSync(ndjsonDir, { recursive: true });
  const roadsPath = join(ndjsonDir, `roads-${String(year)}.ndjson`);
  const placesPath = join(ndjsonDir, `places-${String(year)}.ndjson`);
  writeFileSync(roadsPath, "");
  writeFileSync(placesPath, "");

  const work = mkdtempSync(join(tmpdir(), `tiger-${String(year)}-`));
  /** @type {Bbox} */
  const bbox = [Infinity, Infinity, -Infinity, -Infinity];
  let skipped = 0;
  let done = 0;
  let totalRoads = 0;
  let totalPlaces = 0;

  // Enumerate every (state, county) up front — state listings via the NET
  // semaphore (census-gentle) — then fetch+convert each county through the pool.
  logp(`[${String(year)}] listing ${String(states.length)} states (net=${String(NET)})…`);
  /** @type {Array<{st:string,cty:string}>} */
  const tasks = [];
  let listed = 0;
  await pool(states, POOL, async (st) => {
    const counties = await countiesOf(year, st);
    for (const cty of counties) tasks.push({ st, cty });
    logp(
      `[${String(year)}] state ${st}: ${String(counties.length)} counties (${String(++listed)}/${String(states.length)} states)`,
    );
  });
  const attempted = tasks.length;
  logp(
    `[${String(year)}] fetching ${String(attempted)} counties (pool=${String(POOL)}, net=${String(NET)})…`,
  );

  try {
    await pool(tasks, POOL, async ({ st, cty }) => {
      const dir = await fetchCounty(year, st, cty, work);
      if (!dir) {
        skipped++;
        return;
      }
      try {
        const r = await ingestCountyRaw(dir, bbox);
        if (r.roads) appendFileSync(roadsPath, r.roads);
        if (r.places) appendFileSync(placesPath, r.places);
        totalRoads += r.nRoads;
        totalPlaces += r.nPlaces;
      } finally {
        rmSync(dir, { recursive: true, force: true }); // keep disk bounded
      }
      done++;
      if (done % 150 === 0 || done === attempted)
        logp(
          `[${String(year)}]   …${String(done)}/${String(attempted)} counties (${String(totalRoads)} roads, ${String(skipped)} skipped)`,
        );
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  // Guard against a silently-incomplete disc: a handful of counties are
  // legitimately absent in a given vintage, but a high skip rate means the
  // Census FTP throttled the run — fail loudly rather than publish a map with
  // whole regions missing. (Threshold is generous; real absences are rare.)
  if (statesArg === "all" && (attempted === 0 || skipped / attempted > 0.02)) {
    throw new Error(
      `Too many county archives failed to download (${String(skipped)}/${String(attempted)}) — likely Census throttling. ` +
        `Aborting rather than publish an incomplete ${String(year)} disc.`,
    );
  }
  if (totalRoads === 0)
    throw new Error(
      `No roads ingested for ${String(year)} — check the OGR TIGER driver (needs GDAL ≤3.10).`,
    );

  logp(
    `[${String(year)}] counties: ${String(attempted - skipped)}/${String(attempted)} ingested (${String(skipped)} skipped); tiling ${String(totalRoads)} roads with tippecanoe…`,
  );

  const pmtilesOut = join(ndjsonDir, `roads-${String(year)}.pmtiles`);
  await tippecanoeToPmtiles({ roadsNdjson: roadsPath, placesNdjson: placesPath, out: pmtilesOut });
  const pmtilesBytes = readFileSync(pmtilesOut);

  const image = packPmtilesIso({
    pmtilesBytes,
    bbox,
    builtFrom: `TIGER/Line ${String(year)} (CFCC A1–A4 + other; states ${statesArg})`,
    volumeLabel: `${VOLUME_LABEL} ${String(year)}`,
  });

  const out = arg(
    "--out",
    fileURLToPath(new URL(`../../data/atlas/_dist/atlas-${String(year)}.iso`, import.meta.url)),
  );
  mkdirSync(join(out, ".."), { recursive: true });
  writeFileSync(out, image);
  const sha256 = await sha256Hex(image);
  writeFileSync(
    `${out}.json`,
    JSON.stringify(
      {
        year,
        bytes: image.length,
        sha256,
        roads: totalRoads,
        places: totalPlaces,
        format: "pmtiles",
      },
      null,
      2,
    ) + "\n",
  );
  logp(
    `[${String(year)}] WROTE ${out} ${(image.length / 1048576).toFixed(1)}MB — roads:${String(totalRoads)} places:${String(totalPlaces)} sha:${sha256.slice(0, 12)}`,
  );

  if (!keepNdjson) rmSync(ndjsonDir, { recursive: true, force: true });
}

// 50 states + DC (FIPS), skipping territories for the vintage tiers.
function allStateFips() {
  return [
    "01",
    "02",
    "04",
    "05",
    "06",
    "08",
    "09",
    "10",
    "11",
    "12",
    "13",
    "15",
    "16",
    "17",
    "18",
    "19",
    "20",
    "21",
    "22",
    "23",
    "24",
    "25",
    "26",
    "27",
    "28",
    "29",
    "30",
    "31",
    "32",
    "33",
    "34",
    "35",
    "36",
    "37",
    "38",
    "39",
    "40",
    "41",
    "42",
    "44",
    "45",
    "46",
    "47",
    "48",
    "49",
    "50",
    "51",
    "53",
    "54",
    "55",
    "56",
  ];
}

if (import.meta.main) await main();
