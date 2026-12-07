// scripts/atlas/build-dime-edition.mjs
// Builds the 1980 city maps disc (atlas-1980) from the Census Bureau's 1980
// GBF/DIME files, as ICPSR 8378 distributes them (one fixed-width file per
// SMSA or MSA, with 08378-manifest.txt), on the street disc format with no
// routing (docs/superpowers/plans/2026-11-22-atlas-dime-1980.md):
//
//   /meta.json              gzip JSON: format "street", datum NAD83, no
//                           `routing`, tiger {year 1980, codes "dime", streets,
//                           places, highways, address, classes [["DIME", null]]}
//   /streets.bin            every street by 0.05° home tile, names per 0.5° bucket
//   /address/<ss>.bin       address shards, v3 ("ATA3")
//   /places.json.gz         one town per SMSA and state (the SMSA's title)
//   /find/highways.json.gz  empty: no road classes, no highway rows
//
// Every data file is checked against the manifest (MD5 and line count)
// before it is read; the reader (tiger/dime-reader.ts) and the assembly
// (tiger/dime-assemble.ts) are strict, and everything they read past is
// counted in `<iso>.json`. A file whose streets have no coordinates at all
// (San Juan, PR: the codebook's "undigitized files") is left off the disc
// and named in the record.
//
// Beside the ISO, `<out>.json` records the source (every file's dataset,
// title, path, bytes, sha256, MD5, record count, codes and header dates),
// size, sha256, each part's bytes, the counts and the peak resident memory.
// The files carry no NARA identifier: the record names ICPSR 8378 (DOI
// 10.3886/ICPSR08378) and each file's dataset number.
//
//   bun scripts/atlas/build-dime-edition.mjs --root <ICPSR_08378 dir> \
//     [--only DS0001,DS0089] [--out data/atlas/_dist/atlas-1980.iso] \
//     [--work <dir>] [--keep-work]
//
// The source lives on the owner's NAS (/Volumes/mediaz/Data/GIS/10351046/
// ICPSR_08378); CI cannot fetch it. Never uploads anything.

import { VOLUME_LABEL } from "../build-atlas-data-iso.mjs";
import { TILE_DEG } from "../../apps/atlas/tiger/format.ts";
import { BUCKET_DEG } from "./tiger/buckets.ts";
import { TigerDiscBuild, cdVerdict, discMeta, gzip, peakRssMb, sampleRss } from "./tiger/disc.ts";
import { assembleDime } from "./tiger/dime-assemble.ts";
import { dimeDictionary, readDimeFile } from "./tiger/dime-reader.ts";
import { parseDimeManifest } from "./tiger/dime-source.ts";
import { writeIsoReplacing } from "./tiger/iso-out.mjs";
import { sha256File } from "./tiger/archive.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

/** @param {number} n */
const mb = (n) =>
  n < 1048576 ? `${String(Math.round(n / 1024))} KB` : `${String(Math.round(n / 1048576))} MB`;

/** A value with every object's keys sorted.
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

/** @param {Record<string, number>} into
 * @param {Record<string, number>} from */
function addCounts(into, from) {
  for (const [k, n] of Object.entries(from)) into[k] = (into[k] ?? 0) + n;
}

/** Copy a sliced string out of a raw DIME text buffer so it does not pin the whole file. @param {string} s */
const copyStr = (s) => Buffer.from(s, "utf8").toString("utf8");

function main() {
  const argv = process.argv.slice(2);
  /** @param {string} k */
  const arg = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const rootArg = arg("--root");
  if (!rootArg) throw new Error("--root <ICPSR_08378 directory> is required");
  const root = resolve(rootArg);
  const only = arg("--only")?.split(",");
  const out = resolve(arg("--out") ?? "data/atlas/_dist/atlas-1980.iso");
  const keepWork = argv.includes("--keep-work");
  const work = arg("--work") ?? mkdtempSync(join(tmpdir(), "atlas-1980-"));
  mkdirSync(work, { recursive: true });

  const manifest = parseDimeManifest(readFileSync(join(root, "08378-manifest.txt"), "utf8"));
  const datasets = only ? manifest.filter((d) => only.includes(d.ds)) : manifest;
  if (only && datasets.length !== only.length)
    throw new Error(`--only names a dataset the manifest does not list: ${only.join(",")}`);
  const dict = dimeDictionary();

  const build = new TigerDiscBuild({
    year: 1980,
    work,
    codes: "dime",
    bucketDeg: BUCKET_DEG,
    tileDeg: TILE_DEG,
  });
  /** @type {Record<string, number>} */
  const quirks = {};
  /** @type {Record<string, number>} */
  const byCode = {};
  /** @type {object[]} */
  const files = [];
  /** @type {{ds: string, title: string, reason: string}[]} */
  const leftOut = [];
  /** @type {Set<string>} */
  const states = new Set();
  let streets = 0;
  for (const d of datasets) {
    const path = join(root, d.ds, d.file);
    const bytes = readFileSync(path);
    const md5 = createHash("md5").update(bytes).digest("hex");
    if (md5 !== d.md5) throw new Error(`${d.ds}/${d.file}: MD5 ${md5}, the manifest says ${d.md5}`);
    const text = bytes.toString("latin1");
    const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    if (lines !== d.records)
      throw new Error(
        `${d.ds}/${d.file}: ${String(lines)} lines, the manifest says ${String(d.records)}`,
      );
    // The file's own code (its first segment's FILECODE): the manifest's
    // differs for three datasets (dime-source.ts).
    const first = text.split("\n").find((l) => l.trim() !== "" && !l.startsWith("XX"));
    if (!first) throw new Error(`${d.ds}/${d.file}: no segment records`);
    const fileCode = copyStr(first.slice(80, 84));
    const read = readDimeFile(text, fileCode, `${d.ds}/${d.file}`);
    const a = assembleDime(read, d, fileCode);
    addCounts(quirks, a.quirks);
    addCounts(byCode, a.byCode);
    files.push({
      ds: d.ds,
      title: d.title,
      kind: d.kind,
      file: `${d.ds}/${d.file}`,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      md5,
      lines,
      manifestCode: d.code,
      fileCode,
      headers: read.headers.map((h) => copyStr(h.text)),
      streets: a.streets,
    });
    if (a.streets === 0) {
      leftOut.push({ ds: d.ds, title: d.title, reason: "no street has coordinates (undigitized)" });
      console.log(`[1980] ${d.ds} ${d.title}: no street has coordinates — left off the disc`);
      continue;
    }
    for (const g of a.groups) {
      build.addAssembled(g.state, g.slot, g.assembled);
      states.add(g.state);
    }
    streets += a.streets;
    console.log(
      `[1980] ${d.ds} ${d.title} (${fileCode}): ${String(a.streets)} streets; rss ${mb(sampleRss())}`,
    );
  }
  build.endCounties();

  const disc = join(work, "disc");
  rmSync(disc, { recursive: true, force: true });
  mkdirSync(disc, { recursive: true });
  const stateList = [...states].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const r = build.buildStreets(disc, stateList, (m) => {
    console.log(`[1980] ${m}`);
  });
  const volumeLabel = `${VOLUME_LABEL} 1980`;
  const meta = discMeta({
    format: "street",
    year: 1980,
    volumeLabel,
    bbox: build.bbox,
    builtFrom: `GBF/DIME 1980 (ICPSR 8378), ${String(files.length - leftOut.length)} metropolitan areas (our reader; NAD83)`,
    states: stateList,
    classes: r.classes,
    codes: "dime",
    routing: false,
  });
  writeFileSync(join(disc, "meta.json"), gzip(new TextEncoder().encode(JSON.stringify(meta))));

  mkdirSync(dirname(out), { recursive: true });
  for (const p of [out, `${out}.json`]) rmSync(p, { force: true });
  writeIsoReplacing({ volumeLabel, dir: disc, out });
  const bytes = statSync(out).size;
  const sha256 = sha256File(out);
  const { quirks: buildQuirks, byCfcc, ...rest } = build.totals;
  const record = {
    year: 1980,
    source: "icpsr-8378",
    codes: "dime",
    sources: {
      collection: "ICPSR 8378, Geographic Base File/Dual Independent Map Encoding (GBF/DIME), 1980",
      doi: "10.3886/ICPSR08378",
      nara: null,
      codebook: { file: "08378-Codebook.pdf", sha256: dict.source.sha256, md5: dict.source.md5 },
      root,
      files,
    },
    bytes,
    sha256,
    parts: r.parts,
    counts: sortKeys({
      areas: files.length - leftOut.length,
      leftOut,
      streets,
      byNonStreetCode: byCode,
      ...rest,
      byCode: byCfcc,
      quirks: { ...quirks, ...buildQuirks },
      states: stateList,
      streetTiles: r.pass.tiles,
      drawnOnlyChains: r.pass.drawnOnly,
      duplicatesMerged: r.pass.merge.duplicates,
      addressEntries: r.addressEntries,
      addressDropped: r.addressDropped,
    }),
    peakRssMb: peakRssMb(),
    stages: build.clock.report(),
  };
  writeFileSync(`${out}.json`, JSON.stringify(record, null, 2) + "\n");
  console.log(
    `[1980] WROTE ${out} ${mb(bytes)} sha256 ${sha256}; peak rss ${String(record.peakRssMb)} MB`,
  );
  const cd = cdVerdict(bytes, false);
  if (!cd.ok) {
    console.error(`${basename(out)} ${cd.line ?? ""}`);
    rmSync(out, { force: true });
    process.exitCode = 1;
  }
  if (keepWork) console.log(`[1980] kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}

if (import.meta.main) {
  try {
    main();
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
}
