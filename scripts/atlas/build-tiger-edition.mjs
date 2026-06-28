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
// The data is per-county; this fetches each county's zip, converts the
// CompleteChain (roads) + Landmarks (places) layers with ogr2ogr, classifies
// roads by CFCC, simplifies, and packs the shard layout shared with the modern
// build (buildAtlasDiscFiles). Land context (state outlines + lakes) is folded
// in from the vendored base so the vintage roads render on a real map.
//
//   Sample (one or more states, runnable locally — needs `gdal-bin` + xorriso):
//     bun scripts/atlas/build-tiger-edition.mjs --year 1992 --states 09 \
//       --out data/atlas/_dist/atlas-1992-sample.iso
//
//   National (CI): --states all  (≈3200 counties — the publish workflow path)
//
// CFCC road classes (legacy TIGER): A1=primary, A2=secondary, A3=arterial/
// connecting, A4=local street. Tier 1 (this script's default) keeps A1–A3; the
// heavy "all streets" tier-2 adds A4 (--streets).

// @ts-nocheck — build-time Node script (GDAL + xorriso shell-outs; not browser SDK).
import { buildAtlasDiscFiles, VOLUME_LABEL } from "../build-atlas-data-iso.mjs";
import { buildIso } from "../../js/vfs/iso-builder.js";
import { sha256Hex } from "../../js/packages/verify.js";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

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
async function pool(items, limit, worker) {
  let next = 0;
  async function run() {
    while (next < items.length) await worker(items[next++]);
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

// Counting semaphore — caps concurrent census connections regardless of POOL.
function semaphore(n) {
  let active = 0;
  const waiters = [];
  return async function withSlot(fn) {
    if (active >= n) await new Promise((r) => waiters.push(r));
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
const FIPS_ABBR = {
  "01":"al","02":"ak","04":"az","05":"ar","06":"ca","08":"co","09":"ct","10":"de","11":"dc","12":"fl",
  "13":"ga","15":"hi","16":"id","17":"il","18":"in","19":"ia","20":"ks","21":"ky","22":"la","23":"me",
  "24":"md","25":"ma","26":"mi","27":"mn","28":"ms","29":"mo","30":"mt","31":"ne","32":"nv","33":"nh",
  "34":"nj","35":"nm","36":"ny","37":"nc","38":"nd","39":"oh","40":"ok","41":"or","42":"pa","44":"ri",
  "45":"sc","46":"sd","47":"tn","48":"tx","49":"ut","50":"vt","51":"va","53":"wa","54":"wv","55":"wi","56":"wy",
};

// Legacy archive layout on the Census FTP, per year. The three vintages differ:
//   1992 → TIGER1992/<statefp>/<countyfips>.zip
//   2000 → tiger2k/<abbr-lower>/tgr<countyfips>.zip
//   2006 → tiger2006se/<ABBR-UPPER>/TGR<countyfips>.ZIP
const ARCHIVES = {
  1992: {
    base: "https://www2.census.gov/geo/tiger/TIGER1992",
    stateDir: (st) => st,
    countyUrl: (base, st, c) => `${base}/${st}/${c}.zip`,
  },
  2000: {
    base: "https://www2.census.gov/geo/tiger/tiger2k",
    stateDir: (st) => FIPS_ABBR[st],
    countyUrl: (base, st, c) => `${base}/${FIPS_ABBR[st]}/tgr${c}.zip`,
  },
  2006: {
    base: "https://www2.census.gov/geo/tiger/tiger2006se",
    stateDir: (st) => FIPS_ABBR[st].toUpperCase(),
    countyUrl: (base, st, c) => `${base}/${FIPS_ABBR[st].toUpperCase()}/TGR${c}.ZIP`,
  },
};

const round = (n) => Math.round(n * 1000) / 1000;

function simplify(points, tol) {
  if (points.length < 3) return points;
  const sqTol = tol * tol;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let maxSq = 0;
    let idx = 0;
    const [ax, ay] = points[first];
    const [bx, by] = points[last];
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    for (let i = first + 1; i < last; i++) {
      const [px, py] = points[i];
      let t = len ? ((px - ax) * dx + (py - ay) * dy) / len : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const cx = ax + t * dx;
      const cy = ay + t * dy;
      const sq = (px - cx) ** 2 + (py - cy) ** 2;
      if (sq > maxSq) {
        maxSq = sq;
        idx = i;
      }
    }
    if (maxSq > sqTol) {
      keep[idx] = 1;
      stack.push([first, idx], [idx, last]);
    }
  }
  const out = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push([round(points[i][0]), round(points[i][1])]);
  }
  return out;
}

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
async function countiesOf(year, st) {
  const a = ARCHIVES[year];
  const url = `${a.base}/${a.stateDir(st)}/`;
  const { stdout } = await net(() =>
    execFileP("curl", ["-sS", "--max-time", "25", ...CURL_RETRY, url], { maxBuffer: 1 << 24 }),
  );
  // county zips are 5-digit FIPS, optionally tgr-prefixed, any case (.zip/.ZIP)
  const codes = new Set();
  for (const m of stdout.matchAll(/(?:tgr)?(\d{5})\.zip/gi)) codes.add(m[1]);
  return [...codes].sort();
}

// Download + unzip one county into a temp dir; return that dir, or null if the
// county archive genuinely doesn't exist for this vintage (404 after retries).
async function fetchCounty(year, st, cty, workRoot) {
  const a = ARCHIVES[year];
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
async function ogrLayer(dir, layer) {
  const out = join(dir, `${layer}.json`);
  try {
    await execFileP("ogr2ogr", ["-f", "GeoJSON", "-skipfailures", out, dir, layer]);
    if (!existsSync(out)) return null;
    return JSON.parse(readFileSync(out, "utf8"));
  } catch {
    return null;
  }
}

const linesOf = (geom, tol) => {
  if (!geom) return [];
  const lines = geom.type === "MultiLineString" ? geom.coordinates : [geom.coordinates];
  return lines.map((l) => simplify(l, tol)).filter((l) => l.length > 1);
};

// Extract classified roads + place points from one county.
async function ingestCounty(dir, { tol, streets }) {
  const roads = [];
  const cities = [];
  const cc = await ogrLayer(dir, "CompleteChain");
  if (cc) {
    for (const f of cc.features) {
      const cfcc = String(f.properties.CFCC || "");
      // A1 primary, A2 secondary, A3 arterial/connecting, A4 local street.
      const isMajor = /^A[123]/.test(cfcc);
      const isLocal = /^A4/.test(cfcc);
      if (!isMajor && !(streets && isLocal)) continue;
      const cls = cfcc[1] === "1" ? "P" : cfcc[1] === "2" ? "S" : cfcc[1] === "3" ? "A" : "L";
      for (const pts of linesOf(f.geometry, tol)) roads.push({ pts, cls });
    }
  }
  const lm = await ogrLayer(dir, "Landmarks");
  if (lm) {
    for (const f of lm.features) {
      if (!f.geometry || f.geometry.type !== "Point") continue;
      const name = f.properties.LANAME || f.properties.FENAME;
      if (!name) continue;
      const [lon, lat] = f.geometry.coordinates;
      cities.push({ lon: round(lon), lat: round(lat), name, pop: 0 });
    }
  }
  return { roads, cities };
}

// ── Full-resolution NDJSON extraction (for the PMTiles pipeline) ──────────────
// Unlike the iso path, this keeps the RAW ogr2ogr geometry (no simplify/round to
// 3dp — tippecanoe does per-zoom simplification) so the tiles can show real
// street detail at high zoom. Streamed per-county, never accumulated in RAM.

const r6 = (n) => Math.round(n * 1e6) / 1e6; // 6dp ≈ 0.1m — lossless for TIGER
function roundGeom(g) {
  const rl = (line) => line.map(([x, y]) => [r6(x), r6(y)]);
  if (g.type === "LineString") g.coordinates = rl(g.coordinates);
  else if (g.type === "MultiLineString") g.coordinates = g.coordinates.map(rl);
  return g;
}

// CFCC road class → {tile class, tippecanoe per-feature minzoom}. EVERY road
// (CFCC "A*") is kept — the whole street network. minzoom is the level-of-detail
// lever: interstates nationwide, local streets only once you zoom into a city.
function roadClass(cfcc) {
  if (cfcc[0] !== "A") return null;
  switch (cfcc[1]) {
    case "1": return { cls: "P", minzoom: 4 }; // primary / interstate
    case "2": return { cls: "S", minzoom: 6 }; // secondary / US-state highway
    case "3": return { cls: "A", minzoom: 8 }; // arterial / connecting
    case "4": return { cls: "L", minzoom: 10 }; // local neighborhood street
    default: return { cls: "O", minzoom: 11 }; // other (ramps, 4WD, trails…)
  }
}

// One county → NDJSON strings (one GeoJSON Feature per line) for roads + places,
// plus the feature counts. Full geometry, all road classes.
async function ingestCountyRaw(dir) {
  let roads = "";
  let places = "";
  let nRoads = 0;
  let nPlaces = 0;
  const cc = await ogrLayer(dir, "CompleteChain");
  if (cc) {
    for (const f of cc.features) {
      if (!f.geometry) continue;
      const rc = roadClass(String(f.properties.CFCC || ""));
      if (!rc) continue;
      roads +=
        JSON.stringify({
          type: "Feature",
          // tippecanoe per-feature options MUST be a top-level key, not inside
          // properties — otherwise the per-class minzoom LOD is silently ignored.
          tippecanoe: { minzoom: rc.minzoom },
          properties: { cls: rc.cls },
          geometry: roundGeom(f.geometry),
        }) + "\n";
      nRoads++;
    }
  }
  const lm = await ogrLayer(dir, "Landmarks");
  if (lm) {
    for (const f of lm.features) {
      if (!f.geometry || f.geometry.type !== "Point") continue;
      const name = f.properties.LANAME || f.properties.FENAME;
      if (!name) continue;
      const [lon, lat] = f.geometry.coordinates;
      places +=
        JSON.stringify({
          type: "Feature",
          tippecanoe: { minzoom: 7 },
          properties: { name, cls: "place" },
          geometry: { type: "Point", coordinates: [r6(lon), r6(lat)] },
        }) + "\n";
      nPlaces++;
    }
  }
  return { roads, places, nRoads, nPlaces };
}

// Land context (state outlines + lakes) from the vendored detailed base so the
// vintage roads draw on a real map rather than bare water.
function landContext() {
  const basePath = fileURLToPath(new URL("../../js/apps/atlas/us.json", import.meta.url));
  const base = JSON.parse(readFileSync(basePath, "utf8"));
  return {
    states: base.states.map((s) => ({ rings: s.rings })),
    lakes: base.lakes.map((l) => ({ rings: l.rings })),
  };
}

function bboxOf(roads) {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const r of roads)
    for (const [lon, lat] of r.pts) {
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
    }
  // small margin
  const mx = (maxLon - minLon) * 0.04 || 0.2;
  const my = (maxLat - minLat) * 0.04 || 0.2;
  return [minLon - mx, minLat - my, maxLon + mx, maxLat + my];
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k, d) => {
    const i = argv.indexOf(k);
    return i !== -1 && argv[i + 1] ? argv[i + 1] : d;
  };
  const year = Number(arg("--year"));
  const streets = argv.includes("--streets");
  const statesArg = arg("--states", "");
  if (!ARCHIVES[year] || !statesArg) {
    console.error("usage: bun scripts/atlas/build-tiger-edition.mjs --year 1992|2000|2006 --states <fips,fips|all> [--streets] [--out <path>] [--ndjson <dir>]");
    process.exit(2);
  }
  // Finer tolerance for the dense legacy street geometry.
  const tol = 0.0006;
  const states = statesArg === "all" ? allStateFips() : statesArg.split(",");

  // --ndjson <dir>: emit FULL-RESOLUTION GeoJSON NDJSON (roads + places) for the
  // PMTiles pipeline instead of building the whole-country-in-one-array .iso.
  const ndjsonDir = arg("--ndjson", "");
  const roadsPath = ndjsonDir ? join(ndjsonDir, `roads-${year}.ndjson`) : "";
  const placesPath = ndjsonDir ? join(ndjsonDir, `places-${year}.ndjson`) : "";
  if (ndjsonDir) {
    mkdirSync(ndjsonDir, { recursive: true });
    writeFileSync(roadsPath, "");
    writeFileSync(placesPath, "");
  }

  const work = mkdtempSync(join(tmpdir(), `tiger-${year}-`));
  const roads = [];
  const cities = [];
  let skipped = 0;
  let done = 0;
  let totalRoads = 0;
  let totalPlaces = 0;

  // Enumerate every (state, county) up front — state listings via the NET
  // semaphore (census-gentle) — then fetch+convert each county through the pool.
  logp(`[${year}] listing ${states.length} states (net=${NET})…`);
  const tasks = [];
  let listed = 0;
  await pool(states, POOL, async (st) => {
    const counties = await countiesOf(year, st);
    for (const cty of counties) tasks.push({ st, cty });
    logp(`[${year}] state ${st}: ${counties.length} counties (${++listed}/${states.length} states)`);
  });
  const attempted = tasks.length;
  logp(`[${year}] fetching ${attempted} counties (pool=${POOL}, net=${NET})…`);

  try {
    await pool(tasks, POOL, async ({ st, cty }) => {
      const dir = await fetchCounty(year, st, cty, work);
      if (!dir) {
        skipped++;
        return;
      }
      try {
        if (ndjsonDir) {
          const r = await ingestCountyRaw(dir);
          if (r.roads) appendFileSync(roadsPath, r.roads);
          if (r.places) appendFileSync(placesPath, r.places);
          totalRoads += r.nRoads;
          totalPlaces += r.nPlaces;
        } else {
          const r = await ingestCounty(dir, { tol, streets });
          roads.push(...r.roads);
          cities.push(...r.cities);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true }); // keep disk bounded
      }
      done++;
      if (done % 150 === 0 || done === attempted)
        logp(`[${year}]   …${done}/${attempted} counties (${ndjsonDir ? totalRoads : roads.length} roads, ${skipped} skipped)`);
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
      `Too many county archives failed to download (${skipped}/${attempted}) — likely Census throttling. ` +
        `Aborting rather than publish an incomplete ${year} disc.`,
    );
  }

  if (ndjsonDir) {
    // Full-resolution NDJSON written; tippecanoe takes it from here.
    writeFileSync(
      join(ndjsonDir, `meta-${year}.json`),
      JSON.stringify({ year, counties: attempted - skipped, skipped, roads: totalRoads, places: totalPlaces, roadsPath, placesPath }, null, 2) + "\n",
    );
    logp(`[${year}] NDJSON DONE — roads:${totalRoads} places:${totalPlaces} counties:${attempted - skipped}/${attempted} (${skipped} skipped)`);
    return;
  }
  logp(`[${year}] counties: ${attempted - skipped}/${attempted} ingested (${skipped} skipped); packing ISO…`);

  const land = landContext();
  const dataset = {
    bbox: bboxOf(roads),
    states: land.states,
    lakes: land.lakes,
    roads,
    cities,
    builtFrom: `TIGER/Line ${year} (CFCC ${streets ? "A1–A4" : "A1–A3"}; states ${statesArg})`,
  };

  const files = buildAtlasDiscFiles(dataset);
  const image = buildIso({ volumeLabel: `${VOLUME_LABEL} ${year}`, files });
  const out = arg("--out", fileURLToPath(new URL(`../../data/atlas/_dist/atlas-${year}.iso`, import.meta.url)));
  mkdirSync(join(out, ".."), { recursive: true });
  writeFileSync(out, image);
  const sha256 = await sha256Hex(image);
  writeFileSync(`${out}.json`, JSON.stringify({ year, bytes: image.length, sha256, roads: roads.length, cities: cities.length }, null, 2) + "\n");
  logp(`[${year}] WROTE ${out} ${(image.length / 1048576).toFixed(1)}MB — roads:${roads.length} cities:${cities.length} sha:${sha256.slice(0, 12)}`);
}

// 50 states + DC (FIPS), skipping territories for the vintage tiers.
function allStateFips() {
  return ["01","02","04","05","06","08","09","10","11","12","13","15","16","17","18","19","20","21","22","23","24","25","26","27","28","29","30","31","32","33","34","35","36","37","38","39","40","41","42","44","45","46","47","48","49","50","51","53","54","55","56"];
}

if (import.meta.main) await main();
