// scripts/atlas/build-tiger-edition.mjs
// Builds a vintage "annual edition" Atlas Data disc (Atlas USA '92, '99,
// '00, '02, '03, '05 and '06) from the U.S. Census Bureau's legacy
// TIGER/Line record files, with routing data, and the TIGER/Line Shapefile
// years 2007–2025 (one row each in scripts/atlas/tiger/shp-years.ts). Each year is a disc package of its own (atlas-<year>).
//
// No GDAL: the record files are read by our own reader
// (scripts/atlas/tiger/reader.ts) and assembled per county (county.ts; 1992
// is shifted from NAD27 to NAD83, datum.ts). A shapefile year's EDGES,
// FACES, FEATNAMES and ADDR layers are read per county by county-shp.ts
// (names from the national COUNTY file, or each state's where a year has
// none, and the per-state PLACE and COUSUB files, or each county's COUSUB)
// into the same assembled county; everything after that is shared. Tools on PATH: `curl`, `unzip`
// and `xorriso` (the ISO).
//
// The data stages live in scripts/atlas/tiger/disc.ts, buckets.ts and
// street-pass.ts and run in bounded memory (external buckets on disk; see
// disc.ts). This script lists and fetches the counties, feeds them in and
// packs the ISO, in the compact "street" layout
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
// Beside the ISO, `<out>.json` records the year, where the archives came
// from (`source`: census, uchicago or dir), size, sha256, each part's bytes,
// the counties' stats totals and the peak resident memory. A `--source
// uchicago` build also writes `<out>.sources.json`, every archive it read
// (path, bytes, sha256, where it came from), for tiger/build-oracle.mjs.
//
//   bun scripts/atlas/build-tiger-edition.mjs \
//     --year 1992|1999|2000|2002|2003|2005|2006|2007…2025 --states 09 \
//     [--out data/atlas/_dist/atlas-1992.iso] \
//     [--dp-meters 4] [--allow-oversize] [--keep-work] \
//     [--cache <dir>] [--work <dir>]
//
//   --states all     every state and DC (≈3,200 counties; the CI path)
//   --states all,60,66,69,72,78   also build the five inhabited territories
//   --dp-meters N    the street pass's Douglas–Peucker
//                    tolerance, meters (default: the year row's `dpMeters`
//                    for a shapefile year, STREET_DP_METERS for a record
//                    year); recorded as `levers` in `<iso>.json`
//   --allow-oversize keep a disc over the 650 MiB CD (681,574,400
//                    bytes). Without it such a build writes `<iso>.json`,
//                    removes the ISO and exits 1. For measurement only: a
//                    disc built with it is never published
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
// mirror's manifest). A shapefile year takes every path from its listing
// (shp-paths.ts); `--source uchicago` lists and fetches UChicago first, then
// Census, then the Wayback Machine, as for the RT years (a year whose row
// is read from Census alone, 2025, refuses `--source uchicago`).
//   --cache <dir>    keep downloaded zips at <dir>/<year>/<ss>/ and reuse them
//   --keep-work      leave the intermediate files (NDJSON, buckets, spools)
//
// Strict: a county the archive lists but that cannot be fetched, a missing
// required record file (RT1; RTC from 1999 on; the state's NAM in 1992,
// checked for every state before any county is fetched) or a malformed
// record fails the build. A chain with an unknown CFCC is left out, and
// every such code is listed and recorded in `<iso>.json` (a shapefile
// year's unknown road MTFCCs too, as `unknownCfcc`). Nothing is
// skipped silently. Progress lines go to stdout and,
// synchronously, to the file named by ATLAS_PROGRESS (with resident memory
// every 150 counties). Never uploads anything.

// A build-time CLI (curl / unzip / xorriso shell-outs); the
// typed stages it drives are in scripts/atlas/tiger/ (tsconfig.atlas-tiger.json).
/** @import {RecordType, Vintage} from "./tiger/reader.ts" */
/** @import {Source} from "./tiger/sources.ts" */
/** @import {DbfInput, ShpCountyFiles, ShpNames} from "./tiger/county-shp.ts" */
/** @import {ShpCountyPaths} from "./tiger/shp-paths.ts" */
import { VOLUME_LABEL } from "../build-atlas-data-iso.mjs";
import { TILE_DEG } from "../../apps/atlas/tiger/format.ts";
import { BUCKET_DEG } from "./tiger/buckets.ts";
import { archiveGap } from "./tiger/expected-counties.ts";
import {
  TigerDiscBuild,
  cdVerdict,
  cpuMs,
  discMeta,
  gzip,
  peakRssMb,
  sampleRss,
} from "./tiger/disc.ts";
import { assembleShpCounty, readShpNames, UNDEFINED_PRJ } from "./tiger/county-shp.ts";
import { shpStateCountyPath } from "./tiger/shp-paths.ts";
import { STREET_DP_METERS } from "./tiger/quantize.ts";
import { SHP_YEARS, isShpYear, shpYear } from "./tiger/shp-years.ts";
import { memProbe } from "./tiger/mem-debug.ts";
import { writeIsoReplacing } from "./tiger/iso-out.mjs";
import { RELEASE_TYPES } from "./tiger/layouts.ts";
import { recordFileName } from "./tiger/reader.ts";
import { unknownIslandDatum } from "./tiger/datum.ts";
import { buildStates } from "./tiger/states.ts";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  listsMember,
  member,
  memberBytes,
  openArchive,
  openShpArchive,
  openShpUchicagoFirst,
  openUchicagoFirst,
  semaphore,
  setStageClock,
  sha256File,
} from "./tiger/archive.mjs";
import { isRtYear, namArchive, oracleRefusal, sourceFromArgs } from "./tiger/sources.ts";

// Counties in flight; concurrent connections to Census (`ATLAS_NET`, or 1
// for Census-only years such as 2025) are configured in `main()`.
const POOL = Number(process.env.ATLAS_POOL || 6);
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

/** @param {string} cmd
 * @param {string[]} args */
function toolOutput(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return `${r.stdout}${r.stderr}`;
}

/** The installed xorriso's version ("1.5.8.pl02"), for `<iso>.json`. */
const xorrisoVersion = () =>
  /xorriso (\S+)/.exec(toolOutput("xorriso", ["-version"]))?.[1] ?? "missing";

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
  // A shapefile year builds only once it has a year row (shp-years.ts).
  const shp = isShpYear(year) && SHP_YEARS[year] !== undefined;
  if (!(isRtYear(year) || shp) || !statesArg) {
    console.error(
      "usage: bun scripts/atlas/build-tiger-edition.mjs --year 1992|1999|2000|2002|2003|2005|2006|2007…2025 --states <fips,fips|all> [--source census|uchicago|dir:<path> | --mirror <root>] [--out <path>] [--dp-meters N] [--allow-oversize] [--keep-work] [--cache <dir>] [--work <dir>]",
    );
    process.exit(2);
  }
  // The street pass's Douglas–Peucker tolerance: the year row's for a
  // shapefile year (ruling 11), the shared default for a record year.
  const dpFlag = arg("--dp-meters");
  const dpMeters =
    dpFlag !== undefined ? Number(dpFlag) : shp ? shpYear(year).dpMeters : STREET_DP_METERS;
  if (!(Number.isFinite(dpMeters) && dpMeters > 0)) {
    console.error(`--dp-meters must be a positive number of meters, not ${String(dpFlag)}`);
    process.exit(2);
  }
  const allowOversize = argv.includes("--allow-oversize");
  const tools = { xorriso: xorrisoVersion() };
  const states = buildStates(statesArg);
  const keepWork = argv.includes("--keep-work");
  const cache = arg("--cache", "");
  const out = arg(
    "--out",
    fileURLToPath(new URL(`../../data/atlas/_dist/atlas-${String(year)}.iso`, import.meta.url)),
  );
  // UChicago first: a file r2.dev cannot serve comes from Census, then the
  // Wayback Machine, so one failure does not end a national build. The
  // same for a shapefile year (its listings too).
  if (shp && source.kind === "uchicago" && !shpYear(year).uchicago) {
    console.error(
      `${String(year)} is read from Census alone (shp-years.ts: its row has uchicago false); use --source census`,
    );
    process.exit(2);
  }
  const netLimit = Number(process.env.ATLAS_NET || (shp && !shpYear(year).uchicago ? 1 : 3));
  const net = semaphore(netLimit);
  const ucFirst =
    !shp && source.kind === "uchicago" ? openUchicagoFirst({ year, net, log: logp }) : null;
  const shpUcFirst =
    shp && source.kind === "uchicago" ? openShpUchicagoFirst({ year, net, log: logp }) : null;
  const shpArchive = shp ? (shpUcFirst ?? openShpArchive({ source, year, net, log: logp })) : null;
  const fetchedFrom = ucFirst ?? shpUcFirst;
  const archive = ucFirst ?? openArchive({ source, year, net, log: logp });
  // A mirror year whose Census oracle found a difference, or never checked
  // any of its UChicago files, is not built from (the oracle record mirror.mjs keeps).
  const manifest = (shpArchive ?? archive).manifest();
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
    `[${String(year)}] work ${work}; format street; states ${states.join(",")}; source ${sourceName}; pool ${String(POOL)}, net ${String(netLimit)}`,
  );

  const tileDeg = TILE_DEG;
  const build = new TigerDiscBuild({
    year,
    work: join(work, "stages"),
    bucketDeg: BUCKET_DEG,
    tileDeg,
    keepStages: keepWork,
    codes: shp ? "mtfcc" : "cfcc",
    dpMeters,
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

  /** Every county built, `{st, c}` with `c` the five-digit FIPS. */
  /** @type {{st: string, c: string}[]} */
  const tasks = [];
  /** Counties with no documented local datum, listed in both metadata records. @type {string[]} */
  const datumGaps = [];
  /** Per-state names a shapefile county reads (place, county subdivision, county). */
  /** @type {Map<string, ShpNames>} */
  const shpNames = new Map();
  /** A state's PLACE table, kept when its counties carry their own COUSUB files. */
  /** @type {Map<string, DbfInput>} */
  const shpPlaces = new Map();
  /** Unknown MTFCCs on road edges (a shapefile year), code → edges left out. */
  /** @type {Record<string, number>} */
  const unknownMtfcc = {};
  /** Prints a county's progress line every LOG_EVERY counties and at the last. */
  let done = 0;
  const countyDone = () => {
    if (++done % LOG_EVERY === 0 || done === tasks.length)
      logp(
        `[${String(year)}]   ${String(done)}/${String(tasks.length)} counties; rss ${mb(sampleRss())}`,
      );
  };

  /** @param {string} county */
  const omitUnknownDatum = (county) => {
    datumGaps.push(county);
    logp(`[${String(year)}] ${county}: omitted, unknown local datum`);
    countyDone();
  };

  // A record year: list every county, and for 1992 read every state's NAM,
  // before any county; then one zip of RT files per county.
  const rtPass = async () => {
    /** @type {Partial<Record<string, string>>} */
    const nam = {};
    await elapsed("listing", () =>
      pool(states, POOL, async (st) => {
        if (year === 1990 || year === 1992) {
          const namName = `TGR${String(year).slice(2)}S${st}.NAM`;
          await archive
            .get(namArchive(st, year), join(zipDir(st), "OtherFiles.zip"), async (z) => {
              nam[st] = await member(z, namName);
              if (nam[st] === undefined) throw new Error(`OtherFiles.zip has no ${namName}`);
            })
            .catch((/** @type {unknown} */ e) => {
              throw new Error(
                `${String(year)} ${st}: ${e instanceof Error ? e.message : String(e)}`,
              );
            });
        }
        const counties = await archive.counties(st);
        for (const c of counties) tasks.push({ st, c });
        logp(`[${String(year)}] state ${st}: ${String(counties.length)} counties`);
      }),
    );
    tasks.sort((a, b) => (a.c < b.c ? -1 : 1));

    await elapsed("county pass", () =>
      pool(tasks, POOL, async ({ st, c }) => {
        if (unknownIslandDatum(c)) {
          omitUnknownDatum(c);
          return;
        }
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
        if (year === 1990 || year === 1992) files.NAM = nam[st] ?? "";
        build.addCounty(st, c.slice(2), files);
        if (!cache && !archive.inPlace) rmSync(zip, { force: true });
        countyDone();
      }),
    );
  };

  // A shapefile year: list the states, read the national COUNTY file once
  // and each state's PLACE and COUSUB files before its counties; then per
  // county its EDGES, FACES, FEATNAMES and ADDR zips (shp-paths.ts).
  /** @param {NonNullable<typeof shpArchive>} sa */
  const shpPass = async (sa) => {
    const spec = shpYear(year);
    /** A fetched zip (checked to hold the layer's `.dbf`) and its member stem.
     * @param {string} st
     * @param {string} path */
    const fetchLayer = async (st, path) => {
      const stem = basename(path).replace(/\.zip$/i, "");
      const zip = await sa.get(path, join(zipDir(st), basename(path)), async (z) => {
        if (!(await listsMember(z, `${stem}.dbf`))) throw new Error(`zip has no ${stem}.dbf`);
      });
      return { zip, stem };
    };
    /** Drops a fetched zip unless it is cached or the mirror's own file.
     * @param {string} zip */
    const dropZip = (zip) => {
      if (!cache && !sa.inPlace) rmSync(zip, { force: true });
    };
    /** A zip member's bytes; throws when the zip has none.
     * @param {string} zip
     * @param {string} name */
    const need = async (zip, name) => {
      const b = await memberBytes(zip, name);
      if (b === undefined) throw new Error(`${zip}: no ${name}`);
      return b;
    };
    /** A zip member as text (UTF-8, which the ASCII .cpg and .prj files are), or null.
     * @param {string} zip
     * @param {string} name */
    const text = async (zip, name) => {
      const b = await memberBytes(zip, name);
      return b === undefined ? null : new TextDecoder().decode(b);
    };
    /** A layer's table: its `.dbf` and `.cpg`.
     * @param {string} st
     * @param {string} path
     * @returns {Promise<DbfInput>} */
    const table = async (st, path) => {
      const { zip, stem } = await fetchLayer(st, path);
      const t = { dbf: await need(zip, `${stem}.dbf`), cpg: await text(zip, `${stem}.cpg`) };
      dropZip(zip);
      return t;
    };

    /** Each state's COUNTY table: the national one, or (a year with none) the state's own.
     * @type {Map<string, DbfInput>} */
    const countyTables = new Map();
    await elapsed("listing", async () => {
      const national = await sa.countyFile();
      const nationalTable = national === null ? null : await table("us", national);
      await pool(states, POOL, async (st) => {
        const found = await sa.counties(st);
        const s = sa.state(st);
        const countyPath = shpStateCountyPath(spec, st, national, s);
        const counties =
          countyPath === national && nationalTable !== null
            ? nationalTable
            : await table(st, countyPath);
        countyTables.set(st, counties);
        const place = await table(st, s.place);
        // A state with no COUSUB file of its own (the nested years) reads
        // each county's, so its names are read per county below.
        if (s.cousub !== null)
          shpNames.set(
            st,
            readShpNames(spec, st, { place, cousub: await table(st, s.cousub), county: counties }),
          );
        else shpPlaces.set(st, place);
        for (const c of found) tasks.push({ st, c });
        logp(`[${String(year)}] state ${st}: ${String(found.length)} counties`);
      });
    });
    tasks.sort((a, b) => (a.c < b.c ? -1 : 1));

    await elapsed("county pass", () =>
      pool(tasks, POOL, async ({ st, c }) => {
        /** @type {ShpCountyPaths} */
        const l = sa.layers(st, c);
        const e = await fetchLayer(st, l.edges);
        const edges = {
          dbf: await need(e.zip, `${e.stem}.dbf`),
          cpg: await text(e.zip, `${e.stem}.cpg`),
          shp: await need(e.zip, `${e.stem}.shp`),
          prj: (await text(e.zip, `${e.stem}.prj`)) ?? "(no .prj)",
        };
        dropZip(e.zip);
        if (unknownIslandDatum(c) && edges.prj.trim() === UNDEFINED_PRJ) {
          omitUnknownDatum(c);
          return;
        }
        /** @type {ShpCountyFiles} */
        const files = {
          edges,
          faces: await table(st, l.faces),
          featnames: l.featnames === null ? null : await table(st, l.featnames),
          addr: l.addr === null ? null : await table(st, l.addr),
        };
        if (l.featnames === null) logp(`[${String(year)}]   ${c}: no FEATNAMES file (0 records)`);
        if (l.addr === null) logp(`[${String(year)}]   ${c}: no ADDR file (0 records)`);
        let names = shpNames.get(st);
        if (names === undefined) {
          const place = shpPlaces.get(st);
          const county = countyTables.get(st);
          if (place === undefined || l.cousub === null || county === undefined)
            throw new Error(`${String(year)} ${c}: no COUSUB file for the state or the county`);
          names = readShpNames(spec, st, { place, cousub: await table(st, l.cousub), county });
        }
        const a = build.clock.time("county assembly (shapefile read + assemble)", () =>
          assembleShpCounty(files, spec, st, c.slice(2), names, { unknownCfcc: unknownMtfcc }),
        );
        build.addAssembled(st, c.slice(2), a);
        countyDone();
      }),
    );
  };

  if (shpArchive) await shpPass(shpArchive);
  else await rtPass();
  const unknownCfcc = Object.fromEntries(
    Object.entries({ ...build.endCounties(), ...unknownMtfcc }).sort((a, b) =>
      a[0] < b[0] ? -1 : 1,
    ),
  );
  for (const [code, n] of Object.entries(unknownCfcc))
    logp(
      `[${String(year)}] unknown ${shp ? "MTFCC" : "CFCC"} ${code}: ${String(n)} ${shp ? "edges" : "chains"} left out`,
    );

  const disc = join(work, "disc");
  rmSync(disc, { recursive: true, force: true });
  mkdirSync(disc, { recursive: true });
  const volumeLabel = `${VOLUME_LABEL} ${String(year)}`;
  const builtFrom = shp
    ? `TIGER/Line Shapefiles ${String(year)}, states ${statesArg} (our reader; NAD83)`
    : `TIGER/Line ${String(year)}, states ${statesArg} (our reader; NAD83)`;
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
    ...(shp ? { codes: /** @type {const} */ ("mtfcc") } : {}),
  });
  const coverage = datumGaps.length ? { datumGaps: datumGaps.sort() } : {};
  writeFileSync(
    join(disc, "meta.json"),
    gzip(new TextEncoder().encode(JSON.stringify({ ...meta, ...coverage }))),
  );
  /** The parts and counts in `<iso>.json`. */
  const made = {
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

  mkdirSync(dirname(out), { recursive: true });
  writingOut = true;
  // This run's records replace an earlier build's: a stale sources list
  // (from a UChicago-first build to the same path) would otherwise be what
  // build-oracle.mjs checks against this disc.
  for (const p of [`${out}.json`, `${out}.sources.json`]) rmSync(p, { force: true });
  memProbe("before ISO");
  // xorriso runs synchronously: its CPU is not this process's, so only wall
  // time. The ISO replaces any at `out` (xorriso would append a session to
  // it: iso-out.mjs).
  clock.time("xorriso (ISO)", () => {
    writeIsoReplacing({ volumeLabel, dir: disc, out });
  });
  const bytes = statSync(out).size;
  const sha256 = clock.time("sha256", () => sha256File(out));
  memProbe("ISO written");
  // Accepted dictionary quirks (`CountyStats.quirks`), listed only when a
  // county had one, so the record of a release without them is unchanged.
  const { quirks: countyQuirks, byCfcc, ...rest } = build.totals;
  // A shapefile disc's code counts are MTFCCs (ruling 2): `byMtfcc`.
  const totals = { ...rest, [shp ? "byMtfcc" : "byCfcc"]: byCfcc };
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
    ...(fetchedFrom ? { sources: fetchedFrom.tally } : {}),
    // Written only on a shapefile disc (and `levers` on any street disc
    // whose tolerance was chosen), so a record year's record is unchanged.
    ...(shp ? { codes: "mtfcc" } : {}),
    ...(shp || dpFlag !== undefined ? { levers: { dpMeters } } : {}),
    bytes,
    sha256,
    parts: made.parts,
    counts: sortKeys({
      counties: tasks.length - datumGaps.length,
      ...coverage,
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
  if (fetchedFrom) {
    const files = [...fetchedFrom.files].sort((a, b) => (a.path < b.path ? -1 : 1));
    writeFileSync(`${out}.sources.json`, JSON.stringify({ year, files }, null, 2) + "\n");
  }
  logp(
    `[${String(year)}] WROTE ${out} ${mb(bytes)} sha256 ${sha256}; peak rss ${String(record.peakRssMb)} MB`,
  );
  writingOut = false; // finished: the disc stands whatever happens next
  // The CD gate: over 650 MiB, the record stays for the
  // measurement and the ISO goes, unless --allow-oversize keeps it.
  const cd = cdVerdict(bytes, allowOversize);
  if (cd.line !== null && cd.ok)
    logp(`${basename(out)} ${cd.line} (kept by --allow-oversize: never publish it)`);
  if (!cd.ok) {
    console.error(`${basename(out)} ${cd.line ?? ""}`);
    rmSync(out, { force: true });
    if (keepWork) logp(`[${String(year)}] kept ${work}`);
    else rmSync(work, { recursive: true, force: true });
    process.exit(1);
  }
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
