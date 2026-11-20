// scripts/atlas/build-tiger-edition.mjs
// Builds a vintage "annual edition" Atlas Data disc (Atlas USA '92, '99,
// '00, '02, '03, '05 and '06) from the U.S. Census Bureau's legacy
// TIGER/Line record files, with routing data. Each year is a disc package of
// its own (atlas-<year>).
//
// No GDAL: the record files are read by our own reader
// (scripts/atlas/tiger/reader.ts) and assembled per county (county.ts; 1992
// is shifted from NAD27 to NAD83, datum.ts). Tools on PATH: `curl`, `unzip`,
// `xorriso` (the ISO) and, for `--format pmtiles` only, `tippecanoe` (the
// drawing tiles).
//
// The data stages live in scripts/atlas/tiger/disc.ts, buckets.ts and
// street-pass.ts and run in bounded memory (external buckets on disk; see
// disc.ts). This script lists and fetches the counties, feeds them in,
// (pmtiles only) runs tippecanoe and packs the ISO.
//
// `--format street` (the default) is the compact layout
// (docs/superpowers/specs/2026-11-18-atlas-compact-disc-design.md):
//
//   /meta.json              gzip JSON: format "street", routing 1, datum NAD83,
//                           tiger {year, tileDeg, bucketDeg, q, …, classes}
//   /streets.bin            every road chain by 0.05° home tile, names per 0.5° bucket
//   /routing/graph.bin      the long-distance graph, v3 ("ATG3")
//   /routing/lines.bin      its edges' lines at two levels ("ATN1")
//   /address/<ss>.bin       address shards, v3 ("ATA3")
//   /places.json.gz         towns, counties, ZIPs and the RT7 landmarks
//   /find/highways.json.gz  Find's highway rows
//
// `--format pmtiles` is the layout today's app reads, kept byte-identical
// until every edition is republished:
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
// Beside the ISO, `<out>.json` records the year, where the archives came
// from (`source`: census, uchicago or dir), size, sha256, each part's bytes,
// the counties' stats totals and the peak resident memory. A `--source
// uchicago` build also writes `<out>.sources.json`, every archive it read
// (path, bytes, sha256, where it came from), for tiger/build-oracle.mjs.
//
//   bun scripts/atlas/build-tiger-edition.mjs \
//     --year 1992|1999|2000|2002|2003|2005|2006 --states 09 \
//     [--format street|pmtiles] [--out data/atlas/_dist/atlas-1992.iso] \
//     [--max-zoom 14] [--keep-work] [--cache <dir>] [--work <dir>]
//
//   --states all     every state and DC (≈3,200 counties; the CI path)
//   --format F       street (the default) or pmtiles
//   --max-zoom N     pmtiles only: the drawing tiles' deepest zoom (default
//                    14); refused with --format street (the store has no zooms)
//   --source census|uchicago|dir:<path>
//                    where the county archives come from: the Census archive
//                    (the default), its UChicago R2 mirror (the vintage
//                    workflow's default; a state listing or file UChicago
//                    fails after its retries comes from Census, a file then
//                    from the Wayback Machine, and after 3 such failures in
//                    a row the rest come from Census; `<iso>.json` counts
//                    the files in `sources`; no Census oracle during the
//                    build — tiger/build-oracle.mjs runs one over
//                    `<out>.sources.json` before a publish), or a local
//                    source mirror filled by
//                    tiger/mirror.mjs (on this Mac
//                    dir:~/Library/Caches/pc/tiger-sources for 1992/2000/2006
//                    and the NAS for the other years), every file checked
//                    against its manifest. A mirror year with a recorded
//                    Census mismatch, or with UChicago files none of which
//                    Census has checked, is refused (sources.ts
//                    `oracleRefusal`) before any county is read.
//   --mirror <root>  the same as --source dir:<root>
//
// 1992, 2000 and 2006 build their county archive paths (sources.ts
// `ARCHIVES`); 1999, 2002, 2003 and 2005 take them from the listing (or the
// mirror's manifest).
//   --cache <dir>    keep downloaded zips at <dir>/<year>/<ss>/ and reuse them
//   --keep-work      leave the intermediate files (NDJSON, buckets, spools)
//   --any-tippecanoe pmtiles only: build with a tippecanoe other than the
//                    pinned one (scripts/atlas/tippecanoe.ref); its digest
//                    will differ (accepted and unused with --format street)
//
// Strict: a county the archive lists but that cannot be fetched, a missing
// required record file (RT1; RTC from 1999 on; the state's NAM in 1992,
// checked for every state before any county is fetched) or a malformed
// record fails the build. A chain with an unknown CFCC is left out, and
// every such code is listed and recorded in `<iso>.json`. Nothing is
// skipped silently. Progress lines go to stdout and,
// synchronously, to the file named by ATLAS_PROGRESS (with resident memory
// every 150 counties). Never uploads anything.

// A build-time CLI (curl / unzip / tippecanoe / xorriso shell-outs); the
// typed stages it drives are in scripts/atlas/tiger/ (tsconfig.atlas-tiger.json).
/** @import {RecordType, Vintage} from "./tiger/reader.ts" */
/** @import {Source} from "./tiger/sources.ts" */
import { VOLUME_LABEL } from "../build-atlas-data-iso.mjs";
import { buildIsoFromDir } from "../lib/iso-builder.ts";
import { PLACE_MINZOOM, ROAD_MINZOOM } from "../../apps/atlas/tiger/draw-zoom.ts";
import { TILE_DEG } from "../../apps/atlas/tiger/format.ts";
import { BUCKET_DEG } from "./tiger/buckets.ts";
import { archiveGap } from "./tiger/expected-counties.ts";
import { TigerDiscBuild, cpuMs, discMeta, gzip, peakRssMb, sampleRss } from "./tiger/disc.ts";
import { memProbe } from "./tiger/mem-debug.ts";
import { RELEASE_TYPES } from "./tiger/layouts.ts";
import { recordFileName } from "./tiger/reader.ts";
import { ALL_STATES, stateName } from "./tiger/states.ts";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  member,
  openArchive,
  openUchicagoFirst,
  run,
  semaphore,
  setStageClock,
  sha256File,
} from "./tiger/archive.mjs";
import { isRtYear, namArchive, oracleRefusal, sourceFromArgs } from "./tiger/sources.ts";

// Counties in flight, and concurrent connections to the Census archive (it
// throttles a single IP on sustained volume).
const POOL = Number(process.env.ATLAS_POOL || 6);
const NET = Number(process.env.ATLAS_NET || 3);
const LOG_EVERY = 150;

/** Runs `worker` over `items`, at most `limit` at a time.
 * @template T
 * @param {readonly T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<void>} worker */
async function pool(items, limit, worker) {
  let next = 0;
  async function run() {
    while (next < items.length) {
      const item = items[next++];
      if (item !== undefined) await worker(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

const net = semaphore(NET);

// Progress written synchronously to ATLAS_PROGRESS: bun block-buffers stdout
// to a pipe, so a file append is the only live signal during a long build.
const progressFile = process.env.ATLAS_PROGRESS;
/** @param {string} msg */
function logp(msg) {
  console.log(msg);
  if (progressFile) appendFileSync(progressFile, msg + "\n");
}
/** @param {number} n */
const mb = (n) =>
  n < 1048576 ? `${String(Math.round(n / 1024))} KB` : `${String(Math.round(n / 1048576))} MB`;

/**
 * The record types read from each county's zip: the release's types, less
 * 1992's NAM, which is one file per state (read from OtherFiles.zip).
 * @param {Vintage} year
 * @returns {RecordType[]} */
function countyTypes(year) {
  const types = RELEASE_TYPES[year];
  if (!types) throw new Error(`TIGER/Line ${String(year)} has no transcribed layouts`);
  return types.filter((t) => t !== "NAM");
}

/** A value with every object's keys sorted, so `<iso>.json` does not depend on county order.
 * @param {unknown} v
 * @returns {unknown} */
function sortKeys(v) {
  if (Array.isArray(v)) return v.map((/** @type {unknown} */ x) => sortKeys(x));
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, sortKeys(x)]),
    );
  return v;
}

// Level of detail: the zoom each draw class first appears at — interstates
// nationwide, local streets once you are in a town. A tippecanoe per-zoom
// feature filter (-j), not a per-feature `tippecanoe.minzoom` (that member
// collapses dense tiles to a single feature).
// The table is apps/atlas/tiger/draw-zoom.ts, shared with the street store.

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
/** The pinned tippecanoe: `<version> <commit>` in scripts/atlas/tippecanoe.ref. */
const TIPPECANOE_PIN = (() => {
  const [version, commit] = readFileSync(new URL("./tippecanoe.ref", import.meta.url), "utf8")
    .trim()
    .split(/\s+/);
  return { version, commit };
})();

/** @param {string} cmd
 * @param {string[]} args */
function toolOutput(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return `${r.stdout}${r.stderr}`;
}

/** The installed xorriso's version ("1.5.8.pl02"), for `<iso>.json`. */
const xorrisoVersion = () =>
  /xorriso (\S+)/.exec(toolOutput("xorriso", ["-version"]))?.[1] ?? "missing";

/** The installed tippecanoe's and xorriso's versions ("2.79.0", "1.5.8.pl02"), for `<iso>.json`. */
function toolVersions() {
  return {
    tippecanoe: /v?(\d+\.\d+\.\d+)/.exec(toolOutput("tippecanoe", ["--version"]))?.[1] ?? "missing",
    xorriso: xorrisoVersion(),
  };
}

/** @param {{work: string, roads: string, places: string, out: string, maxZoom: number, name: string}} opts */
async function tippecanoe({ work, roads, places, out, maxZoom, name }) {
  /** @param {string} p */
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
  await run("tippecanoe", "tippecanoe", args, { cwd: work });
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
    const i = flagAt(k);
    return i !== -1 && argv[i + 1] ? argv[i + 1] : d;
  }
  /** Where flag `k` is in argv (-1 when absent): `arg` reads its value from here.
   * @param {string} k */
  function flagAt(k) {
    return argv.indexOf(k);
  }
  const year = Number(arg("--year"));
  const statesArg = arg("--states", "");
  /** @type {Source} */
  let source;
  try {
    source = sourceFromArgs({ source: arg("--source"), mirror: arg("--mirror") }, homedir());
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
  const format = arg("--format", "street");
  // Shapefile years (2010, 2020) mirror but do not build yet.
  if (!isRtYear(year) || !statesArg || (format !== "street" && format !== "pmtiles")) {
    console.error(
      "usage: bun scripts/atlas/build-tiger-edition.mjs --year 1992|1999|2000|2002|2003|2005|2006 --states <fips,fips|all> [--format street|pmtiles] [--source census|uchicago|dir:<path> | --mirror <root>] [--out <path>] [--max-zoom 14 (pmtiles)] [--keep-work] [--cache <dir>] [--work <dir>]",
    );
    process.exit(2);
  }
  const street = format === "street";
  if (street && flagAt("--max-zoom") !== -1) {
    console.error("--max-zoom applies to --format pmtiles only: the street store has no zooms");
    process.exit(2);
  }
  /** @type {{tippecanoe?: string, xorriso: string}} */
  let tools;
  if (street) tools = { xorriso: xorrisoVersion() };
  else {
    // The drawing tiles are tippecanoe's bytes, so a disc's sha256 is only
    // reproducible with the pinned tippecanoe (scripts/atlas/tippecanoe.ref:
    // the version, and the felt/tippecanoe commit CI builds). Checked before
    // any county is read; --any-tippecanoe builds with another (recorded).
    const v = toolVersions();
    tools = v;
    if (v.tippecanoe !== TIPPECANOE_PIN.version && !argv.includes("--any-tippecanoe")) {
      console.error(
        `tippecanoe ${v.tippecanoe} is not the pinned ${TIPPECANOE_PIN.version ?? "?"} (scripts/atlas/tippecanoe.ref); install it, or pass --any-tippecanoe (the disc's digest will differ)`,
      );
      process.exit(2);
    }
  }
  const states = statesArg === "all" ? [...ALL_STATES] : statesArg.split(",");
  for (const st of states) stateName(st); // throws on a code that is not a state
  const maxZoom = Number(arg("--max-zoom", "14"));
  const keepWork = argv.includes("--keep-work");
  const cache = arg("--cache", "");
  const out = arg(
    "--out",
    fileURLToPath(new URL(`../../data/atlas/_dist/atlas-${String(year)}.iso`, import.meta.url)),
  );
  // UChicago first: a file r2.dev cannot serve comes from Census, then the
  // Wayback Machine, so one failure does not end a national build.
  const ucFirst = source.kind === "uchicago" ? openUchicagoFirst({ year, net, log: logp }) : null;
  const archive = ucFirst ?? openArchive({ source, year, net, log: logp });
  // A mirror year whose Census oracle found a difference, or never checked
  // any of its UChicago files, is not built from (the oracle record mirror.mjs keeps).
  const manifest = archive.manifest();
  const refusal = manifest && oracleRefusal(manifest);
  if (refusal) {
    console.error(`refusing to build: ${refusal}`);
    process.exit(1);
  }
  const work = resolve(arg("--work", "") || mkdtempSync(join(tmpdir(), `tiger-${String(year)}-`)));
  // A failed build leaves no work directory behind (or says where it kept
  // it) and no partial disc: see the guard at the bottom of this file.
  // The disc and its records are removed only once this run has begun
  // writing them: an earlier failure leaves a previous build's disc alone.
  let writingOut = false;
  cleanUpFailure = () => {
    if (writingOut)
      for (const p of [out, `${out}.json`, `${out}.sources.json`]) rmSync(p, { force: true });
    if (keepWork) console.error(`[${String(year)}] build failed; kept ${work}`);
    else {
      rmSync(work, { recursive: true, force: true });
      console.error(`[${String(year)}] build failed; removed ${work}`);
    }
  };
  /** @param {string} st */
  const zipDir = (st) => (cache ? join(cache, String(year), st) : join(work, "zips", st));
  const sourceName = source.kind === "dir" ? `dir:${source.path}` : source.kind;
  logp(
    `[${String(year)}] work ${work}; format ${format}; states ${states.join(",")}; source ${sourceName}; pool ${String(POOL)}, net ${String(NET)}`,
  );

  const tileDeg = TILE_DEG;
  const build = new TigerDiscBuild({
    year,
    work: join(work, "stages"),
    bucketDeg: BUCKET_DEG,
    tileDeg,
    keepStages: keepWork,
    drawing: !street,
  });
  // Per-stage wall/CPU/peak RSS (<iso>.json's `stages`); children report theirs too.
  const clock = build.clock;
  setStageClock(clock);
  /** @template T
   * @param {string} name
   * @param {() => T | Promise<T>} fn
   * @returns {Promise<T>} */
  const elapsed = async (name, fn) => {
    const w = performance.now();
    const c = cpuMs();
    const r = await fn();
    clock.add(`${name} (elapsed)`, performance.now() - w, cpuMs() - c);
    return r;
  };

  // List every county, and for 1992 read every state's NAM, before any county.
  /** @type {{st: string, c: string}[]} */
  const tasks = [];
  /** @type {Partial<Record<string, string>>} */
  const nam = {};
  await elapsed("listing", () =>
    pool(states, POOL, async (st) => {
      if (year === 1992)
        await archive
          .get(namArchive(st), join(zipDir(st), "OtherFiles.zip"), async (z) => {
            nam[st] = await member(z, `TGR92S${st}.NAM`);
            if (nam[st] === undefined) throw new Error(`OtherFiles.zip has no TGR92S${st}.NAM`);
          })
          .catch((/** @type {unknown} */ e) => {
            throw new Error(`1992 ${st}: ${e instanceof Error ? e.message : String(e)}`);
          });
      const counties = await archive.counties(st);
      for (const c of counties) tasks.push({ st, c });
      logp(`[${String(year)}] state ${st}: ${String(counties.length)} counties`);
    }),
  );
  tasks.sort((a, b) => (a.c < b.c ? -1 : 1));

  let done = 0;
  await elapsed("county pass", () =>
    pool(tasks, POOL, async ({ st, c }) => {
      // A rejection page or a truncated body (HTTP 200) is no zip with an RT1:
      // drop it and fetch again past the edge cache. A county still without
      // one after the tries fails the build here, naming it.
      const rt1 = recordFileName("1", year, st, c.slice(2));
      const zip = await archive.get(
        archive.path(st, c),
        join(zipDir(st), `${c}.zip`),
        async (z) => {
          if ((await member(z, rt1)) === undefined) throw new Error(`zip has no ${rt1}`);
        },
      );
      /** @type {Partial<Record<RecordType, string>>} */
      const files = {};
      for (const t of countyTypes(year)) {
        const text = await member(zip, recordFileName(t, year, st, c.slice(2)));
        if (text !== undefined) files[t] = text;
        else if (t !== "1" && t !== "C")
          logp(
            `[${String(year)}]   ${c}: no ${recordFileName(t, year, st, c.slice(2))} (0 records)`,
          );
      }
      if (year === 1992) files.NAM = nam[st] ?? "";
      build.addCounty(st, c.slice(2), files);
      if (!cache && !archive.inPlace) rmSync(zip, { force: true });
      if (++done % LOG_EVERY === 0 || done === tasks.length)
        logp(
          `[${String(year)}]   ${String(done)}/${String(tasks.length)} counties; rss ${mb(sampleRss())}`,
        );
    }),
  );
  const unknownCfcc = build.endCounties();
  for (const [code, n] of Object.entries(unknownCfcc))
    logp(`[${String(year)}] unknown CFCC ${code}: ${String(n)} chains left out`);

  const disc = join(work, "disc");
  rmSync(disc, { recursive: true, force: true });
  mkdirSync(disc, { recursive: true });
  const volumeLabel = `${VOLUME_LABEL} ${String(year)}`;
  const builtFrom = `TIGER/Line ${String(year)}, states ${statesArg} (our reader; NAD83)`;
  /** What differs between the formats in `<iso>.json`. */
  let made;
  if (street) {
    logp(`[${String(year)}] street data…`);
    const r = await elapsed("street data", () => build.buildStreets(disc, states, logp));
    logp(
      `[${String(year)}] streets: ${String(r.pass.tiles)} tiles, streets.bin ${mb(r.parts.streets)} (names ${mb(r.parts.streetsNames)}), graph.bin ${mb(r.parts.graph)}, lines.bin ${mb(r.parts.lines)}, address ${mb(r.parts.address)}; rss ${mb(sampleRss())}`,
    );
    for (const [st, n] of Object.entries(r.addressDropped))
      logp(
        `[${String(year)}]   ${String(n)} address entries in state ${st} left out (not on this disc)`,
      );
    const meta = discMeta({
      format: "street",
      year,
      volumeLabel,
      bbox: build.bbox,
      builtFrom,
      states,
      classes: r.classes,
    });
    writeFileSync(join(disc, "meta.json"), gzip(new TextEncoder().encode(JSON.stringify(meta))));
    made = {
      parts: r.parts,
      classDisagree: r.pass.merge.classDisagree,
      counts: {
        routableChains: r.pass.chains - r.pass.drawnOnly,
        drawnOnlyChains: r.pass.drawnOnly,
        duplicatesMerged: r.pass.merge.duplicates,
        provisionalMerged: r.pass.merge.provisionalMerged,
        mergeResolved: r.pass.merge.mergeResolved,
        graphNodes: r.graph.nodes,
        graphEdges: r.graph.edges,
        streetTiles: r.pass.tiles,
        nudges: r.pass.nudges,
        visitors: r.pass.visitors,
        interiorNodePoints: r.pass.interiorNodePoints,
        addressEntries: r.addressEntries,
        addressDropped: r.addressDropped,
        highways: r.highways,
      },
    };
  } else {
    logp(`[${String(year)}] routing data…`);
    const routing = await elapsed("routing data", () => build.buildRouting(disc, states, logp));
    logp(
      `[${String(year)}] routing: ${String(routing.tiles)} tiles, local.bin ${mb(routing.parts.local)}, graph.bin ${mb(routing.parts.graph)}, address ${mb(routing.parts.address)}; rss ${mb(sampleRss())}`,
    );
    for (const [st, n] of Object.entries(routing.addressDropped))
      logp(
        `[${String(year)}]   ${String(n)} address entries in state ${st} left out (not on this disc)`,
      );

    logp(`[${String(year)}] tippecanoe (max zoom ${String(maxZoom)})…`);
    const draw = clock.time("drawing NDJSON join", () => build.drawingInputs());
    await tippecanoe({
      work,
      ...draw,
      out: join(disc, "roads.pmtiles"),
      maxZoom,
      name: `${VOLUME_LABEL} ${String(year)}`,
    });

    const meta = discMeta({
      format: "pmtiles",
      year,
      volumeLabel,
      bbox: build.bbox,
      builtFrom,
      states,
      tileDeg,
    });
    writeFileSync(join(disc, "meta.json"), gzip(new TextEncoder().encode(JSON.stringify(meta))));
    made = {
      parts: {
        pmtiles: statSync(join(disc, "roads.pmtiles")).size,
        graph: routing.parts.graph,
        graphGeom: routing.parts.graphGeom,
        local: routing.parts.local,
        address: routing.parts.address,
        places: routing.parts.places,
        highways: routing.parts.highways,
      },
      classDisagree: routing.buckets.classDisagree,
      counts: {
        routableChains: routing.buckets.chains,
        duplicatesMerged: routing.buckets.duplicates,
        provisionalMerged: routing.buckets.provisionalMerged,
        mergeResolved: routing.buckets.mergeResolved,
        graphNodes: routing.graph.nodes,
        graphEdges: routing.graph.edges,
        tiles: routing.tiles,
        addressEntries: routing.addressEntries,
        addressDropped: routing.addressDropped,
        highways: routing.highways,
      },
    };
  }

  mkdirSync(dirname(out), { recursive: true });
  writingOut = true;
  memProbe("before ISO");
  // xorriso runs synchronously: its CPU is not this process's, so only wall time.
  clock.time("xorriso (ISO)", () => {
    buildIsoFromDir({ volumeLabel, dir: disc, out });
  });
  const bytes = statSync(out).size;
  const sha256 = clock.time("sha256", () => sha256File(out));
  memProbe("ISO written");
  // Accepted dictionary quirks (`CountyStats.quirks`), listed only when a
  // county had one, so the record of a release without them is unchanged.
  const { quirks: countyQuirks, ...totals } = build.totals;
  // Boundary copies whose classes disagreed (county.ts `majorClassCode`)
  // are quirks too, though only the bucket pass can see them.
  /** @type {Record<string, number>} */
  const quirks = { ...countyQuirks, ...made.classDisagree };
  // The known archive gaps this disc shipped with (expected-counties.ts),
  // by state, listed only when there is one, so other records are unchanged.
  /** @type {Record<string, string[]>} */
  const archiveGaps = {};
  const built = new Set(tasks.map((t) => t.c));
  for (const st of states) {
    const lacking = archiveGap(year, st).filter((c) => !built.has(c));
    if (lacking.length) archiveGaps[st] = lacking;
  }
  const record = {
    year,
    source: source.kind,
    // Per file, where a UChicago-first build's archives really came from.
    ...(ucFirst ? { sources: ucFirst.tally } : {}),
    bytes,
    sha256,
    parts: made.parts,
    counts: sortKeys({
      counties: tasks.length,
      ...totals,
      ...(Object.keys(quirks).length ? { quirks } : {}),
      ...(Object.keys(archiveGaps).length ? { archiveGaps } : {}),
      unknownCfcc,
      ...made.counts,
    }),
    peakRssMb: peakRssMb(),
    tools,
    stages: clock.report(),
    pool: POOL,
  };
  writeFileSync(`${out}.json`, JSON.stringify(record, null, 2) + "\n");
  // A UChicago-first build lists every archive it read, as a source
  // manifest, so tiger/build-oracle.mjs can check a sample against Census
  // before the disc is published.
  if (ucFirst) {
    const files = [...ucFirst.files].sort((a, b) => (a.path < b.path ? -1 : 1));
    writeFileSync(`${out}.sources.json`, JSON.stringify({ year, files }, null, 2) + "\n");
  }
  logp(
    `[${String(year)}] WROTE ${out} ${mb(bytes)} sha256 ${sha256}; peak rss ${String(record.peakRssMb)} MB`,
  );
  writingOut = false; // finished: the disc stands whatever happens next
  if (keepWork) logp(`[${String(year)}] kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}

/** What a failed build undoes; set once main() has made its work directory. */
let cleanUpFailure = () => {};

// Any failure exits 1 at once, after cleaning up. Exiting here, rather than
// letting the rejection end the process, also stops the pool's other
// counties, which would otherwise keep reading until they finished.
if (import.meta.main) {
  try {
    await main();
  } catch (e) {
    console.error(e);
    try {
      cleanUpFailure();
    } catch (c) {
      console.error(`cleaning up after the failure failed too: ${String(c)}`);
    }
    process.exit(1);
  }
}
