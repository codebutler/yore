import { describe, expect, test } from "bun:test";
import { MATCH_RULES, type NamedChain } from "./road-match.ts";
import {
  compareRoutes,
  corridorTiles,
  longTripChanges,
  milesText,
  minutesText,
  slicePath,
} from "./route-changes.ts";
import type { RouteRun } from "./route-runs.ts";
import type { TigerClass } from "./tiger/classes.ts";

const LAT = 41_560_000;
const LON = -72_650_000;
const M_LAT = 1 / 0.111_319_49;
const M_LON = M_LAT / Math.cos((41.56 * Math.PI) / 180);
/** A point `e` metres east and `n` north of the origin, µdeg. */
const P = (e: number, n: number): [number, number] => [
  Math.round(LON + e * M_LON),
  Math.round(LAT + n * M_LAT),
];

function run(
  pts: [number, number][],
  name: string,
  identity: string,
  cls: TigerClass = "A4",
): RouteRun {
  let m = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] ?? P(0, 0);
    const b = pts[i] ?? P(0, 0);
    m += Math.hypot((b[0] - a[0]) / M_LON, (b[1] - a[1]) / M_LAT);
  }
  return { pts, meters: m, seconds: m / 15, name, cls, identity, label: name };
}
const chain = (r: RouteRun): NamedChain => ({
  pts: r.pts,
  cls: r.cls,
  identities: r.identity ? [r.identity] : [],
  road: { name: r.name },
});

// 2006: Main St, then the CT 9 bypass straight east. 1992: the same street
// filed as Old Main St, and no bypass: River Rd loops north instead.
const main06 = run([P(0, 0), P(1000, 0)], "Main St", "N:MAIN ST");
const main92 = run([P(0, 0), P(1000, 0)], "Old Main St", "N:OLD MAIN ST");
const bypass = run([P(1000, 0), P(2000, 0)], "CT 9 Byp", "S9BYP", "A1");
const river = run([P(1000, 0), P(1000, 500), P(2000, 500), P(2000, 0)], "River Rd", "N:RIVER RD");

describe("compareRoutes", () => {
  test("a rename and a road not on the older map, in route order", () => {
    const c = compareRoutes({
      shown: { year: 2006, runs: [main06, bypass] },
      other: { year: 1992, runs: [main92, river] },
      shownChains: [main06, bypass, river].map(chain),
      otherChains: [main92, river].map(chain),
      rules: MATCH_RULES,
      across: false,
    });
    expect(c.rows.map((r) => [r.kind, r.title, r.detail])).toEqual([
      ["renamed", "Renamed", "Old Main St → Main St"],
      ["missing", "Not on the 1992 map", "CT 9 Byp · 0.6 mi"],
    ]);
    expect(c.note).toBeNull();
    expect(c.rows.map((r) => r.tone)).toEqual(["changed", "new"]);
    const bypassRow = c.rows[1];
    expect((bypassRow?.to ?? 0) - (bypassRow?.at ?? 0)).toBeGreaterThan(900);
    // The bypass explains the parting of the ways: no Different way row.
    expect(c.rows.some((r) => r.kind === "different")).toBe(false);
  });

  test("shown on the older map, the newer road is gone from it and the names run old → new", () => {
    const c = compareRoutes({
      shown: { year: 1992, runs: [main92, river] },
      other: { year: 2006, runs: [main06, bypass] },
      shownChains: [main92, river].map(chain),
      otherChains: [main06, bypass, river].map(chain),
      rules: MATCH_RULES,
      across: true,
    });
    expect(c.rows.map((r) => [r.kind, r.title, r.on])).toEqual([
      ["renamed", "Renamed", "shown"],
      ["missing", "Not on the 1992 map", "other"],
    ]);
    expect(c.rows[0]?.detail).toBe("Old Main St → Main St");
    expect(c.note).toContain("surveyed differently");
    // The bypass is on the other (newer) route: placed where it left this one.
    expect(c.rows[1]?.tone).toBe("new");
    expect(c.rows[1]?.to ?? 0).toBeGreaterThanOrEqual(c.rows[1]?.at ?? 0);
  });

  test("both roads on both maps: a Different way with each way's cost", () => {
    const c = compareRoutes({
      shown: { year: 2006, runs: [main06, bypass] },
      other: { year: 2000, runs: [main06, river] },
      shownChains: [main06, bypass, river].map(chain),
      otherChains: [main06, bypass, river].map(chain),
      rules: MATCH_RULES,
      across: false,
    });
    expect(c.rows.map((r) => [r.kind, r.tone])).toEqual([["different", "different"]]);
    expect(c.rows[0]?.detail).toBe(
      "2006: 0.6 mi · 1 min via CT 9 Byp; 2000: 1.2 mi · 2 min via River Rd",
    );
    expect(c.rows[0]?.path.length).toBeGreaterThan(1);
  });

  test("a long trip on either edition compares just the ways taken", () => {
    const shown = { year: 2006, runs: [main06, bypass] };
    const other = { year: 1992, runs: [main92, river] };
    expect(longTripChanges(shown, other, MATCH_RULES)).toBeNull();
    const long = { ...other, runs: [{ ...main92, meters: 300_000 }, river] };
    const summary = longTripChanges(shown, long, MATCH_RULES);
    expect(summary?.waysOnly).toBe(true);
    expect(summary?.rows.map((r) => r.kind)).toEqual(["different"]);
    expect(summary?.rows[0]?.detail).toContain("River Rd");
  });

  test("the same route on the same roads: no rows", () => {
    const c = compareRoutes({
      shown: { year: 2006, runs: [main06, bypass] },
      other: { year: 2005, runs: [main06, bypass] },
      shownChains: [main06, bypass].map(chain),
      otherChains: [main06, bypass].map(chain),
      rules: MATCH_RULES,
      across: false,
    });
    expect(c.rows).toEqual([]);
  });
});

describe("helpers", () => {
  test("slicePath cuts a line between two distances", () => {
    const p = slicePath([P(0, 0), P(1000, 0)], 250, 750);
    expect(p.length).toBe(2);
    expect((p[1]?.[0] ?? 0) - (p[0]?.[0] ?? 0)).toBeCloseTo((500 * M_LON) / 1e6, 4);
  });
  test("texts", () => {
    expect(milesText(1609.344 * 2.14)).toBe("2.1 mi");
    expect(minutesText(30)).toBe("1 min");
    expect(minutesText(4400)).toBe("1 h 13 min");
  });
  test("corridorTiles covers the route and its edges", () => {
    const tiles = corridorTiles([[run([P(0, 0), P(20_000, 0)], "Long Rd", "N:LONG RD")]], 100);
    expect(tiles.length).toBeGreaterThanOrEqual(4);
  });
});
