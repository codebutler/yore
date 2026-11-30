// scripts/atlas/build-tiger94-edition.mjs
// Builds the 1994 edition disc (atlas-1994) from Strategic Mapping's GCBUILD
// 3.0 street files, the geocoder data ABI shipped on its 1996 STREETS disc,
// built from TIGER/Line 1994 (each file's header: "TIGER 94"). Every street
// of every state and DC, with its name and address ranges, on the street
// disc format with no routing (docs/superpowers/specs/2026-11-24-atlas-
// tiger94.md):
//
//   /meta.json              gzip JSON: format "street", datum NAD83, no
//                           `routing`, tiger {year 1994, codes "ghp", streets,
//                           places, highways, address, classes}
//   /streets.bin            every street by 0.05° home tile, names per 0.5° bucket
//   /lines.bin              the overview: Interstates, highways and state routes
//   /address/<ss>.bin       address shards, v3 ("ATA3"), found by ZIP code
//   /places.json.gz         the ZIP codes, and the towns: the Postal Service's
//                           names for them, from the disc's city table
//                           GC_CTYST.DB (tiger94/ctyst.ts), each with its ZIPs
//   /find/highways.json.gz  empty: no road classes, no highway rows
//
// The ISO is checked against its pinned sha256 before anything is read; each
// `<fips>.GHP` is extracted with xorriso, its header must name TIGER 94, and
// every 8 KB block must decode as a data page or be one of the file's index
// blocks (ghp.ts `decodePage` reports why a block is not a page; the record
// counts them by reason).
//
//   bun scripts/atlas/build-tiger94-edition.mjs --iso <STREETS.iso> \
//     [--states all|09,11] [--out data/atlas/_dist/atlas-1994.iso] \
//     [--work <dir>] [--keep-work]
//
// The source lives on the owner's NAS (/Volumes/mediaz/Data/Phonebooks/
// Sources/PhoneDisc 1997 2nd Edition/STREETS.iso); CI cannot fetch it.
// Never uploads anything.

/** @import {GhpItem} from "./tiger94/ghp.ts" */
import { VOLUME_LABEL } from "../build-atlas-data-iso.mjs";
import { TILE_DEG } from "../../apps/atlas/tiger/format.ts";
import { BUCKET_DEG } from "./tiger/buckets.ts";
import { TigerDiscBuild, cdVerdict, discMeta, gzip, peakRssMb, sampleRss } from "./tiger/disc.ts";
import { writeIsoReplacing } from "./tiger/iso-out.mjs";
import { sha256File } from "./tiger/archive.mjs";
import { STATE_NAMES } from "./tiger/states.ts";
import { STATE_ABBR } from "../../apps/atlas/states.ts";
import { decodePage, PAGE_BYTES } from "./tiger94/ghp.ts";
import { assembleGhp } from "./tiger94/assemble.ts";
import {
  chainsByZip,
  indexCityRows,
  mapTownKeys,
  postalTowns,
  readCityTable,
} from "./tiger94/ctyst.ts";
import { expandSzdd } from "./tiger94/szdd.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

/** The STREETS disc: ABI, "BUSINESS AMERICA ON CD-ROM 1996", mastered 1996-08-21. */
export const STREETS_ISO_SHA256 =
  "37a4f8e54c2a521bbfe18eabfb88b315feef5a86115653e116f66313a60a4ae5";

/** GC_CTYST.DB expanded from the disc's GC_CTYST.DB_: its sha256 and record count. */
export const CITY_TABLE_SHA256 = "fff71cd9e73359e9f29c5244f87ec7b7f6f3391336a507633b514a5c2f0d36df";
export const CITY_TABLE_RECORDS = 74001;

/** @param {number} n */
const mb = (n) =>
  n < 1048576 ? `${String(Math.round(n / 1024))} KB` : `${String(Math.round(n / 1048576))} MB`;

/** @param {Record<string, number>} into
 * @param {Record<string, number>} from */
function addCounts(into, from) {
  for (const [k, n] of Object.entries(from)) into[k] = (into[k] ?? 0) + n;
}

/** The text header every GHP file opens with, up to its 0x1a. @param {Uint8Array} b */
function ghpHeader(b) {
  const end = b.indexOf(0x1a);
  return Buffer.from(b.subarray(0, end < 0 ? 0 : end))
    .toString("latin1")
    .split(/\r?\n|\r/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function main() {
  const argv = process.argv.slice(2);
  /** @param {string} k */
  const arg = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const isoArg = arg("--iso");
  if (!isoArg) throw new Error("--iso <STREETS.iso> is required");
  const iso = resolve(isoArg);
  const statesArg = arg("--states") ?? "all";
  const out = resolve(arg("--out") ?? "data/atlas/_dist/atlas-1994.iso");
  const keepWork = argv.includes("--keep-work");
  const work = arg("--work") ?? mkdtempSync(join(tmpdir(), "atlas-1994-"));
  mkdirSync(work, { recursive: true });

  const isoSha = sha256File(iso);
  if (isoSha !== STREETS_ISO_SHA256)
    throw new Error(`${iso}: sha256 ${isoSha}, not the STREETS disc's ${STREETS_ISO_SHA256}`);
  const wanted =
    statesArg === "all"
      ? Object.keys(STATE_NAMES)
          .filter((s) => Number(s) <= 56)
          .sort()
      : statesArg.split(",");
  for (const s of wanted)
    if (STATE_NAMES[s] === undefined) throw new Error(`--states: ${s} is not a state FIPS code`);

  const build = new TigerDiscBuild({
    year: 1994,
    work,
    codes: "ghp",
    bucketDeg: BUCKET_DEG,
    tileDeg: TILE_DEG,
  });
  const src = join(work, "ghp");
  mkdirSync(src, { recursive: true });

  /** Extract and expand a pinned source file's SZDD stream. @param {string} name */
  const readCompressed = (name) => {
    const path = join(src, name);
    const x = spawnSync(
      "xorriso",
      ["-osirrox", "on", "-indev", iso, "-extract", `/${name}`, path],
      {
        encoding: "utf8",
      },
    );
    if (x.status !== 0) throw new Error(`xorriso: could not extract /${name}: ${x.stderr}`);
    const bytes = expandSzdd(new Uint8Array(readFileSync(path))).bytes;
    rmSync(path, { force: true });
    return bytes;
  };
  const ctyst = readCompressed("GC_CTYST.DB_");
  const ctystSha = createHash("sha256").update(ctyst).digest("hex");
  if (ctystSha !== CITY_TABLE_SHA256)
    throw new Error(`GC_CTYST.DB: sha256 ${ctystSha}, not ${CITY_TABLE_SHA256}`);
  const cityTable = readCityTable(ctyst);
  if (cityTable.rows.length + cityTable.deleted !== CITY_TABLE_RECORDS)
    throw new Error(
      `GC_CTYST.DB: ${String(cityTable.rows.length)} records, not ${String(CITY_TABLE_RECORDS)}`,
    );
  const cityIndex = indexCityRows(cityTable.rows);
  const mapNames = new Set(
    ["MINPLA", "TOPPLA", "TOP100"].flatMap((layer) => [
      ...mapTownKeys(readCompressed(`${layer}.AI_`), readCompressed(`${layer}.AG_`)),
    ]),
  );
  const towns = {
    localities: 0,
    displayed: 0,
    zipsWithoutTown: 0,
    /** @type {Record<string, string[]>} */
    crossStateZips: {},
  };
  /** @type {object[]} */
  const files = [];
  /** @type {Record<string, number>} */
  const items = {};
  /** @type {Record<string, number>} */
  const nonPages = {};
  /** @type {Record<string, number>} */
  const byCode = {};
  const totals = {
    chains: 0,
    copiesMerged: 0,
    railroads: 0,
    alternates: 0,
    standalone: 0,
    repeatedRanges: 0,
    collapsed: 0,
    collapsedRanges: 0,
    ranges: 0,
  };
  /** @type {string[]} */
  const states = [];
  /** @type {{state: string, page: number, item: number, vertex: [number, number]}[]} */
  const offGrid = [];
  for (const st of wanted) {
    const name = `${String(Number(st))}.GHP`;
    const path = join(src, name);
    const x = spawnSync(
      "xorriso",
      ["-osirrox", "on", "-indev", iso, "-extract", `/${name}`, path],
      {
        encoding: "utf8",
      },
    );
    if (x.status !== 0) throw new Error(`xorriso: could not extract /${name}: ${x.stderr}`);
    const bytes = new Uint8Array(readFileSync(path));
    const header = ghpHeader(bytes);
    if (!header.includes("TIGER 94"))
      throw new Error(`${name}: its header does not name TIGER 94: ${JSON.stringify(header)}`);
    if (bytes.length % PAGE_BYTES !== 0)
      throw new Error(`${name}: ${String(bytes.length)} bytes, not whole 8 KB blocks`);
    /** @type {GhpItem[]} */
    const list = [];
    let pages = 0;
    for (let p = 0; p * PAGE_BYTES < bytes.length; p++) {
      const r = decodePage(bytes.subarray(p * PAGE_BYTES, (p + 1) * PAGE_BYTES), p);
      if (!r.ok) {
        nonPages[r.reason] = (nonPages[r.reason] ?? 0) + 1;
        continue;
      }
      pages++;
      for (const it of r.items) list.push(it);
    }
    const a = assembleGhp(list, st);
    const byZip = chainsByZip(a.assembled.chains);
    const abbr = STATE_ABBR[STATE_NAMES[st] ?? ""];
    if (abbr === undefined) throw new Error(`state ${st}: no postal abbreviation`);
    const t = postalTowns(st, abbr, cityIndex, byZip, mapNames);
    a.assembled.localities = t.localities;
    towns.localities += t.localities.length;
    towns.displayed += t.localities.filter((l) => l.postalTown).length;
    towns.zipsWithoutTown += t.zipsWithoutTown;
    if (t.crossStateZips.length) towns.crossStateZips[st] = t.crossStateZips;
    addCounts(items, a.items);
    addCounts(byCode, a.byCode);
    totals.chains += a.chains;
    totals.copiesMerged += a.copiesMerged;
    totals.railroads += a.railroads;
    totals.alternates += a.alternates;
    totals.standalone += a.standalone;
    totals.repeatedRanges += a.repeatedRanges;
    totals.collapsed += a.collapsed;
    totals.collapsedRanges += a.collapsedRanges;
    for (const o of a.offGrid) offGrid.push({ state: st, ...o });
    for (const c of a.assembled.chains) totals.ranges += c.ranges.length;
    build.addAssembled(st, "000", a.assembled);
    states.push(st);
    files.push({
      file: name,
      state: st,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      header,
      pages,
      items: list.length,
      chains: a.chains,
      towns: t.localities.length,
    });
    rmSync(path, { force: true });
    console.log(
      `[1994] ${name} ${STATE_NAMES[st] ?? st}: ${String(pages)} pages, ${String(list.length)} items, ${String(a.chains)} chains; rss ${mb(sampleRss())}`,
    );
  }
  build.endCounties();

  const disc = join(work, "disc");
  rmSync(disc, { recursive: true, force: true });
  mkdirSync(disc, { recursive: true });
  const r = build.buildStreets(disc, states, (m) => {
    console.log(`[1994] ${m}`);
  });
  const volumeLabel = `${VOLUME_LABEL} 1994`;
  const meta = discMeta({
    format: "street",
    year: 1994,
    volumeLabel,
    bbox: build.bbox,
    builtFrom: `TIGER/Line 1994, as Strategic Mapping's GCBUILD 3.0 geocoder files on ABI's 1996 STREETS disc, states ${statesArg} (our reader; NAD83)`,
    states,
    classes: r.classes,
    codes: "ghp",
    routing: false,
  });
  writeFileSync(join(disc, "meta.json"), gzip(new TextEncoder().encode(JSON.stringify(meta))));

  mkdirSync(dirname(out), { recursive: true });
  for (const p of [out, `${out}.json`]) rmSync(p, { force: true });
  writeIsoReplacing({ volumeLabel, dir: disc, out });
  const bytes = statSync(out).size;
  const sha256 = sha256File(out);
  const record = {
    year: 1994,
    source: {
      kind: "ghp",
      disc: "ABI STREETS (BUSINESS AMERICA ON CD-ROM 1996), mastered 1996-08-21",
      iso: basename(iso),
      isoSha256: isoSha,
      builtBy: "Strategic Mapping GCBUILD 3.0, August 1996, from TIGER/Line 1994",
      cityTable: {
        file: "GC_CTYST.DB",
        sha256: ctystSha,
        records: CITY_TABLE_RECORDS,
        deleted: cityTable.deleted,
      },
      files,
    },
    states: statesArg,
    routing: false,
    bytes,
    sha256,
    parts: r.parts,
    counts: {
      items,
      nonPageBlocks: nonPages,
      ...totals,
      offGrid,
      byCode,
      towns,
      streetTiles: r.pass.tiles,
      drawnOnlyChains: r.pass.drawnOnly,
      duplicatesMerged: r.pass.merge.duplicates,
      addressEntries: r.addressEntries,
      addressDropped: r.addressDropped,
    },
    peakRssMb: peakRssMb(),
    stages: build.clock.report(),
  };
  writeFileSync(`${out}.json`, JSON.stringify(record, null, 2) + "\n");
  console.log(
    `[1994] WROTE ${out} ${mb(bytes)} sha256 ${sha256}; streets.bin ${mb(r.parts.streets)}; peak rss ${String(record.peakRssMb)} MB`,
  );
  const cd = cdVerdict(bytes, false);
  if (!cd.ok) {
    console.error(`${basename(out)} ${cd.line ?? ""}`);
    rmSync(out, { force: true });
    process.exitCode = 1;
  }
  if (keepWork) console.log(`[1994] kept ${work}`);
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
