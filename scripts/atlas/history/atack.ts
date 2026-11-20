// Jeremy Atack's three transport layers (railroads, canals, steamboat rivers)
// as dated HistoryFeatures. Every shape is one part per feature, in Albers
// (the .prj says so) converted to integer microdegrees. Years are checked
// against [1600, 2100]; `2100` is Atack's "still open" and is stored as null.
// Blank years never occur in the files, so a blank throws, naming the layer and
// row. Pure and headless.

import { assertFields, type DbfValue } from "../shp/dbf.ts";
import type { Shapefile } from "../shp/shapefile.ts";
import { toLonLat } from "../shp/albers.ts";
import type { HistoryFeature, HistoryLayer } from "../../../apps/atlas/history/format.ts";

/** Atack's and Newberry's "still in force" year. */
export const OPEN_ENDED = 2100;
export const MIN_YEAR = 1600;

/** A year of `layer` row `i` (record i+1), checked. */
export function checkedYear(
  v: DbfValue | undefined,
  layer: string,
  field: string,
  i: number,
): number {
  if (typeof v !== "number" || !Number.isInteger(v))
    throw new Error(
      `${layer}: record ${String(i + 1)} has no whole-number ${field} (${String(v)})`,
    );
  if (v < MIN_YEAR || v > OPEN_ENDED)
    throw new Error(
      `${layer}: record ${String(i + 1)} ${field} ${String(v)} is outside ${String(MIN_YEAR)}..${String(OPEN_ENDED)}`,
    );
  return v;
}

/** What a layer reader counts as it goes, for the build report. */
export interface PartStats {
  /** Parts with fewer than two distinct points after rounding to µdeg, skipped. */
  degenerate: number;
}

/** Counters of the steamboat reader: its PartStats and the STEAMBOAT_QUIRKS rows it applied. */
export interface SteamboatStats extends PartStats {
  quirks: (keyof typeof STEAMBOAT_QUIRKS)[];
}

/**
 * Each part of each shape as one closed-or-open line of µdeg points, with
 * consecutive duplicates (made by rounding) removed. A part with fewer than
 * two distinct points draws nothing and is skipped.
 */
export function partLines(s: Shapefile, i: number, stats?: PartStats): [number, number][][] {
  const to = toLonLat(s.crs);
  const out: [number, number][][] = [];
  for (const part of s.shapes[i]?.parts ?? []) {
    const line: [number, number][] = [];
    for (let k = 0; k + 1 < part.length; k += 2) {
      const [lon, lat] = to(part[k] as number, part[k + 1] as number);
      const p: [number, number] = [Math.round(lon * 1e6), Math.round(lat * 1e6)];
      const q = line[line.length - 1];
      if (!q || q[0] !== p[0] || q[1] !== p[1]) line.push(p);
    }
    if (line.length >= 2) out.push(line);
    else if (stats) stats.degenerate++;
  }
  return out;
}

function* layerFeatures(
  s: Shapefile,
  layer: HistoryLayer,
  what: string,
  from: string,
  until: string | null,
  stats?: PartStats,
): Generator<HistoryFeature> {
  assertFields(s.table, until ? [from, until] : [from], what);
  for (let i = 0; i < s.table.count; i++) {
    const row = s.table.row(i);
    const f = checkedYear(row[from], what, from, i);
    const u = until ? checkedYear(row[until], what, until, i) : OPEN_ENDED;
    for (const line of partLines(s, i, stats))
      yield { layer, from: f, until: u === OPEN_ENDED ? null : u, building: null, line };
  }
}

/** Atack's railroads, one row at a time (the build streams them into the encoder). */
export function railroadFeatures(s: Shapefile, stats?: PartStats): Generator<HistoryFeature> {
  return layerFeatures(s, "rail", "rail", "InOpBy", null, stats);
}

/** Atack's railroads: `InOpBy` is the year a line was in operation by; never closed. */
export function railroads(s: Shapefile): HistoryFeature[] {
  return [...railroadFeatures(s)];
}

/** Atack's canals, one row at a time. */
export function canalFeatures(s: Shapefile, stats?: PartStats): Generator<HistoryFeature> {
  return layerFeatures(s, "canal", "canal", "OPENED", "CLOSED", stats);
}

/** Atack's 19th-century canals: `OPENED` to `CLOSED` (2100 = still open). */
export function canals(s: Shapefile): HistoryFeature[] {
  return [...canalFeatures(s)];
}

/**
 * Two rows of the real steamboat file are wrong on their face, found by
 * running the reader over the whole mirrored file. Each is matched exactly
 * (name and both years), so a corrected or different file fails the build
 * again instead of being "fixed" here:
 *  - "Missouri River" (Franklin) START 1819, END 2101: one past 2100, the
 *    file's own "still navigated" (185 rows); read as 2100.
 *  - "Youghiogheny Navigation" START 1866, END 1848: ends before it starts, and
 *    which year is wrong cannot be told. It is never drawn, and exported so
 *    the build report can name it.
 */
export const STEAMBOAT_QUIRKS = {
  missouriEnd: { name: "Missouri River", start: 1819, end: 2101 },
  youghiogheny: { name: "Youghiogheny Navigation", start: 1866, end: 1848 },
} as const;

/** Atack's steamboat rivers, one row at a time; `stats.quirks` names each quirk row applied. */
export function* steamboatFeatures(
  s: Shapefile,
  stats?: SteamboatStats,
): Generator<HistoryFeature> {
  assertFields(s.table, ["NAME", "START", "END"], "steamboat");
  const q = STEAMBOAT_QUIRKS;
  for (let i = 0; i < s.table.count; i++) {
    const row = s.table.row(i);
    const is = (x: { name: string; start: number; end: number }) =>
      row["NAME"] === x.name && row["START"] === x.start && row["END"] === x.end;
    if (is(q.youghiogheny)) {
      stats?.quirks.push("youghiogheny");
      continue;
    }
    const missouri = is(q.missouriEnd);
    if (missouri) stats?.quirks.push("missouriEnd");
    const f = checkedYear(row["START"], "steamboat", "START", i);
    const raw = missouri ? OPEN_ENDED : checkedYear(row["END"], "steamboat", "END", i);
    if (raw < f)
      throw new Error(
        `steamboat: record ${String(i + 1)} ends (${String(raw)}) before it starts (${String(f)})`,
      );
    for (const line of partLines(s, i, stats))
      yield {
        layer: "steamboat",
        from: f,
        until: raw === OPEN_ENDED ? null : raw,
        building: null,
        line,
      };
  }
}

/** Atack's steamboat-navigated rivers: `START` to `END` (2100 = still navigated). */
export function steamboatRivers(s: Shapefile): HistoryFeature[] {
  return [...steamboatFeatures(s)];
}
