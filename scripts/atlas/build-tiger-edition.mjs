// scripts/atlas/build-tiger-edition.mjs
// Builds a VINTAGE "annual edition" Atlas Data disc from legacy U.S. Census
// TIGER/Line data — the throwback shelf (Atlas USA '92 / '00 / '06). Each year
// is a separate disc package (atlas-1992 / atlas-2000 / atlas-2006) the user
// installs on demand; data-source.js picks the active edition.
//
// Pre-2007 TIGER/Line is the legacy record-type (ASCII RT/F5x) format, read via
// GDAL's OGR "TIGER" driver (still in core; also a gdal-extra-drivers plugin).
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
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

// Census FTP throttles when several parallel jobs hammer it at once (the matrix
// is serialized for this reason), and individual listings/downloads occasionally
// time out. Let curl retry transient failures (timeouts included) natively so a
// single slow response doesn't abort the whole national build.
const CURL_RETRY = ["--retry", "6", "--retry-delay", "5", "--retry-all-errors", "--retry-connrefused"];

// FIPS state code → list of its county FIPS, scraped from the year's archive.
// Throws (fails the build loudly) if the listing can't be fetched after retries
// — never silently drop a whole state.
function countiesOf(year, st) {
  const a = ARCHIVES[year];
  const url = `${a.base}/${a.stateDir(st)}/`;
  const html = execFileSync("curl", ["-sS", "--max-time", "120", ...CURL_RETRY, url], {
    encoding: "utf8",
    maxBuffer: 1 << 24,
  });
  // county zips are 5-digit FIPS, optionally tgr-prefixed, any case (.zip/.ZIP)
  const codes = new Set();
  for (const m of html.matchAll(/(?:tgr)?(\d{5})\.zip/gi)) codes.add(m[1]);
  return [...codes].sort();
}

// Download + unzip one county into a temp dir; return that dir, or null if the
// county archive genuinely doesn't exist for this vintage (404 after retries).
function fetchCounty(year, st, cty, workRoot) {
  const a = ARCHIVES[year];
  const url = a.countyUrl(a.base, st, cty);
  const dir = join(workRoot, cty);
  mkdirSync(dir, { recursive: true });
  const zip = join(dir, "c.zip");
  try {
    execFileSync("curl", ["-fsS", "--max-time", "180", ...CURL_RETRY, "-o", zip, url], { stdio: "ignore" });
    execFileSync("unzip", ["-o", "-q", zip, "-d", dir], { stdio: "ignore" });
    return dir;
  } catch {
    return null; // genuinely absent county (skip — bounded + asserted in main)
  }
}

// Convert one county dir's layer to GeoJSON via the OGR TIGER driver.
function ogrLayer(dir, layer) {
  const out = join(dir, `${layer}.json`);
  try {
    execFileSync("ogr2ogr", ["-f", "GeoJSON", "-skipfailures", out, dir, layer], { stdio: "ignore" });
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
function ingestCounty(dir, { tol, streets }) {
  const roads = [];
  const cities = [];
  const cc = ogrLayer(dir, "CompleteChain");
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
  const lm = ogrLayer(dir, "Landmarks");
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
    console.error("usage: bun scripts/atlas/build-tiger-edition.mjs --year 1992|2000|2006 --states <fips,fips|all> [--streets] [--out <path>]");
    process.exit(2);
  }
  // Finer tolerance for the dense legacy street geometry.
  const tol = 0.0006;
  const states = statesArg === "all" ? allStateFips() : statesArg.split(",");

  const work = mkdtempSync(join(tmpdir(), `tiger-${year}-`));
  const roads = [];
  const cities = [];
  let attempted = 0;
  let skipped = 0;
  try {
    for (const st of states) {
      const counties = countiesOf(year, st);
      console.log(`state ${st}: ${counties.length} counties`);
      for (const cty of counties) {
        attempted++;
        const dir = fetchCounty(year, st, cty, work);
        if (!dir) {
          skipped++;
          continue;
        }
        const r = ingestCounty(dir, { tol, streets });
        roads.push(...r.roads);
        cities.push(...r.cities);
        rmSync(dir, { recursive: true, force: true }); // keep disk bounded
      }
    }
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
  console.log(`counties: ${attempted - skipped}/${attempted} ingested (${skipped} skipped)`);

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
  console.log(`wrote ${out} ${image.length} bytes — roads:${roads.length} cities:${cities.length}`);
  console.log("sha256", sha256);
}

// 50 states + DC (FIPS), skipping territories for the vintage tiers.
function allStateFips() {
  return ["01","02","04","05","06","08","09","10","11","12","13","15","16","17","18","19","20","21","22","23","24","25","26","27","28","29","30","31","32","33","34","35","36","37","38","39","40","41","42","44","45","46","47","48","49","50","51","53","54","55","56"];
}

if (import.meta.main) await main();
