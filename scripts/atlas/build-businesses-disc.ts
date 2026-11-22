// scripts/atlas/build-businesses-disc.ts
// Builds the "Atlas Businesses" overlay disc (pkgId atlas-businesses; spec
// docs/superpowers/specs/2026-11-22-atlas-businesses-design.md) from the
// phone-directory dumps on the NAS. Three passes, each its own command so a
// national run can be resumed and spread over processes:
//
//   1. bun scripts/atlas/businesses/ingest.ts --year <Y> --work <dir>
//        stream a year's dumps; business rows spill by state (residential
//        rows are counted and dropped inside read.ts, never written)
//   2. bun scripts/atlas/businesses/state.ts --work <dir> --state <ST> --disc 1992=<iso> …
//        geocode a state's listings on the street discs and join years
//   3. bun scripts/atlas/build-businesses-disc.ts --work <dir> --out <iso> [--states CT]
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
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { deflateRawSync, gunzipSync, gzipSync } from "node:zlib";
import {
  BASE_DEG,
  BUSINESS_YEARS,
  MAX_LEVEL,
  TILE_TARGET,
  encodeTile,
  encodeTiles,
  tileSide,
  type BusinessRow,
  type BusinessYear,
  type BusinessesMeta,
} from "../../apps/atlas/businesses/format.ts";
import { buildIsoFromDir } from "../lib/iso-builder.ts";
import type { EntryRow, StateCounts } from "./businesses/state.ts";

export const VOLUME_LABEL = "Atlas Businesses";
export const TILES_FILE = "businesses/tiles.bin";

const HEADINGS = JSON.parse(
  readFileSync(join(import.meta.dir, "businesses/data/sic-headings.json"), "utf8"),
) as { headings6: Record<string, string>; headings4: Record<string, string> };

/** An entry row of state `st` as the writer's row. */
export function rowOf(st: string, r: EntryRow): BusinessRow {
  const [name, street, city, zip, phone, sic, years, lon, lat, prec, source, sp, since] = r;
  return {
    name,
    street,
    city,
    st,
    zip,
    phone,
    sic,
    years,
    lon,
    lat,
    prec,
    src: sp >= 0 ? 3 : source === 1992 ? 0 : source === 1999 ? 1 : 2,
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
    { listings: number; interpolated: number; street: number; zip: number; unmatched: number }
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
  // Level-0 cells → rows. A national run holds every entry's row once here.
  const cells = new Map<string, BusinessRow[]>();
  const coverage: Record<string, BusinessYear[]> = {};
  const perYear: BuildReport["perYear"] = {};
  const entriesPerYear: Record<string, number> = {};
  let unplacedEntries = 0;
  let entries = 0;
  const side = BASE_DEG * 1e5;
  for (const st of states) {
    const counts = JSON.parse(readFileSync(join(outDir, `${st}.json`), "utf8")) as StateCounts;
    coverage[st] = BUSINESS_YEARS.filter((y) => (counts.years[String(y)]?.listings ?? 0) > 0);
    unplacedEntries += counts.unplacedEntries;
    for (const [y, c] of Object.entries(counts.years)) {
      const p = (perYear[y] ??= { listings: 0, interpolated: 0, street: 0, zip: 0, unmatched: 0 });
      p.listings += c.listings;
      p.interpolated += c.interpolated;
      p.street += c.street;
      p.zip += c.zip;
      p.unmatched += c.unmatched;
    }
    const text = gunzipSync(readFileSync(join(outDir, `${st}.jsonl.gz`))).toString("utf8");
    for (const line of text.split("\n")) {
      if (!line) continue;
      const row = rowOf(st, JSON.parse(line) as EntryRow);
      entries++;
      for (const [i, y] of BUSINESS_YEARS.entries())
        if ((row.years >> i) & 1) entriesPerYear[String(y)] = (entriesPerYear[String(y)] ?? 0) + 1;
      const k = `${String(Math.floor(row.lon / side))},${String(Math.floor(row.lat / side))}`;
      let list = cells.get(k);
      if (!list) cells.set(k, (list = []));
      list.push(row);
    }
  }
  const tiles: { level: number; tx: number; ty: number; count: number; block: Uint8Array }[] = [];
  const keys = [...cells.keys()].sort((a, b) => {
    const [ax = 0, ay = 0] = a.split(",").map(Number);
    const [bx = 0, by = 0] = b.split(",").map(Number);
    return ay - by || ax - bx;
  });
  for (const k of keys) {
    const [tx = 0, ty = 0] = k.split(",").map(Number);
    const rows = cells.get(k) ?? [];
    cells.delete(k);
    for (const t of cutTiles(rows, 0, tx, ty)) {
      t.rows.sort(cmpRow);
      const json = JSON.stringify(encodeTile(t.rows, states));
      tiles.push({
        level: t.level,
        tx: t.tx,
        ty: t.ty,
        count: t.rows.length,
        block: new Uint8Array(deflateRawSync(json, { level: 9 })),
      });
    }
  }
  const tileBytes = encodeTiles(tiles);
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
  writeFileSync(join(stage, TILES_FILE), tileBytes);
  buildIsoFromDir({
    volumeLabel: VOLUME_LABEL,
    dir: stage,
    out: `${opts.out}.tmp`,
    joliet: true,
    rockRidge: true,
  });
  rmSync(stage, { recursive: true, force: true });
  renameSync(`${opts.out}.tmp`, opts.out);
  const iso = readFileSync(opts.out);
  const report: BuildReport = {
    bytes: iso.length,
    sha256: createHash("sha256").update(iso).digest("hex"),
    tilesBytes: tileBytes.length,
    tiles: tiles.length,
    entries,
    bytesPerEntry: Number((tileBytes.length / Math.max(1, entries)).toFixed(1)),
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
