// scripts/atlas/build-tiger-edition.mjs
// Builds a vintage "annual edition" Atlas Data disc (Atlas USA '92 / '00 /
// '06) from the U.S. Census Bureau's legacy TIGER/Line record files, with
// routing data. Each year is a disc package of its own (atlas-1992 /
// atlas-2000 / atlas-2006).
//
// No GDAL: the record files are read by our own reader
// (scripts/atlas/tiger/reader.ts) and assembled per county (county.ts; 1992
// is shifted from NAD27 to NAD83, datum.ts). Tools on PATH: `curl`, `unzip`,
// `tippecanoe` (the drawing tiles) and `xorriso` (the ISO).
//
// The data stages live in scripts/atlas/tiger/disc.ts and buckets.ts and run
// in bounded memory (external buckets on disk; see disc.ts). This script
// lists and fetches the counties, feeds them in, runs tippecanoe and packs
// the ISO:
//
//   /meta.json              gzip JSON: format "pmtiles", routing 1, datum NAD83, tiger {…}
//   /roads.pmtiles          drawing tiles: "roads" ({cls} by draw class) and "places"
//   /routing/graph.bin      the long-distance graph (apps/atlas/tiger/format.ts)
//   /routing/graph-geom.bin its edges' lines
//   /routing/local.bin      every routable chain by 0.05° tile
//   /address/<ss>.bin       address shards, one per state
//   /places.json.gz         towns, counties and ZIPs
//   /find/highways.json.gz  Find's highway rows
//
// Beside the ISO, `<out>.json` records the year, size, sha256, each part's
// bytes, the counties' stats totals and the peak resident memory.
//
//   bun scripts/atlas/build-tiger-edition.mjs --year 1992 --states 09 \
//     [--out data/atlas/_dist/atlas-1992.iso] [--max-zoom 14] [--keep-work] \
//     [--cache <dir>] [--work <dir>]
//
//   --states all     every state and DC (≈3,200 counties; the CI path)
//   --max-zoom N     the drawing tiles' deepest zoom (default 14)
//   --cache <dir>    keep downloaded zips at <dir>/<year>/<ss>/ and reuse them
//                    (the layout measure.mjs uses)
//   --keep-work      leave the intermediate files (NDJSON, buckets, spools)
//
// Strict: a county the archive lists but that cannot be fetched, a missing
// required record file (RT1; RTC in 2000/2006; the state's NAM in 1992,
// checked for every state before any county is fetched) or a malformed
// record fails the build. A chain with an unknown CFCC is left out, and
// every such code is listed and recorded in `<iso>.json`. Nothing is
// skipped silently. Progress lines go to stdout and,
// synchronously, to the file named by ATLAS_PROGRESS (with resident memory
// every 150 counties). Never uploads anything.

// @ts-nocheck — build-time CLI (curl / unzip / tippecanoe / xorriso shell-outs); the
// typed stages it drives are in scripts/atlas/tiger/ (tsconfig.atlas-tiger.json).
import { VOLUME_LABEL } from "../build-atlas-data-iso.mjs";
import { buildIsoFromDir } from "../../sdk/system/files/internal/iso-builder.ts";
import { TILE_DEG } from "../../apps/atlas/tiger/format.ts";
import { BUCKET_DEG } from "./tiger/buckets.ts";
import { TigerDiscBuild, discMeta, gzip, peakRssMb, sampleRss } from "./tiger/disc.ts";
import { recordFileName } from "./tiger/reader.ts";
import { ALL_STATES, stateAbbr, stateName } from "./tiger/states.ts";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchChecked, listCounties, retryUrl } from "./tiger/retry.ts";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

// Counties in flight, and concurrent connections to the Census archive (it
// throttles a single IP on sustained volume).
const POOL = Number(process.env.ATLAS_POOL || 6);
const NET = Number(process.env.ATLAS_NET || 3);
const LOG_EVERY = 150;

async function pool(items, limit, worker) {
  let next = 0;
  async function run() {
    while (next < items.length) await worker(items[next++]);
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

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

// Progress written synchronously to ATLAS_PROGRESS: bun block-buffers stdout
// to a pipe, so a file append is the only live signal during a long build.
const progressFile = process.env.ATLAS_PROGRESS;
function logp(msg) {
  console.log(msg);
  if (progressFile) appendFileSync(progressFile, msg + "\n");
}
const mb = (n) => `${Math.round(n / 1048576)} MB`;

// The archives per year:
//   1992 → TIGER1992/<ss>/<ssccc>.zip, plus <ss>/OtherFiles.zip (TGR92S<ss>.NAM)
//   2000 → tiger2k/<abbr>/tgr<ssccc>.zip
//   2006 → tiger2006se/<ABBR>/TGR<ssccc>.ZIP
const ARCHIVES = {
  1992: {
    dir: (st) => `https://www2.census.gov/geo/tiger/TIGER1992/${st}/`,
    county: (st, c) => `https://www2.census.gov/geo/tiger/TIGER1992/${st}/${c}.zip`,
  },
  2000: {
    dir: (st) => `https://www2.census.gov/geo/tiger/tiger2k/${stateAbbr(st).toLowerCase()}/`,
    county: (st, c) =>
      `https://www2.census.gov/geo/tiger/tiger2k/${stateAbbr(st).toLowerCase()}/tgr${c}.zip`,
  },
  2006: {
    dir: (st) => `https://www2.census.gov/geo/tiger/tiger2006se/${stateAbbr(st)}/`,
    county: (st, c) => `https://www2.census.gov/geo/tiger/tiger2006se/${stateAbbr(st)}/TGR${c}.ZIP`,
  },
};

const TYPES = {
  1992: ["1", "2", "4", "5", "6", "7"],
  2000: ["1", "2", "4", "5", "6", "7", "C"],
  2006: ["1", "2", "4", "5", "6", "7", "C"],
};

// Retry the throttle symptoms (timeouts, 5xx, 429, refused); a county the
// listing names that still cannot be fetched fails the build.
const CURL = [
  "-fsS",
  "--max-time",
  "120",
  "--retry",
  "12",
  "--retry-delay",
  "4",
  "--retry-connrefused",
];

/** Every county of a state the archive lists (5-digit FIPS); retries a soft-empty answer. */
async function countiesOf(year, st) {
  const url = ARCHIVES[year].dir(st);
  return listCounties(
    async (attempt) =>
      (
        await net(() =>
          execFileP("curl", [...CURL, retryUrl(url, attempt)], { maxBuffer: 1 << 24 }),
        )
      ).stdout,
    st,
    `${year} ${st} at ${url}`,
    { onRetry: retryLog(`${year} ${st} listing`) },
  );
}

const retryLog = (what) => (attempt, wait, e) =>
  logp(
    `retry: ${what} attempt ${attempt} failed (${e.message.slice(0, 200)}); waiting ${wait / 1000}s`,
  );

/** A file fetched once into `dir` (the cache or the work directory). */
async function fetchTo(url, file) {
  if (existsSync(file)) return file;
  mkdirSync(dirname(file), { recursive: true });
  await net(() => execFileP("curl", [...CURL, "-o", `${file}.part`, url]));
  renameSync(`${file}.part`, file);
  return file;
}

/** One zip member as latin-1 text, or undefined when the zip has none (unzip exit 11). */
async function member(zip, name) {
  try {
    const { stdout } = await execFileP("unzip", ["-p", "-C", zip, name], {
      encoding: "latin1",
      maxBuffer: 1 << 30,
    });
    return stdout.length ? stdout : undefined;
  } catch (e) {
    if (e.code === 11) return undefined;
    throw new Error(`unzip ${zip} ${name}: ${e.message}`);
  }
}

/** A value with every object's keys sorted, so `<iso>.json` does not depend on county order. */
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sortKeys(v[k])]),
    );
  return v;
}

function sha256File(path) {
  const h = createHash("sha256");
  const fd = openSync(path, "r");
  const buf = new Uint8Array(1 << 22);
  try {
    for (let pos = 0; ; ) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
      pos += n;
    }
  } finally {
    closeSync(fd);
  }
  return h.digest("hex");
}

// Level of detail: the zoom each draw class first appears at — interstates
// nationwide, local streets once you are in a town. A tippecanoe per-zoom
// feature filter (-j), not a per-feature `tippecanoe.minzoom` (that member
// collapses dense tiles to a single feature).
const ROAD_MINZOOM = { P: 4, S: 6, A: 8, L: 10, O: 11 };
const PLACE_MINZOOM = 7;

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

// Tile the NDJSON into roads.pmtiles. The layers must be named "roads" and
// "places" (tiled-source.ts reads them by name). --drop-rate=1 and no
// feature/size limits: everything the filter keeps at a zoom stays; per-zoom
// line simplification still applies. tippecanoe writes its command line and
// the output's name into the archive's metadata, so it runs inside `work`
// with paths relative to it and a fixed name: the same data gives the same
// bytes wherever the work directory is.
async function tippecanoe({ work, roads, places, out, maxZoom, name }) {
  const rel = (p) => {
    if (!p.startsWith(work + "/")) throw new Error(`${p} is not under ${work}`);
    return p.slice(work.length + 1);
  };
  mkdirSync(join(work, "tippecanoe"), { recursive: true });
  const args = [
    "-o",
    rel(out),
    "-t",
    "tippecanoe",
    "-n",
    name,
    "-N",
    name,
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
    "--quiet",
    "-L",
    `roads:${rel(roads)}`,
  ];
  // tippecanoe refuses an empty layer file.
  if (statSync(places).size > 0) args.push("-L", `places:${rel(places)}`);
  await execFileP("tippecanoe", args, { cwd: work, maxBuffer: 1 << 28 });
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k, d) => {
    const i = argv.indexOf(k);
    return i !== -1 && argv[i + 1] ? argv[i + 1] : d;
  };
  const year = Number(arg("--year"));
  const statesArg = arg("--states", "");
  if (!ARCHIVES[year] || !statesArg) {
    console.error(
      "usage: bun scripts/atlas/build-tiger-edition.mjs --year 1992|2000|2006 --states <fips,fips|all> [--out <path>] [--max-zoom 14] [--keep-work] [--cache <dir>] [--work <dir>]",
    );
    process.exit(2);
  }
  const states = statesArg === "all" ? [...ALL_STATES] : statesArg.split(",");
  for (const st of states) stateName(st); // throws on a code that is not a state
  const maxZoom = Number(arg("--max-zoom", "14"));
  const keepWork = argv.includes("--keep-work");
  const cache = arg("--cache", "");
  const out = arg(
    "--out",
    fileURLToPath(new URL(`../../data/atlas/_dist/atlas-${year}.iso`, import.meta.url)),
  );
  const work = resolve(arg("--work", "") || mkdtempSync(join(tmpdir(), `tiger-${year}-`)));
  const zipDir = (st) => (cache ? join(cache, String(year), st) : join(work, "zips", st));
  logp(`[${year}] work ${work}; states ${states.join(",")}; pool ${POOL}, net ${NET}`);

  // List every county, and for 1992 read every state's NAM, before any county.
  const tasks = [];
  const nam = {};
  await pool(states, POOL, async (st) => {
    if (year === 1992) {
      await fetchChecked(
        (attempt) =>
          fetchTo(
            retryUrl(`https://www2.census.gov/geo/tiger/TIGER1992/${st}/OtherFiles.zip`, attempt),
            join(zipDir(st), "OtherFiles.zip"),
          ),
        async (z) => {
          nam[st] = await member(z, `TGR92S${st}.NAM`);
          if (nam[st] === undefined) throw new Error(`OtherFiles.zip has no TGR92S${st}.NAM`);
        },
        (z) => rmSync(z, { force: true }),
        { tries: 6, onRetry: retryLog(`1992 ${st} OtherFiles.zip`) },
      ).catch((e) => {
        throw new Error(`1992 ${st}: ${e.message}`);
      });
    }
    const counties = await countiesOf(year, st);
    for (const c of counties) tasks.push({ st, c });
    logp(`[${year}] state ${st}: ${counties.length} counties`);
  });
  tasks.sort((a, b) => (a.c < b.c ? -1 : 1));

  const tileDeg = TILE_DEG;
  const build = new TigerDiscBuild({
    year,
    work: join(work, "stages"),
    bucketDeg: BUCKET_DEG,
    tileDeg,
  });
  let done = 0;
  await pool(tasks, POOL, async ({ st, c }) => {
    // A rejection page or a truncated body (HTTP 200) is no zip with an RT1:
    // drop it and fetch again past the edge cache. A county still without
    // one after the tries fails the build here, naming it.
    const rt1 = recordFileName("1", year, st, c.slice(2));
    const zip = await fetchChecked(
      (attempt) =>
        fetchTo(retryUrl(ARCHIVES[year].county(st, c), attempt), join(zipDir(st), `${c}.zip`)),
      async (z) => {
        if ((await member(z, rt1)) === undefined) throw new Error(`zip has no ${rt1}`);
      },
      (z) => rmSync(z, { force: true }),
      { tries: 6, onRetry: retryLog(`${year} ${c} zip`) },
    ).catch((e) => {
      throw new Error(`${year} ${c}: no readable ${rt1} after 6 tries: ${e.message}`);
    });
    const files = {};
    for (const t of TYPES[year]) {
      const text = await member(zip, recordFileName(t, year, st, c.slice(2)));
      if (text !== undefined) files[t] = text;
      else if (t !== "1" && t !== "C")
        logp(`[${year}]   ${c}: no ${recordFileName(t, year, st, c.slice(2))} (0 records)`);
    }
    if (year === 1992) files.NAM = nam[st];
    build.addCounty(st, c.slice(2), files);
    if (!cache) rmSync(zip, { force: true });
    if (++done % LOG_EVERY === 0 || done === tasks.length)
      logp(`[${year}]   ${done}/${tasks.length} counties; rss ${mb(sampleRss())}`);
  });
  const unknownCfcc = build.endCounties();
  for (const [code, n] of Object.entries(unknownCfcc))
    logp(`[${year}] unknown CFCC ${code}: ${n} chains left out`);

  const disc = join(work, "disc");
  rmSync(disc, { recursive: true, force: true });
  mkdirSync(disc, { recursive: true });
  logp(`[${year}] routing data…`);
  const routing = build.buildRouting(disc, states, logp);
  logp(
    `[${year}] routing: ${routing.tiles} tiles, local.bin ${mb(routing.parts.local)}, graph.bin ${mb(routing.parts.graph)}, address ${mb(routing.parts.address)}; rss ${mb(sampleRss())}`,
  );
  for (const [st, n] of Object.entries(routing.addressDropped))
    logp(`[${year}]   ${n} address entries in state ${st} left out (not on this disc)`);

  logp(`[${year}] tippecanoe (max zoom ${maxZoom})…`);
  const draw = build.drawingInputs();
  await tippecanoe({
    work,
    ...draw,
    out: join(disc, "roads.pmtiles"),
    maxZoom,
    name: `${VOLUME_LABEL} ${year}`,
  });

  const volumeLabel = `${VOLUME_LABEL} ${year}`;
  const meta = discMeta({
    year,
    volumeLabel,
    bbox: build.bbox,
    builtFrom: `TIGER/Line ${year}, states ${statesArg} (our reader; NAD83)`,
    states,
    tileDeg,
  });
  writeFileSync(join(disc, "meta.json"), gzip(new TextEncoder().encode(JSON.stringify(meta))));

  mkdirSync(dirname(out), { recursive: true });
  buildIsoFromDir({ volumeLabel, dir: disc, out });
  const bytes = statSync(out).size;
  const sha256 = sha256File(out);
  const record = {
    year,
    bytes,
    sha256,
    parts: {
      pmtiles: statSync(join(disc, "roads.pmtiles")).size,
      graph: routing.parts.graph,
      graphGeom: routing.parts.graphGeom,
      local: routing.parts.local,
      address: routing.parts.address,
      places: routing.parts.places,
      highways: routing.parts.highways,
    },
    counts: sortKeys({
      counties: tasks.length,
      ...build.totals,
      routableChains: routing.buckets.chains,
      duplicatesMerged: routing.buckets.duplicates,
      provisionalMerged: routing.buckets.provisionalMerged,
      unknownCfcc,
      mergeResolved: routing.buckets.mergeResolved,
      graphNodes: routing.graph.nodes,
      graphEdges: routing.graph.edges,
      tiles: routing.tiles,
      addressEntries: routing.addressEntries,
      addressDropped: routing.addressDropped,
      highways: routing.highways,
    }),
    peakRssMb: peakRssMb(),
  };
  writeFileSync(`${out}.json`, JSON.stringify(record, null, 2) + "\n");
  logp(`[${year}] WROTE ${out} ${mb(bytes)} sha256 ${sha256}; peak rss ${record.peakRssMb} MB`);
  if (keepWork) logp(`[${year}] kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}

if (import.meta.main) await main();
