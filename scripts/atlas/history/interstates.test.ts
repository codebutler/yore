import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NEVER } from "../../../apps/atlas/history/format.ts";
import { readDbf } from "../shp/dbf.ts";
import { openFixture } from "./fixtures.ts";
import {
  MILEAGE_TOLERANCE,
  ellipsoidMiles,
  matchInterstates,
  type InterstateResult,
} from "./interstates.ts";
import { nhpnLinks, type NhpnLink } from "./nhpn.ts";
import { parsePr511, parseRouteLog, type Pr511Segment, type RouteLog } from "./pr511.ts";

const DIR = "test-fixtures/atlas-history/ct";
const links = nhpnLinks(
  openFixture("nhpn"),
  readDbf(new Uint8Array(readFileSync(`${DIR}/nhpn-t01.dbf`)), {
    encoding: "latin1",
    what: "nhpn-t01.dbf",
  }),
);
const log = parseRouteLog(readFileSync(`${DIR}/routelog.csv`, "latin1"));
const segments = parsePr511([
  { name: "pr511.csv", text: readFileSync(`${DIR}/pr511.csv`, "latin1") },
]).segments;
const ct = segments.filter((s) => s.state === 9);
const result = matchInterstates(links, segments, log);

function route(r: InterstateResult, state: number, code: string) {
  const x = r.routes.find((q) => q.state === state && q.route === code);
  if (!x) throw new Error(`no route ${String(state)}/${code}`);
  return x;
}

function seg(over: Partial<Pr511Segment>): Pr511Segment {
  return {
    state: 9,
    route: "95",
    startHundredths: 0,
    lengthHundredths: 100,
    open: 1960,
    building: null,
    row: "synthetic",
    ...over,
  };
}

describe("matchInterstates (CT)", () => {
  test("the tolerance is 5%", () => {
    expect(MILEAGE_TOLERANCE).toBe(0.05);
  });

  test("I-84, I-91, I-95 and I-395 are placed", () => {
    for (const r of ["84", "91", "95", "395"]) expect(route(result, 9, r).placed).toBe(true);
    expect(route(result, 9, "95").pathMiles).toBeCloseTo(111.57, 0);
  });

  test("I-291 and I-691 fail the mileage check, and all their segments say so", () => {
    for (const r of ["291", "691"]) {
      const x = route(result, 9, r);
      expect(x.placed).toBe(false);
      expect(Math.abs(x.pathMiles / x.logMiles - 1)).toBeGreaterThan(MILEAGE_TOLERANCE);
      const mine = ct.filter((s) => s.route === r);
      expect(mine.length).toBeGreaterThan(0);
      for (const s of mine)
        expect(result.unplaced.find((u) => u.segment === s)?.reason).toBe("mileage");
    }
  });

  test("every CT segment is placed or unplaced, once", () => {
    expect(ct.length).toBe(194);
    const unplacedCt = result.unplaced.filter((u) => u.segment.state === 9);
    expect(new Set(unplacedCt.map((u) => u.segment)).size).toBe(unplacedCt.length);
    const out = new Set(unplacedCt.map((u) => u.segment));
    const placed = ct.filter((s) => !out.has(s));
    // Each placed segment, run alone, draws at least one line.
    for (const s of placed) {
      const alone = matchInterstates(links, [s], log);
      expect(alone.unplaced).toEqual([]);
      expect(alone.features.length).toBeGreaterThan(0);
    }
    expect(placed.length + unplacedCt.length).toBe(194);
    expect(result.features.length).toBeGreaterThanOrEqual(placed.length);
  });

  test("I-95 at milepost 0 opened in 1958 at the New York line", () => {
    // Connecticut DOT history: the Connecticut Turnpike, Greenwich–Killingly, opened 1958.
    const s = ct.find((x) => x.route === "95" && x.startHundredths === 0);
    if (!s) throw new Error("no I-95 segment at 0");
    const r = matchInterstates(links, [s], log);
    expect(r.features.length).toBe(1);
    const f = r.features[0];
    if (!f) throw new Error("no feature");
    expect(f.layer).toBe("interstate");
    expect(f.from).toBe(1958);
    expect(f.until).toBeNull();
    const [lon, lat] = f.line[0] as [number, number];
    // I-95 at the NY/CT line, the Byram River.
    expect(ellipsoidMiles([lon / 1e6, lat / 1e6], [-73.66, 41.0]) * 1.609344).toBeLessThan(3);
  });

  test("a segment never opened is drawn from NEVER", () => {
    const s = seg({ open: null, building: 1970 });
    const r = matchInterstates(links, [s], log);
    expect(r.features[0]?.from).toBe(NEVER);
    expect(r.features[0]?.building).toBe(1970);
  });
});

describe("matchInterstates (synthetic)", () => {
  // Two links of I-7 in state 1: a 1° run north along lon -80 (≈69 miles).
  const north: NhpnLink[] = [
    {
      linkId: 1,
      state: 1,
      signs: ["I7"],
      miles: 34.5,
      line: [
        [-80, 30],
        [-80, 30.5],
      ],
    },
    {
      linkId: 2,
      state: 1,
      signs: ["U1", "I7"],
      miles: 34.5,
      line: [
        [-80, 31],
        [-80, 30.5],
      ],
    },
  ];
  const miles = ellipsoidMiles([-80, 30], [-80, 31]);
  const synthLog: RouteLog[] = [
    { state: 1, route: "7", miles },
    { state: 1, route: "9", miles: 10 },
  ];

  test("a route with no NHPN links gives no geometry", () => {
    const s = seg({ state: 1, route: "9" });
    const r = matchInterstates(north, [s], synthLog);
    expect(r.unplaced).toEqual([{ segment: s, reason: "no geometry" }]);
    expect(route(r, 1, "9").placed).toBe(false);
  });

  test("an odd route runs south to north; a segment past the end is unplaced", () => {
    const first = seg({ state: 1, route: "7", startHundredths: 0, lengthHundredths: 1000 });
    const past = seg({
      state: 1,
      route: "7",
      startHundredths: Math.round(miles * 100) + 500,
      lengthHundredths: 100,
    });
    const r = matchInterstates(north, [first, past], synthLog);
    expect(r.unplaced).toEqual([{ segment: past, reason: "past end" }]);
    const line = r.features[0]?.line ?? [];
    expect(line[0]).toEqual([-80000000, 30000000]);
    expect((line[line.length - 1] as [number, number])[1]).toBeGreaterThan(30000000);
  });

  test("a ring (a beltway closing on itself) is unplaced as such", () => {
    const corners: [number, number][] = [
      [-81, 40],
      [-80.8, 40],
      [-80.8, 40.15],
      [-81, 40.15],
    ];
    const ring: NhpnLink[] = corners.map((p, i) => ({
      linkId: 10 + i,
      state: 2,
      signs: ["I270"],
      miles: 10,
      line: [p, corners[(i + 1) % corners.length] as [number, number]],
    }));
    let around = 0;
    for (const l of ring)
      around += ellipsoidMiles(l.line[0] as [number, number], l.line[1] as [number, number]);
    const s = seg({ state: 2, route: "270", startHundredths: 0, lengthHundredths: 500 });
    const r = matchInterstates(ring, [s], [{ state: 2, route: "270", miles: around }]);
    expect(r.unplaced).toEqual([{ segment: s, reason: "ring" }]);
    expect(r.features).toEqual([]);
    expect(route(r, 2, "270").placed).toBe(false);
  });

  test("a loop whose ends nearly meet (no closing link) is a ring too", () => {
    // A 72-gon of radius 0.1° with the last side missing: the ends are ~0.6 mi apart.
    const pts: [number, number][] = [];
    for (let k = 0; k < 72; k++) {
      const t = (k / 72) * 2 * Math.PI;
      pts.push([-90 + 0.1 * Math.cos(t), 35 + 0.1 * Math.sin(t)]);
    }
    const loop: NhpnLink[] = pts.slice(0, -1).map((p, i) => ({
      linkId: 100 + i,
      state: 3,
      signs: ["I240"],
      miles: 1,
      line: [p, pts[i + 1] as [number, number]],
    }));
    let around = 0;
    for (const l of loop)
      around += ellipsoidMiles(l.line[0] as [number, number], l.line[1] as [number, number]);
    const s = seg({ state: 3, route: "240" });
    const r = matchInterstates(loop, [s], [{ state: 3, route: "240", miles: around }]);
    expect(r.unplaced).toEqual([{ segment: s, reason: "ring" }]);
  });

  test("an unreadable route code is unplaced as such", () => {
    const s = seg({ state: 1, route: "03SW" });
    expect(matchInterstates(north, [s], synthLog).unplaced).toEqual([
      { segment: s, reason: "route code" },
    ]);
  });
});
