// The Newberry Library's Atlas of Historical County Boundaries: one polygon
// per county version, as closed dated lines. A version is in force in year Y
// when START_DATE ≤ Y-01-01 ≤ END_DATE (the timeline's cursor is a year, and a
// county line is drawn as it stood on 1 January). A version that spans no
// 1 January is never drawn and is counted. END_DATE ≥ 20001231 is the
// dataset's own end, stored as open-ended. WGS84 (the national Gen001 file) is
// treated as NAD83, as NHPN is (spec, Datum). Pure and headless.

import { assertFields } from "../shp/dbf.ts";
import type { Shapefile } from "../shp/shapefile.ts";
import type { HistoryFeature } from "../../../apps/atlas/history/format.ts";
import { OPEN_ENDED, MIN_YEAR, partLines, type PartStats } from "./atack.ts";

/** The dataset's last day: an END_DATE at or past it means "still in force". */
const DATASET_END = 20001231;

export interface CountyResult {
  features: HistoryFeature[];
  /** Versions that span no 1 January, so draw in no year. */
  noJan1: number;
  /** Versions read (rows). */
  versions: number;
}

function ymd(v: unknown, field: string, i: number): number {
  if (typeof v !== "number" || !Number.isInteger(v))
    throw new Error(`county: record ${String(i + 1)} has no ${field} (${String(v)})`);
  const y = Math.floor(v / 10000);
  const m = Math.floor(v / 100) % 100;
  const d = v % 100;
  if (y < MIN_YEAR || y > OPEN_ENDED || m < 1 || m > 12 || d < 1 || d > 31)
    throw new Error(
      `county: record ${String(i + 1)} ${field} ${String(v)} is not a date in ${String(MIN_YEAR)}..${String(OPEN_ENDED)}`,
    );
  return v;
}

/** The first year whose 1 January is ≥ START (`yyyymmdd`). */
export function firstJan1(start: number): number {
  const y = Math.floor(start / 10000);
  return start % 10000 === 101 ? y : y + 1;
}

/** The last year whose 1 January is ≤ END (`yyyymmdd`). */
function lastJan1(end: number): number {
  return Math.floor(end / 10000);
}

/** Counters of the county reader, filled as it goes. */
export interface CountyStats extends PartStats {
  /** Versions that span no 1 January, so draw in no year. */
  noJan1: number;
  /** Versions read (rows). */
  versions: number;
}

/** The county versions, one row at a time (the build streams them into the encoder). */
export function* countyFeatures(s: Shapefile, stats?: CountyStats): Generator<HistoryFeature> {
  assertFields(s.table, ["START_DATE", "END_DATE"], "county");
  for (let i = 0; i < s.table.count; i++) {
    if (stats) stats.versions++;
    const row = s.table.row(i);
    const start = ymd(row["START_DATE"], "START_DATE", i);
    const end = ymd(row["END_DATE"], "END_DATE", i);
    if (end < start)
      throw new Error(
        `county: record ${String(i + 1)} ends (${String(end)}) before it starts (${String(start)})`,
      );
    const from = firstJan1(start);
    const last = lastJan1(end);
    if (from > last) {
      if (stats) stats.noJan1++;
      continue;
    }
    const until = end >= DATASET_END ? null : last + 1;
    for (const line of partLines(s, i, stats)) {
      // A polygon ring is closed already; close it if a source ring is not.
      const a = line[0] as [number, number];
      const b = line[line.length - 1] as [number, number];
      if (a[0] !== b[0] || a[1] !== b[1]) line.push([a[0], a[1]]);
      yield { layer: "county", from, until, building: null, line };
    }
  }
}

export function countyVersions(s: Shapefile): CountyResult {
  const stats: CountyStats = { degenerate: 0, noJan1: 0, versions: 0 };
  const features = [...countyFeatures(s, stats)];
  return { features, noJan1: stats.noJan1, versions: stats.versions };
}
