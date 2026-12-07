// Build US commercial street editions from the owner’s local MAD files.
// The default reads Expedia Streets 98. Pass --streets-2004 for Streets & Trips 2005.
// --automap-1996 reads the 1996 map file of Automap Streets Plus 1997 Edition.
// These editions use the street format, per-side address ranges and a nonroutable road overview.
//
//   bun scripts/atlas/build-expedia-edition.mjs [--streets-2004 | --automap-1996] --mad <dir> \
//     --counties <dir/tl_2020_us_county> [--bbox w,s,e,n] [--state 09] [--out <file.iso>]
//
// USA_CD/USA_HD are required for 2004, USS_CD/USS_HD for 1996 and 1997.

/** @import { ExpediaBatch } from "./mappoint/expedia.ts" */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { TILE_DEG } from "../../apps/atlas/tiger/format.ts";
import { STATE_FIPS } from "../../apps/atlas/states.ts";
import { BUCKET_DEG } from "./tiger/buckets.ts";
import {
  TigerDiscBuild,
  cdVerdict,
  collectGarbage,
  discMeta,
  gzip,
  peakRssMb,
  sampleRss,
} from "./tiger/disc.ts";
import { writeIsoReplacing } from "./tiger/iso-out.mjs";
import { sha256File } from "./tiger/archive.mjs";
import { readStreets2004 } from "./mappoint/streets2004.ts";
import { CountyStates, readExpedia } from "./mappoint/expedia.ts";

/** @param {number} n */
const mb = (n) =>
  n < 1048576 ? `${String(Math.round(n / 1024))} KB` : `${String(Math.round(n / 1048576))} MB`;

function main() {
  const argv = process.argv.slice(2);
  /** @param {string} k */
  const arg = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const madDir = arg("--mad");
  const countyBase = arg("--counties");
  if (!madDir || !countyBase)
    throw new Error("--mad <dir> and --counties <shapefile base> are required");
  const modern = argv.includes("--streets-2004");
  const automap = argv.includes("--automap-1996");
  if (modern && automap) throw new Error("Choose one edition");
  if (automap && !arg("--out")) throw new Error("Supply a local --out for Automap");
  const year = modern ? 2004 : automap ? 1996 : 1997;
  const prefix = modern ? "USA" : "USS";
  const product = modern
    ? "Microsoft Streets & Trips 2005 (map data May 2004; GDT 2003 and NAVTEQ 2004)"
    : automap
      ? "Microsoft Automap Streets Plus 1997 Edition (MAD compiled August 1996; road survey vintage unverified)"
      : "Microsoft Expedia Streets 98 (map data June 1997; our reader; NAD83)";
  const out = resolve(arg("--out") ?? `data/atlas/_dist/atlas-${String(year)}-streets.iso`);
  const bboxArg = arg("--bbox")?.split(",").map(Number);
  const keep =
    bboxArg?.length === 4
      ? /** @param {number} lon @param {number} lat */ (lon, lat) =>
          lon >= (bboxArg[0] ?? 0) &&
          lat >= (bboxArg[1] ?? 0) &&
          lon <= (bboxArg[2] ?? 0) &&
          lat <= (bboxArg[3] ?? 0)
      : undefined;
  // --state 09: only that state's roads (the CT fixture).
  const onlyState = arg("--state");
  const keepWork = argv.includes("--keep-work");
  const work = arg("--work") ?? mkdtempSync(join(tmpdir(), "atlas-1997-streets-"));
  mkdirSync(work, { recursive: true });

  const sources = [`${madDir}/${prefix}_CD.mad`, `${madDir}/${prefix}_HD.mad`].map((p) => ({
    file: basename(p),
    bytes: statSync(p).size,
    sha256: createHash("sha256").update(readFileSync(p)).digest("hex"),
  }));
  console.log(
    `[${String(year)}] sources ${sources.map((s) => `${s.file} ${s.sha256.slice(0, 12)}`).join(", ")}`,
  );
  const build = new TigerDiscBuild({
    year,
    work,
    codes: "expedia",
    bucketDeg: BUCKET_DEG,
    tileDeg: TILE_DEG,
  });
  /** @type {Set<string>} */
  const states = new Set();
  /** @param {ExpediaBatch} b */
  const onBatch = (b) => {
    if (!Object.hasOwn(STATE_FIPS, b.state) && b.state !== "72")
      throw new Error(`state ${b.state}`);
    build.addAssembled(b.state, b.slot, b.assembled, b.overviewBaseSeq);
    states.add(b.state);
    collectGarbage();
    console.log(
      `[${String(year)}] ${b.slot} state ${b.state}: ${String(b.assembled.chains.length)} parts; rss ${mb(sampleRss())}`,
    );
  };
  const stats = (() => {
    const counties = new CountyStates(countyBase);
    if (modern) {
      return readStreets2004(madDir, counties, onBatch, {
        ...(bboxArg ? { bbox: /** @type {[number,number,number,number]} */ (bboxArg) } : {}),
        ...(keep ? { keep } : {}),
        ...(onlyState !== undefined ? { state: onlyState } : {}),
      });
    }
    return readExpedia(madDir, counties, onBatch, {
      ...(automap ? { version: /** @type {const} */ (2) } : {}),
      maxPending: 100_000,
      onOverviewOrder: ({ batchSize, rank }) => {
        build.setOverviewBatchRank(rank, batchSize);
      },
      ...(keep ? { keep } : {}),
      ...(onlyState !== undefined ? { state: onlyState } : {}),
    });
  })();
  build.endCounties();

  const disc = join(work, "disc");
  rmSync(disc, { recursive: true, force: true });
  mkdirSync(disc, { recursive: true });
  const stateList = [...states].sort();
  const r = build.buildStreets(disc, stateList, (m) => {
    console.log(`[${String(year)}] ${m}`);
  });
  // Not "Atlas Data 1997": that is the NHPN 1997 disc, which may be mounted
  // beside it. Joliet keeps 16 characters of a volume id, and the mount is
  // named by it, so the label is short.
  const volumeLabel = `Atlas Sts ${String(year)}`;
  const meta = discMeta({
    format: "street",
    year,
    volumeLabel,
    bbox: build.bbox,
    builtFrom: product,
    states: stateList,
    classes: r.classes,
    codes: "expedia",
    routing: false,
    ...(automap ? { datum: /** @type {const} */ ("Unverified") } : {}),
  });
  writeFileSync(join(disc, "meta.json"), gzip(new TextEncoder().encode(JSON.stringify(meta))));

  mkdirSync(dirname(out), { recursive: true });
  for (const p of [out, `${out}.json`]) rmSync(p, { force: true });
  writeIsoReplacing({ volumeLabel, dir: disc, out });
  const bytes = statSync(out).size;
  const sha256 = sha256File(out);
  const record = {
    year,
    source: modern
      ? "streets-trips-2005"
      : automap
        ? "automap-streets-plus-1997"
        : "expedia-streets-98",
    codes: "expedia",
    sources: {
      product:
        modern || automap ? product : "Microsoft Expedia Streets 98 (ExpediaStreets98.iso, data/)",
      files: sources,
    },
    stateBoundaries: "Census TIGER/Line 2020 counties (tl_2020_us_county), polygons only",
    bbox: bboxArg ?? null,
    state: onlyState ?? null,
    bytes,
    sha256,
    parts: r.parts,
    counts: {
      cells: stats.cells,
      roadParts: stats.roadParts,
      chains: stats.parts,
      named: stats.named,
      namedByFind: stats.namedByFind,
      labelAndFind: stats.labelAndFind,
      labelAgrees: stats.labelAgrees,
      addressedChains: stats.addressed,
      ranges: stats.ranges,
      misfitRuns: stats.misfitRuns,
      negativeSides: stats.negativeSides,
      towns: stats.towns,
      noState: stats.noState,
      byCode: stats.byCode,
      categories: stats.categories,
      states: stateList,
      streetTiles: r.pass.tiles,
      drawnOnlyChains: r.pass.drawnOnly,
      duplicatesMerged: r.pass.merge.duplicates,
    },
    peakRssMb: peakRssMb(),
    stages: build.clock.report(),
  };
  writeFileSync(`${out}.json`, JSON.stringify(record, null, 2) + "\n");
  console.log(
    `[${String(year)}] WROTE ${out} ${mb(bytes)} sha256 ${sha256}; peak rss ${String(record.peakRssMb)} MB`,
  );
  const cd = cdVerdict(bytes, false);
  if (!cd.ok) {
    console.error(`${basename(out)} ${cd.line ?? ""}`);
    rmSync(out, { force: true });
    process.exitCode = 1;
  }
  if (keepWork) console.log(`[${String(year)}] kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}

if (import.meta.main) main();
