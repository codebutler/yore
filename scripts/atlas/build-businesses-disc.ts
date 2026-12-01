// scripts/atlas/build-businesses-disc.ts
// Builds the "Atlas Businesses" overlay disc (pkgId atlas-businesses; spec
// docs/superpowers/specs/2026-11-22-atlas-businesses-design.md) from the
// phone-directory dumps on the NAS. Four passes, each its own command so a
// national run can be resumed and spread over processes:
//
//   1. bun scripts/atlas/businesses/ingest.ts --year <Y> --work <dir>
//        stream a year's dumps; business rows spill by state (residential
//        rows are counted and dropped inside read.ts, never written)
//   2. bun scripts/atlas/businesses/geo.ts --work <dir> --year <Y> --state <ST> --disc 1992=<iso> …
//        place one (year, state)'s listings on the street discs
//   3. bun scripts/atlas/businesses/state.ts --work <dir> --state <ST>
//        join a state's years into one entry per business
//   4. bun scripts/atlas/build-businesses-disc.ts --work <dir> --out <iso> [--states CT]
//        tile every state's entries into the disc:
//
//   /meta.json                  gzip JSON { format: "businesses", businesses: BusinessesMeta }
//   /businesses/tiles.bin       "ATB1" (apps/atlas/businesses/format.ts)
//
// and beside the ISO, <iso>.json: the build report (sizes, sha256, counts
// per year and precision, unmatched listings). Deterministic: the same work
// directory gives the same bytes.

import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { deflateRawSync, gunzipSync, gzipSync } from "node:zlib";
import {
  BASE_DEG,
  BUSINESS_YEARS,
  MAX_LEVEL,
  TILE_TARGET,
  encodeTile,
  encodeTileDirectory,
  tileSide,
  type BusinessRow,
  type BusinessYear,
  type BusinessesMeta,
} from "../../apps/atlas/businesses/format.ts";
import { buildIsoFromDir } from "../lib/iso-builder.ts";
import type { EntryRow, StateCounts } from "./businesses/state.ts";

export const VOLUME_LABEL = "Atlas Businesses";
/** Level-0 cells per side of a build bucket (2°). */
const SUPER_CELLS = 10;

/**
 * The years whose directories cover a state: those listing at least a
 * quarter of its busiest year's count. A year with a handful of strays (one
 * Alabama row in the 1998 Northeast export) does not cover it, or every
 * other Alabama business would vanish from a 1998 map (spec ruling 2).
 */
export function coveredYears(counts: Pick<StateCounts, "years">): BusinessYear[] {
  const n = (y: number) => counts.years[String(y)]?.listings ?? 0;
  const most = Math.max(0, ...BUSINESS_YEARS.map(n));
  return BUSINESS_YEARS.filter((y) => n(y) > 0 && n(y) >= most / 4);
}

/** Appends a file's bytes to another, in chunks. */
function appendBlocks(to: string, from: string): void {
  const fd = openSync(from, "r");
  const buf = Buffer.alloc(1 << 22);
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      appendFileSync(to, buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
}

/** A file's sha256, read in chunks. */
function sha256OfFile(path: string): string {
  const h = createHash("sha256");
  const fd = openSync(path, "r");
  const buf = Buffer.alloc(1 << 22);
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return h.digest("hex");
}
export const TILES_FILE = "businesses/tiles.bin";

const HEADINGS = JSON.parse(
  readFileSync(join(import.meta.dir, "businesses/data/sic-headings.json"), "utf8"),
) as { headings6: Record<string, string>; headings4: Record<string, string> };

/** An entry row of state `st` as the writer's row. */
export function rowOf(st: string, r: EntryRow): BusinessRow {
  const [name, street, city, zip, phone, sic, years, lon, lat, prec, source, sp, since, fax] = r;
  return {
    name,
    street,
    city,
    st,
    zip,
    phone,
    ...(fax ? { fax } : {}),
    sic,
    years,
    lon,
    lat,
    prec,
    src: sp >= 0 ? (source === 2002 ? 4 : 3) : source === 1992 ? 0 : source === 1999 ? 1 : 2,
    spc: sp,
    since,
  };
}

const cmpRow = (a: BusinessRow, b: BusinessRow) =>
  a.name < b.name
    ? -1
    : a.name > b.name
      ? 1
      : a.lon - b.lon || a.lat - b.lat || (a.street < b.street ? -1 : a.street > b.street ? 1 : 0);

/**
 * A level-0 cell's rows cut into tiles: a tile holding more than
 * TILE_TARGET rows is split in four, down to MAX_LEVEL. Rows are in 1e-5°.
 */
export function cutTiles(
  rows: BusinessRow[],
  level: number,
  tx: number,
  ty: number,
): { level: number; tx: number; ty: number; rows: BusinessRow[] }[] {
  if (rows.length <= TILE_TARGET || level >= MAX_LEVEL) return [{ level, tx, ty, rows }];
  const half = tileSide(level + 1) * 1e5;
  const kids: BusinessRow[][] = [[], [], [], []];
  for (const r of rows) {
    const cx = Math.floor(r.lon / half) - tx * 2;
    const cy = Math.floor(r.lat / half) - ty * 2;
    kids[(cy > 0 ? 2 : 0) + (cx > 0 ? 1 : 0)]?.push(r);
  }
  return kids.flatMap((k, i) =>
    k.length ? cutTiles(k, level + 1, tx * 2 + (i & 1), ty * 2 + (i >> 1)) : [],
  );
}

export interface BuildReport {
  bytes: number;
  sha256: string;
  tilesBytes: number;
  tiles: number;
  entries: number;
  bytesPerEntry: number;
  states: string[];
  coverage: Record<string, BusinessYear[]>;
  perYear: Record<
    string,
    {
      listings: number;
      interpolated: number;
      street: number;
      zip4: number;
      zip: number;
      unmatched: number;
    }
  >;
  entriesPerYear: Record<string, number>;
  unplacedEntries: number;
}

/** Builds the disc from <work>/out (state.ts's output) into `out`. */
export function buildBusinessesDisc(opts: {
  work: string;
  out: string;
  states?: string[];
}): BuildReport {
  const outDir = join(opts.work, "out");
  const states = (
    opts.states ??
    readdirSync(outDir)
      .filter((f) => f.endsWith(".jsonl.gz"))
      .map((f) => f.slice(0, 2))
  )
    .slice()
    .sort();
  // Pass 1: every entry, by 2° super-cell, into bucket files (a national run
  // never holds every row at once).
  const coverage: Record<string, BusinessYear[]> = {};
  const perYear: BuildReport["perYear"] = {};
  const entriesPerYear: Record<string, number> = {};
  let unplacedEntries = 0;
  let entries = 0;
  const side = BASE_DEG * 1e5;
  const superSide = side * SUPER_CELLS;
  const buckets = `${opts.out}.buckets`;
  rmSync(buckets, { recursive: true, force: true });
  mkdirSync(buckets, { recursive: true });
  const pending = new Map<string, string[]>();
  const flush = (k: string) => {
    const lines = pending.get(k);
    if (lines?.length) appendFileSync(join(buckets, `${k}.tsv`), `${lines.join("\n")}\n`);
    pending.set(k, []);
  };
  for (const st of states) {
    const counts = JSON.parse(readFileSync(join(outDir, `${st}.json`), "utf8")) as StateCounts;
    coverage[st] = coveredYears(counts);
    unplacedEntries += counts.unplacedEntries;
    for (const [y, c] of Object.entries(counts.years)) {
      const p = (perYear[y] ??= {
        listings: 0,
        interpolated: 0,
        street: 0,
        zip4: 0,
        zip: 0,
        unmatched: 0,
      });
      p.listings += c.listings;
      p.interpolated += c.interpolated;
      p.street += c.street;
      p.zip4 += c.zip4;
      p.zip += c.zip;
      p.unmatched += c.unmatched;
    }
    const text = gunzipSync(readFileSync(join(outDir, `${st}.jsonl.gz`))).toString("utf8");
    for (const line of text.split("\n")) {
      if (!line) continue;
      const r = JSON.parse(line) as EntryRow;
      entries++;
      for (const [i, y] of BUSINESS_YEARS.entries())
        if ((r[6] >> i) & 1) entriesPerYear[String(y)] = (entriesPerYear[String(y)] ?? 0) + 1;
      const k = `${String(Math.floor(r[7] / superSide))}_${String(Math.floor(r[8] / superSide))}`;
      let list = pending.get(k);
      if (!list) pending.set(k, (list = []));
      list.push(`${st}\t${line}`);
      if (list.length >= 20_000) flush(k);
    }
  }
  for (const k of pending.keys()) flush(k);
  pending.clear();

  // Pass 2: super-cell by super-cell (south to north, west to east), each
  // cut into level-0 cells and tiles; blocks go to a data file in order.
  const supers = readdirSync(buckets)
    .map((f) => f.replace(/\.tsv$/, ""))
    .sort((a, b) => {
      const [ax = 0, ay = 0] = a.split("_").map(Number);
      const [bx = 0, by = 0] = b.split("_").map(Number);
      return ay - by || ax - bx;
    });
  const dataPath = join(buckets, "blocks.bin");
  const dir: { level: number; tx: number; ty: number; count: number; length: number }[] = [];
  const out = openSync(dataPath, "w");
  let tilesBytes = 0;
  for (const k of supers) {
    const cells = new Map<string, BusinessRow[]>();
    for (const line of readFileSync(join(buckets, `${k}.tsv`), "utf8").split("\n")) {
      if (!line) continue;
      const tab = line.indexOf("\t");
      const row = rowOf(line.slice(0, tab), JSON.parse(line.slice(tab + 1)) as EntryRow);
      const ck = `${String(Math.floor(row.lon / side))},${String(Math.floor(row.lat / side))}`;
      let list = cells.get(ck);
      if (!list) cells.set(ck, (list = []));
      list.push(row);
    }
    rmSync(join(buckets, `${k}.tsv`));
    const keys = [...cells.keys()].sort((a, b) => {
      const [ax = 0, ay = 0] = a.split(",").map(Number);
      const [bx = 0, by = 0] = b.split(",").map(Number);
      return ay - by || ax - bx;
    });
    for (const ck of keys) {
      const [tx = 0, ty = 0] = ck.split(",").map(Number);
      for (const t of cutTiles(cells.get(ck) ?? [], 0, tx, ty)) {
        t.rows.sort(cmpRow);
        const block = deflateRawSync(JSON.stringify(encodeTile(t.rows, states)), { level: 9 });
        writeSync(out, block);
        tilesBytes += block.length;
        dir.push({
          level: t.level,
          tx: t.tx,
          ty: t.ty,
          count: t.rows.length,
          length: block.length,
        });
      }
    }
  }
  closeSync(out);
  const head = encodeTileDirectory(dir);
  tilesBytes += head.length;
  const meta: { format: "businesses"; businesses: BusinessesMeta } = {
    format: "businesses",
    businesses: {
      tiles: TILES_FILE,
      states,
      coverage,
      headings6: HEADINGS.headings6,
      headings4: HEADINGS.headings4,
      count: entries,
    },
  };
  const stage = `${opts.out}.stage`;
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(join(stage, "businesses"), { recursive: true });
  writeFileSync(join(stage, "meta.json"), gzipSync(JSON.stringify(meta), { level: 9 }));
  writeFileSync(join(stage, TILES_FILE), head);
  appendBlocks(join(stage, TILES_FILE), dataPath);
  rmSync(buckets, { recursive: true, force: true });
  buildIsoFromDir({
    volumeLabel: VOLUME_LABEL,
    dir: stage,
    out: `${opts.out}.tmp`,
    joliet: true,
    rockRidge: true,
  });
  rmSync(stage, { recursive: true, force: true });
  renameSync(`${opts.out}.tmp`, opts.out);
  const report: BuildReport = {
    bytes: statSync(opts.out).size,
    sha256: sha256OfFile(opts.out),
    tilesBytes,
    tiles: dir.length,
    entries,
    bytesPerEntry: Number((tilesBytes / Math.max(1, entries)).toFixed(1)),
    states,
    coverage,
    perYear,
    entriesPerYear,
    unplacedEntries,
  };
  writeFileSync(`${opts.out}.json`, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = (k: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const work = opt("--work");
  const out = opt("--out");
  if (!work || !out)
    throw new Error("usage: build-businesses-disc.ts --work <dir> --out <iso> [--states CT,RI]");
  if (!existsSync(join(work, "out"))) throw new Error(`${work}/out: run state.ts first`);
  const st = opt("--states");
  const t0 = performance.now();
  const r = buildBusinessesDisc({ work, out, states: st ? st.split(",") : undefined });
  console.log(
    `${out}: ${String(r.bytes)} bytes, ${String(r.entries)} entries, ${String(r.tiles)} tiles, ` +
      `${String(r.bytesPerEntry)} B/entry, sha256 ${r.sha256}, ${String(Math.round(performance.now() - t0))} ms`,
  );
}
