// scripts/atlas/build-expedia-edition.mjs
// Builds the 1997 street disc (atlas-1997-streets) from Microsoft Expedia
// Streets 98's own map data (data June 1997), on the street disc format with
// no routing and no addresses (spec 2026-11-24-atlas-commercial-atlases.md
// § 5.5–5.8):
//
//   /meta.json              gzip JSON: format "street", datum NAD83, no
//                           `routing`, tiger {year 1997, codes "expedia",
//                           streets, places, highways, address, classes}
//   /streets.bin            every road part by 0.05° home tile, names per 0.5° bucket
//   /routing/lines.bin      the major roads' overview lines (no graph)
//   /places.json.gz         empty localities (the disc names no towns)
//   /find/highways.json.gz
//
// Roads, classes and names are read by expedia.ts; the state of each part is
// the 2020 Census county polygon holding it (boundaries only).
//
//   bun scripts/atlas/build-expedia-edition.mjs --mad <dir with USS_CD.mad, USS_HD.mad> \
//     --counties <dir/tl_2020_us_county> [--bbox w,s,e,n] [--state 09] [--out data/atlas/_dist/atlas-1997-streets.iso]
//
// The data lives on the owner's NAS (ExpediaStreets98.iso); CI cannot fetch
// it. Never uploads anything.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { TILE_DEG } from "../../apps/atlas/tiger/format.ts";
import { STATE_FIPS } from "../../apps/atlas/states.ts";
import { BUCKET_DEG } from "./tiger/buckets.ts";
import { TigerDiscBuild, cdVerdict, discMeta, gzip, peakRssMb, sampleRss } from "./tiger/disc.ts";
import { writeIsoReplacing } from "./tiger/iso-out.mjs";
import { sha256File } from "./tiger/archive.mjs";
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
  const out = resolve(arg("--out") ?? "data/atlas/_dist/atlas-1997-streets.iso");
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

  const sources = [`${madDir}/USS_CD.mad`, `${madDir}/USS_HD.mad`].map((p) => ({
    file: basename(p),
    bytes: statSync(p).size,
    sha256: createHash("sha256").update(readFileSync(p)).digest("hex"),
  }));
  console.log(
    `[1997] sources ${sources.map((s) => `${s.file} ${s.sha256.slice(0, 12)}`).join(", ")}`,
  );
  const counties = new CountyStates(countyBase);
  const build = new TigerDiscBuild({
    year: 1997,
    work,
    codes: "expedia",
    bucketDeg: BUCKET_DEG,
    tileDeg: TILE_DEG,
  });
  /** @type {Set<string>} */
  const states = new Set();
  const stats = readExpedia(
    madDir,
    counties,
    (b) => {
      if (!Object.hasOwn(STATE_FIPS, b.state) && b.state !== "72")
        throw new Error(`state ${b.state}`);
      build.addAssembled(b.state, b.slot, b.assembled);
      states.add(b.state);
      console.log(
        `[1997] ${b.slot} state ${b.state}: ${String(b.assembled.chains.length)} parts; rss ${mb(sampleRss())}`,
      );
    },
    { ...(keep ? { keep } : {}), ...(onlyState !== undefined ? { state: onlyState } : {}) },
  );
  build.endCounties();

  const disc = join(work, "disc");
  rmSync(disc, { recursive: true, force: true });
  mkdirSync(disc, { recursive: true });
  const stateList = [...states].sort();
  const r = build.buildStreets(disc, stateList, (m) => {
    console.log(`[1997] ${m}`);
  });
  // Not "Atlas Data 1997": that is the NHPN 1997 disc, which may be mounted
  // beside it. Joliet keeps 16 characters of a volume id, and the mount is
  // named by it, so the label is short.
  const volumeLabel = "Atlas Sts 1997";
  const meta = discMeta({
    format: "street",
    year: 1997,
    volumeLabel,
    bbox: build.bbox,
    builtFrom: "Microsoft Expedia Streets 98 (map data June 1997; our reader; NAD83)",
    states: stateList,
    classes: r.classes,
    codes: "expedia",
    routing: false,
  });
  writeFileSync(join(disc, "meta.json"), gzip(new TextEncoder().encode(JSON.stringify(meta))));

  mkdirSync(dirname(out), { recursive: true });
  for (const p of [out, `${out}.json`]) rmSync(p, { force: true });
  writeIsoReplacing({ volumeLabel, dir: disc, out });
  const bytes = statSync(out).size;
  const sha256 = sha256File(out);
  const record = {
    year: 1997,
    source: "expedia-streets-98",
    codes: "expedia",
    sources: {
      product: "Microsoft Expedia Streets 98 (ExpediaStreets98.iso, data/)",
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
    `[1997] WROTE ${out} ${mb(bytes)} sha256 ${sha256}; peak rss ${String(record.peakRssMb)} MB`,
  );
  const cd = cdVerdict(bytes, false);
  if (!cd.ok) {
    console.error(`${basename(out)} ${cd.line ?? ""}`);
    rmSync(out, { force: true });
    process.exitCode = 1;
  }
  if (keepWork) console.log(`[1997] kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}

if (import.meta.main) main();
