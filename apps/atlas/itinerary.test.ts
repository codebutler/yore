import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  bearingDeg,
  buildItinerary,
  compass8,
  type City,
  type Itinerary,
  type ItineraryContext,
  NE_SCALE,
  roadRef,
  TIGER_SCALE,
  type StateRing,
  type Step,
  VERB_DEGREES,
} from "./itinerary.ts";
import {
  buildNetwork,
  NE_BRIDGE_METERS,
  NE_JOIN_METERS,
  NE_LINK_METERS,
  type NetRoad,
  type Network,
  type NetworkOptions,
} from "./network.ts";
import { route, routingRoads, snap, type RouteOptions, type RoutingFile } from "./router.ts";
import { DEFAULT_TRIP, type ResolvedStop, type TripSettings } from "./trip.ts";

const R_M = 6_371_008.8;
const RAD = Math.PI / 180;
const MI = 1609.344;
const QUICK: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
const DEPART_DATE = new Date(2026, 10, 12).getTime(); // local midnight, 12 Nov 2026
const O: [number, number] = [-100, 40];

/** Great-circle destination from (lon, lat) along `bearing` for `meters`. */
function dest(p: [number, number], bearing: number, meters: number): [number, number] {
  const d = meters / R_M;
  const b = bearing * RAD;
  const la1 = p[1] * RAD;
  const lo1 = p[0] * RAD;
  const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
  const lo2 =
    lo1 +
    Math.atan2(
      Math.sin(b) * Math.sin(d) * Math.cos(la1),
      Math.cos(d) - Math.sin(la1) * Math.sin(la2),
    );
  return [lo2 / RAD, la2 / RAD];
}

function road(pts: [number, number][], name: string, over: Partial<NetRoad> = {}): NetRoad {
  return {
    pts,
    name,
    type: "Secondary Highway",
    lvl: "S",
    toll: false,
    expressway: false,
    ...over,
  };
}

/** The local-clock instant `hour:minute` on the departure day + `day`. */
function dayClock(day: number, trip: TripSettings = DEFAULT_TRIP): number {
  const d = new Date(DEPART_DATE);
  d.setDate(d.getDate() + day);
  d.setHours(trip.departHour, trip.departMinute, 0, 0);
  return d.getTime();
}

interface Built {
  net: Network;
  it: Itinerary;
  legSeconds: number[];
}

function plan(
  roads: NetRoad[],
  pts: [number, number][],
  ctx: Partial<ItineraryContext> = {},
  netOpts: NetworkOptions = { joinMeters: 50 },
): Built {
  const net = buildNetwork(roads, netOpts);
  const stops: ResolvedStop[] = pts.map((p, i) => ({
    lon: p[0],
    lat: p[1],
    label: String.fromCharCode(65 + i),
  }));
  const legs = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = requiredFixtureValue(
      snap(
        net,
        requiredFixtureValue(stops[i], "expected stops[i]").lon,
        requiredFixtureValue(stops[i], "expected stops[i]").lat,
      ),
      'expected snap(net, requiredFixtureValue(stops[i], "expected stops[i]").lon, req',
    );
    const b = requiredFixtureValue(
      snap(
        net,
        requiredFixtureValue(stops[i + 1], "expected stops[i + 1]").lon,
        requiredFixtureValue(stops[i + 1], "expected stops[i + 1]").lat,
      ),
      'expected snap(net, requiredFixtureValue(stops[i + 1], "expected stops[i + 1]").',
    );
    const r = route(net, a, b, QUICK);
    if (!r) throw new Error(`no route for leg ${String(i)}`);
    legs.push(r);
  }
  const it = buildItinerary(net, legs, stops, {
    states: [],
    cities: [],
    trip: DEFAULT_TRIP,
    departDate: DEPART_DATE,
    ...ctx,
  });
  return { net, it, legSeconds: legs.map((l) => l.seconds) };
}

const instructions = (it: Itinerary): Step[] =>
  it.steps.filter((s) => s.road && !["state", "stop", "overnight", "arrive"].includes(s.kind));

/** Road A runs into O on bearing `inBearing` (20 km); road B leaves O on `inBearing + turn`. */
function turnFixture(
  turn: number,
  a: Partial<NetRoad> = {},
  b: Partial<NetRoad> = {},
  inBearing = 90,
): Built {
  const aStart = dest(O, inBearing + 180, 20_000);
  const bEnd = dest(O, inBearing + turn, 20_000);
  return plan(
    [road([aStart, O], "10", a), road([O, bEnd], "20", b)],
    [dest(O, inBearing + 180, 19_000), dest(O, inBearing + turn, 19_000)],
  );
}

/** Each day's driving, from the rows' clocks (a day ends at its overnight). */
function dayHours(it: Itinerary, trip: TripSettings): number[] {
  const out: number[] = [];
  let day = 0;
  for (const st of it.steps)
    if (st.kind === "overnight" || st.kind === "arrive") {
      out.push((st.clock - dayClock(day, trip)) / 3_600_000);
      day++;
    }
  return out;
}

describe("itinerary", () => {
  test("collapses same-road edges into one step", () => {
    // "80" drawn as three pieces and crossed mid-way by "6": one step.
    const p1 = dest(O, 90, 10_000);
    const p2 = dest(O, 90, 20_000);
    const p3 = dest(O, 90, 30_000);
    const mid = dest(O, 90, 15_000);
    const { it } = plan(
      [
        road([O, p1], "80", { lvl: "I", type: "Major Highway" }),
        road([p1, p2], "80", { lvl: "I", type: "Major Highway" }),
        road([p2, p3], "80", { lvl: "I", type: "Major Highway" }),
        road([dest(mid, 0, 5_000), dest(mid, 180, 5_000)], "6", { lvl: "US" }),
      ],
      [dest(O, 90, 500), dest(O, 90, 29_500)],
    );
    expect(it.steps.map((s) => s.kind)).toEqual(["depart", "arrive"]);
    expect(requiredFixtureValue(it.steps[0], "expected it.steps[0]").road).toEqual({
      kind: "I",
      number: "80",
      name: "80",
    });
    expect(requiredFixtureValue(it.steps[0], "expected it.steps[0]").legMeters).toBeCloseTo(
      29_000,
      -2,
    );
  });

  test("a hop under 2 km onto another road and back stays one step", () => {
    const p = dest(O, 90, 20_000);
    const hop = (m: number) => {
      const q = dest(p, 90, m);
      return plan(
        [road([O, p], "10"), road([p, q], "20"), road([q, dest(q, 90, 20_000)], "10")],
        [dest(O, 90, 500), dest(q, 90, 19_500)],
      ).it;
    };
    expect(
      instructions(hop(800)).map((s) => requiredFixtureValue(s.road, "expected s.road").name),
    ).toEqual(["10"]);
    expect(
      instructions(hop(1_900)).map((s) => requiredFixtureValue(s.road, "expected s.road").name),
    ).toEqual(["10"]);
    expect(
      instructions(hop(2_500)).map((s) => requiredFixtureValue(s.road, "expected s.road").name),
    ).toEqual(["10", "20", "10"]);
    // Folding moves no distance.
    const folded = hop(1_900);
    expect(
      requiredFixtureValue(instructions(folded)[0], "expected instructions(folded)[0]").legMeters,
    ).toBeCloseTo(folded.meters, 3);
  });

  test("connectors are never named", () => {
    // "10" stops 300 m short of "10" (same road, bridged gap): invisible.
    const p = dest(O, 90, 20_000);
    const q = dest(p, 90, 300);
    const same = plan(
      [road([O, p], "10"), road([q, dest(q, 90, 20_000)], "10")],
      [dest(O, 90, 500), dest(q, 90, 19_500)],
      {},
      { joinMeters: 50, bridgeMeters: 1_000 },
    ).it;
    expect(same.steps.map((s) => s.kind)).toEqual(["depart", "arrive"]);
    // "10" stops 300 m short of north-south "20": the gap is part of the turn.
    const t = dest(p, 90, 300);
    const other = plan(
      [road([O, p], "10"), road([dest(t, 0, 20_000), dest(t, 180, 20_000)], "20")],
      [dest(O, 90, 500), dest(t, 180, 19_000)],
      {},
      { joinMeters: 50, bridgeMeters: 1_000 },
    ).it;
    const ins = instructions(other);
    expect(ins.map((s) => requiredFixtureValue(s.road, "expected s.road").name)).toEqual([
      "10",
      "20",
    ]);
    expect(ins[1]).toMatchObject({ kind: "turn", side: "right" });
    expect(
      requiredFixtureValue(ins[0], "expected ins[0]").legMeters +
        requiredFixtureValue(ins[1], "expected ins[1]").legMeters,
    ).toBeCloseTo(other.meters, 3);
  });

  test("verb by angle", () => {
    expect(VERB_DEGREES).toEqual({ continue: 20, bear: 60, turn: 135 });
    const cases: [number, string][] = [
      [19, "continue"],
      [21, "bear"],
      [59, "bear"],
      [61, "turn"],
      [134, "turn"],
      [136, "sharp"],
    ];
    for (const [deg, kind] of cases) {
      const right = requiredFixtureValue(
        instructions(turnFixture(deg).it)[1],
        "expected instructions(turnFixture(deg).it)[1]",
      );
      expect([deg, right.kind]).toEqual([deg, kind]);
      expect(right.side).toBe(kind === "continue" ? undefined : "right");
      const left = requiredFixtureValue(
        instructions(turnFixture(-deg).it)[1],
        "expected instructions(turnFixture(-deg).it)[1]",
      );
      expect([-deg, left.kind]).toEqual([-deg, kind]);
      expect(left.side).toBe(kind === "continue" ? undefined : "left");
    }
  });

  test("verb across the ±180° wrap", () => {
    // In on 350°, out either side of north. (Exactly ±20° is not a stable
    // fixture: a straight lon/lat line's bearing differs from the great
    // circle's by ~0.05° over the 2 km window, so 1° either side is used, as
    // in "verb by angle".)
    const verb = (out: number) => {
      const st = requiredFixtureValue(
        instructions(turnFixture(out - 350, {}, {}, 350).it)[1],
        "expected instructions(turnFixture(out - 350, {}, {}, 350).it)[1]",
      );
      return [out, st.kind, st.side];
    };
    expect(verb(9)).toEqual([9, "continue", undefined]);
    expect(verb(331)).toEqual([331, "continue", undefined]);
    expect(verb(11)).toEqual([11, "bear", "right"]);
    expect(verb(329)).toEqual([329, "bear", "left"]);
    // Near U-turns: sharp, on the side turned.
    expect(verb(350 + 179)).toEqual([529, "sharp", "right"]);
    expect(verb(350 - 179)).toEqual([171, "sharp", "left"]);
  });

  test("exit and merge on limited-access changes", () => {
    const I = { lvl: "I" as const, type: "Major Highway" };
    expect(instructions(turnFixture(90, I, {}).it)[1]).toMatchObject({
      kind: "exit",
      side: "right",
    });
    expect(instructions(turnFixture(-90, {}, I).it)[1]).toMatchObject({
      kind: "merge",
      side: "left",
    });
    // An expressway is limited access too; limited to limited is a plain verb.
    expect(
      requiredFixtureValue(
        instructions(turnFixture(90, { expressway: true }, {}).it)[1],
        "expected instructions(turnFixture(90, { expressway: true }, {}).it)[1]",
      ).kind,
    ).toBe("exit");
    expect(
      requiredFixtureValue(
        instructions(turnFixture(90, I, I).it)[1],
        "expected instructions(turnFixture(90, I, I).it)[1]",
      ).kind,
    ).toBe("turn");
    // Straight on from limited access onto an ordinary road: exit, no side.
    expect(instructions(turnFixture(5, I, {}).it)[1]).toMatchObject({ kind: "exit" });
    expect(
      requiredFixtureValue(
        instructions(turnFixture(5, I, {}).it)[1],
        "expected instructions(turnFixture(5, I, {}).it)[1]",
      ).side,
    ).toBeUndefined();
  });

  test("heading 8 points", () => {
    const want: [number, string][] = [
      [0, "N"],
      [22.4, "N"],
      [22.5, "NE"],
      [67.4, "NE"],
      [90, "E"],
      [135, "SE"],
      [180, "S"],
      [225, "SW"],
      [270, "W"],
      [315, "NW"],
      [337.4, "NW"],
      [337.5, "N"],
      [359.9, "N"],
      [-10, "N"],
    ];
    for (const [b, c] of want) expect([b, compass8(b)]).toEqual([b, c]);
    expect(bearingDeg(O, dest(O, 37, 10_000))).toBeCloseTo(37, 1);
    // A step's heading is its overall bearing, start to end.
    const ne = dest(O, 45, 30_000);
    const { it } = plan([road([O, ne], "10")], [dest(O, 45, 500), dest(O, 45, 29_500)]);
    expect(requiredFixtureValue(it.steps[0], "expected it.steps[0]").heading).toBe("NE");
  });

  test("toward = next city ahead along route", () => {
    const end = dest(O, 90, 200_000);
    const roads = [road([O, end], "10")];
    const pts: [number, number][] = [dest(O, 90, 500), dest(O, 90, 199_500)];
    const city = (name: string, along: number, off: number): City => {
      const [lon, lat] = dest(dest(O, 90, along), 0, off);
      return { name, state: "Kansas", lon, lat };
    };
    const cities = [
      city("Behind", 0, 1_000), // at the start: not ahead
      city("Far", 150_000, 2_000),
      city("Next", 80_000, 5_000),
      city("Aside", 60_000, 60_000), // too far off the road
    ];
    const { it } = plan(roads, pts, { cities });
    expect(requiredFixtureValue(it.steps[0], "expected it.steps[0]").toward).toBe("Next");
    // Leaving from inside a city's radius with its centre ahead still names it.
    const inside = city("Inside", 10_000, 3_000);
    expect(
      requiredFixtureValue(
        plan(roads, [dest(O, 90, 2_000), requiredFixtureValue(pts[1], "expected pts[1]")], {
          cities: [inside],
        }).it.steps[0],
        'expected plan(roads, [dest(O, 90, 2_000), requiredFixtureValue(pts[1], "expecte',
      ).toward,
    ).toBe("Inside");
    // Its centre behind the start: not ahead.
    expect(
      requiredFixtureValue(
        plan(roads, [dest(O, 90, 15_000), requiredFixtureValue(pts[1], "expected pts[1]")], {
          cities: [inside],
        }).it.steps[0],
        'expected plan(roads, [dest(O, 90, 15_000), requiredFixtureValue(pts[1], "expect',
      ).toward,
    ).toBe("B");
    // No city ahead: the leg's destination stop.
    expect(
      requiredFixtureValue(
        plan(roads, pts, { cities: [requiredFixtureValue(cities[0], "expected cities[0]")] }).it
          .steps[0],
        'expected plan(roads, pts, { cities: [requiredFixtureValue(cities[0], "expected ',
      ).toward,
    ).toBe("B");
    // The arrive row is near the nearest city to the end.
    expect(requiredFixtureValue(it.steps.at(-1), "expected it.steps.at(-1)")).toMatchObject({
      kind: "arrive",
      near: "B",
    });
  });

  test("toward is in front of the row, never beside it", () => {
    const end = dest(O, 90, 200_000);
    const roads = [road([O, end], "10")];
    const pts: [number, number][] = [dest(O, 90, 500), dest(O, 90, 199_500)];
    const at = (name: string, along: number, off: number): City => {
      const [lon, lat] = dest(dest(O, 90, along), 0, off);
      return { name, state: "Kansas", lon, lat };
    };
    // Its closest approach is ahead (5 km on) but its centre is 15 km to the
    // north of the road: 71° off the road's bearing from the start.
    const beside = at("Beside", 5_000, 15_000);
    const ahead = at("Ahead", 60_000, 10_000);
    expect(
      requiredFixtureValue(
        plan(roads, pts, { cities: [beside, ahead] }).it.steps[0],
        "expected plan(roads, pts, { cities: [beside, ahead] }).it.steps[0]",
      ).toward,
    ).toBe("Ahead");
    expect(
      requiredFixtureValue(
        plan(roads, pts, { cities: [beside] }).it.steps[0],
        "expected plan(roads, pts, { cities: [beside] }).it.steps[0]",
      ).toward,
    ).toBe("B");
  });

  test("passes: towns within 10 km, at the closest approach, in route order", () => {
    const end = dest(O, 90, 200_000);
    const roads = [road([O, end], "10")];
    const pts: [number, number][] = [dest(O, 90, 500), dest(O, 90, 199_500)];
    const city = (name: string, along: number, off: number): City => {
      const [lon, lat] = dest(dest(O, 90, along), 0, off);
      return { name, state: "Kansas", lon, lat };
    };
    const cities = [
      city("Later", 150_000, 9_000),
      city("Sooner", 80_000, 3_000),
      city("Toward only", 120_000, 15_000), // within the 20 km toward radius, not 10 km
    ];
    const { it } = plan(roads, pts, { cities });
    expect(it.passes.map((p) => [p.name, p.state])).toEqual([
      ["Sooner", "Kansas"],
      ["Later", "Kansas"],
    ]);
    // Metres from the route's start (the first stop, 500 m along the road).
    // (A great-circle offset north is not quite square to the road: ±500 m.)
    expect(
      Math.abs(requiredFixtureValue(it.passes[0], "expected it.passes[0]").meters - 79_500),
    ).toBeLessThan(500);
    expect(
      Math.abs(requiredFixtureValue(it.passes[1], "expected it.passes[1]").meters - 149_500),
    ).toBeLessThan(500);
  });

  test("state crossing row once at a vertex on the line", () => {
    const states: StateRing[] = [
      {
        name: "West",
        rings: [
          [
            [-101, 39],
            [-100, 39],
            [-100, 41],
            [-101, 41],
            [-101, 39],
          ],
        ],
      },
      {
        name: "East",
        rings: [
          [
            [-100, 39],
            [-99, 39],
            [-99, 41],
            [-100, 41],
            [-100, 39],
          ],
        ],
      },
    ];
    const rows = (it: Itinerary) => it.steps.filter((s) => s.kind === "state");

    // A vertex exactly on the border line: one row.
    const onVertex = plan(
      [road([[-100.3, 40], O, [-99.7, 40]], "10")],
      [
        [-100.29, 40],
        [-99.71, 40],
      ],
      { states },
    ).it;
    expect(rows(onVertex).map((s) => s.state)).toEqual(["East"]);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(rows(onVertex)[0], "expected rows(onVertex)[0]").path[0],
        'expected requiredFixtureValue(rows(onVertex)[0], "expected rows(onVertex)[0]").',
      )[0],
    ).toBeCloseTo(-100, 4);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(rows(onVertex)[0], "expected rows(onVertex)[0]").road,
        'expected requiredFixtureValue(rows(onVertex)[0], "expected rows(onVertex)[0]").',
      ).name,
    ).toBe("10");
    expect(onVertex.states).toEqual(["West", "East"]);

    // Along a border road that zig-zags across it every ~500 m, then into East: one row.
    const zig: [number, number][] = [];
    for (let k = 0; k <= 200; k++) zig.push([k % 2 ? -99.999 : -100.001, 39.5 + k * 0.005]);
    zig.push([-99.7, 40.5]);
    const along = plan(
      [road(zig, "10")],
      [requiredFixtureValue(zig[0], "expected zig[0]"), [-99.71, 40.5]],
      { states },
    ).it;
    expect(rows(along).map((s) => s.state)).toEqual(["East"]);
    expect(along.states).toEqual(["West", "East"]);

    // Into East for ~500 m and back: no row.
    const dip = plan(
      [
        road(
          [
            [-100.3, 40],
            [-99.997, 40],
            [-100.3, 40.02],
          ],
          "10",
        ),
      ],
      [
        [-100.29, 40],
        [-100.29, 40.02],
      ],
      { states },
    ).it;
    expect(rows(dip)).toEqual([]);
    expect(dip.states).toEqual(["West"]);
  });

  /** A → north 60 km on "20" → east 60 km on "30": three 45 mph steps (0.83 h each). */
  function zigzag(): { roads: NetRoad[]; pts: [number, number][] } {
    const p = dest(O, 90, 60_000);
    const q = dest(p, 0, 60_000);
    const r = dest(q, 90, 60_000);
    return {
      roads: [road([O, p], "10"), road([p, q], "20"), road([q, r], "30")],
      pts: [dest(O, 90, 1), dest(q, 90, 59_999)],
    };
  }

  test("clock times from departure", () => {
    const { roads, pts } = zigzag();
    const { it, legSeconds } = plan(roads, pts);
    expect(it.seconds).toBeCloseTo(
      requiredFixtureValue(legSeconds[0], "expected legSeconds[0]"),
      6,
    );
    expect(it.days).toBe(1);
    const depart = dayClock(0);
    expect(requiredFixtureValue(it.steps[0], "expected it.steps[0]").clock).toBe(depart);
    expect(requiredFixtureValue(it.steps.at(-1), "expected it.steps.at(-1)").clock).toBeCloseTo(
      depart + requiredFixtureValue(legSeconds[0], "expected legSeconds[0]") * 1000,
      -1,
    );
    // Each row: departure + drive time to it (45 mph, plus the 2-minute change penalties).
    const mps = (45 * MI) / 3600;
    const ins = instructions(it);
    expect(requiredFixtureValue(ins[1], "expected ins[1]").clock).toBeCloseTo(
      depart + (requiredFixtureValue(ins[1], "expected ins[1]").totalMeters / mps) * 1000,
      -1,
    );
    for (let k = 1; k < it.steps.length; k++)
      expect(
        requiredFixtureValue(it.steps[k], "expected it.steps[k]").clock,
      ).toBeGreaterThanOrEqual(
        requiredFixtureValue(it.steps[k - 1], "expected it.steps[k - 1]").clock,
      );
  });

  test("a turn row's clock is the arrival at the turn, whatever the float sums do", () => {
    // "10" → "20" drawn as three pieces → "30". The row for "30" stands where
    // its piece starts; the stretches' metres summed per stretch (A + (a + b +
    // c)) land 1 ulp past the pieces' (((A + a) + b) + c) at these lengths,
    // which once charged "30"'s change penalty to the row before the turn.
    const p = dest(O, 0, 1007.3);
    const q = dest(p, 0, 1503.1);
    const r = dest(q, 0, 911.7);
    const { it } = plan(
      [
        road([dest(O, 270, 3000), O], "10"),
        road([O, p], "20"),
        road([p, q], "20"),
        road([q, r], "20"),
        road([r, dest(r, 90, 5000)], "30"),
      ],
      [dest(O, 270, 2000.37), dest(r, 90, 4000)],
    );
    const row = requiredFixtureValue(
      it.steps.find((s) => s.road?.name === "30"),
      "expected a row for 30",
    );
    const arrive = requiredFixtureValue(it.steps.at(-1), "expected it.steps.at(-1)");
    // From the turn to the end: the 2-minute change penalty, then 4 km at 45 mph.
    const mps = (45 * MI) / 3600;
    expect((arrive.clock - row.clock) / 1000).toBeCloseTo(120 + 4000 / mps, 0);
  });

  test("overnight inserted when hours/day passes", () => {
    const { roads, pts } = zigzag();
    const trip = { ...DEFAULT_TRIP, hoursPerDay: 1, departHour: 9, departMinute: 30 };
    const { it, legSeconds } = plan(roads, pts, {
      trip,
      cities: [{ name: "Midtown", state: "Kansas", lon: -99.2, lat: 40.6 }],
    });
    // 0.83 h a step: day 1 ends 1 h in, inside "20"; day 2 ends 2 h in, inside "30".
    expect(it.steps.map((s) => s.kind)).toEqual([
      "depart",
      "turn",
      "overnight",
      "depart",
      "turn",
      "overnight",
      "depart",
      "arrive",
    ]);
    expect(it.days).toBe(3);
    const hours = dayHours(it, trip);
    expect(hours[0]).toBeCloseTo(1, 6);
    expect(hours[1]).toBeCloseTo(1, 6);
    expect(hours[2]).toBeLessThan(1);
    // The split step continues next day from the overnight point, at the departure time.
    const [, turn20, night, cont20] = it.steps;
    expect(requiredFixtureValue(night, "expected night").near).toBe("Midtown");
    expect(cont20).toMatchObject({
      kind: "depart",
      near: "Midtown",
      road: requiredFixtureValue(turn20, "expected turn20").road,
    });
    expect(requiredFixtureValue(cont20, "expected cont20").clock).toBe(dayClock(1, trip));
    expect(requiredFixtureValue(cont20, "expected cont20").totalMeters).toBeCloseTo(
      requiredFixtureValue(night, "expected night").totalMeters,
      6,
    );
    expect(
      requiredFixtureValue(turn20, "expected turn20").legMeters +
        requiredFixtureValue(cont20, "expected cont20").legMeters,
    ).toBeCloseTo(60_000, -2);
    expect(requiredFixtureValue(turn20, "expected turn20").path.at(-1)).toEqual(
      requiredFixtureValue(
        requiredFixtureValue(cont20, "expected cont20").path[0],
        'expected requiredFixtureValue(cont20, "expected cont20").path[0]',
      ),
    );
    expect(requiredFixtureValue(night, "expected night").path[0]).toEqual(
      requiredFixtureValue(
        requiredFixtureValue(cont20, "expected cont20").path[0],
        'expected requiredFixtureValue(cont20, "expected cont20").path[0]',
      ),
    );
    // Overnights do not count as driving.
    expect(it.seconds).toBeCloseTo(
      requiredFixtureValue(legSeconds[0], "expected legSeconds[0]"),
      6,
    );
  });

  test("overnight at a stop, never at the final arrival", () => {
    const b = dest(O, 90, 150_000);
    const c = dest(b, 90, 100_000);
    const roads = [road([O, b], "10"), road([b, c], "20")];
    const pts: [number, number][] = [dest(O, 90, 1), b, dest(c, 270, 1)];
    const first = plan(roads, pts);
    // A day exactly as long as the first leg ends at the stop.
    const atStop = {
      ...DEFAULT_TRIP,
      hoursPerDay: requiredFixtureValue(first.legSeconds[0], "expected first.legSeconds[0]") / 3600,
    };
    const { it } = plan(roads, pts, { trip: atStop });
    expect(it.steps.map((s) => s.kind)).toEqual([
      "depart",
      "stop",
      "overnight",
      "depart",
      "arrive",
    ]);
    expect(it.days).toBe(2);
    expect(requiredFixtureValue(it.steps[1], "expected it.steps[1]").near).toBe("B");
    expect(requiredFixtureValue(it.steps[3], "expected it.steps[3]").clock).toBe(
      dayClock(1, atStop),
    );
    // A day exactly as long as the whole trip: no overnight at the arrival.
    const whole = { ...DEFAULT_TRIP, hoursPerDay: (first.it.seconds + 1e-6) / 3600 };
    expect(plan(roads, pts, { trip: whole }).it.steps.map((s) => s.kind)).toEqual([
      "depart",
      "stop",
      "depart",
      "arrive",
    ]);
  });

  test("a short ferry on Natural Earth is a step, not a hop", () => {
    const f0 = dest(O, 90, 20_000);
    const f1 = dest(f0, 90, 1_000);
    const { it } = plan(
      [
        road([O, f0], "10"),
        road([f0, f1], "", { type: "Ferry Route", lvl: "F" }),
        road([f1, dest(f1, 90, 20_000)], "10"),
      ],
      [dest(O, 90, 1_000), dest(f1, 90, 19_000)],
    );
    const driving = it.steps.filter((s) => s.legMeters > 0);
    expect(driving.map((s) => s.kind)).toEqual(["depart", "ferry", "continue"]);
    expect(requiredFixtureValue(driving[1], "expected driving[1]").road).toBeUndefined();
  });

  test("fuel = miles / mpg × price", () => {
    const { roads, pts } = zigzag();
    const trip = { ...DEFAULT_TRIP, mpg: 30, fuelPrice: 3.5 };
    const { it } = plan(roads, pts, { trip });
    const gallons = it.meters / MI / 30;
    expect(it.gallons).toBeCloseTo(gallons, 9);
    expect(it.fuelCost).toBeCloseTo(gallons * 3.5, 9);
  });
});

describe("SF→Denver→Chicago", () => {
  let it: Itinerary;
  let legSeconds: number[];
  beforeAll(() => {
    const dir = new URL("./", import.meta.url);
    const net = buildNetwork(
      routingRoads(
        JSON.parse(readFileSync(new URL("us-routing.json", dir), "utf8")) as RoutingFile,
      ),
      { joinMeters: NE_JOIN_METERS, bridgeMeters: NE_BRIDGE_METERS, linkMeters: NE_LINK_METERS },
    );
    const us = JSON.parse(readFileSync(new URL("us.json", dir), "utf8")) as {
      states: StateRing[];
      cities: City[];
      towns: City[];
    };
    const at = (n: string): ResolvedStop => {
      const c = requiredFixtureValue(
        us.cities.find((x) => x.name === n),
        "expected us.cities.find((x) => x.name === n)",
      );
      return { lon: c.lon, lat: c.lat, label: n };
    };
    const stops = [at("San Francisco"), at("Denver"), at("Chicago")];
    const legs = [];
    for (let i = 0; i < 2; i++) {
      const a = requiredFixtureValue(
        snap(
          net,
          requiredFixtureValue(stops[i], "expected stops[i]").lon,
          requiredFixtureValue(stops[i], "expected stops[i]").lat,
        ),
        'expected snap(net, requiredFixtureValue(stops[i], "expected stops[i]").lon, req',
      );
      const b = requiredFixtureValue(
        snap(
          net,
          requiredFixtureValue(stops[i + 1], "expected stops[i + 1]").lon,
          requiredFixtureValue(stops[i + 1], "expected stops[i + 1]").lat,
        ),
        'expected snap(net, requiredFixtureValue(stops[i + 1], "expected stops[i + 1]").',
      );
      legs.push(requiredFixtureValue(route(net, a, b, QUICK), "expected route(net, a, b, QUICK)"));
    }
    legSeconds = legs.map((l) => l.seconds);
    it = buildItinerary(net, legs, stops, {
      states: us.states,
      cities: us.towns,
      trip: DEFAULT_TRIP,
      departDate: DEPART_DATE,
    });
  });

  test("road sequence, states, miles, days", () => {
    const shield = (s: Step) =>
      `${requiredFixtureValue(s.road, "expected s.road").kind === "I" ? "I-" : requiredFixtureValue(s.road, "expected s.road").kind}${String(requiredFixtureValue(s.road, "expected s.road").number)}`;
    // The roads driven for 50 miles or more, consecutive repeats folded.
    const main: string[] = [];
    for (const s of instructions(it))
      if (s.legMeters >= 50 * MI && main.at(-1) !== shield(s)) main.push(shield(s));
    expect(main).toEqual(["I-80", "I-25", "I-76", "I-80", "I-88"]);
    expect(it.states).toEqual([
      "California",
      "Nevada",
      "Utah",
      "Wyoming",
      "Colorado",
      "Nebraska",
      "Iowa",
      "Illinois",
    ]);
    expect(it.steps.filter((s) => s.kind === "state").map((s) => s.state)).toEqual(
      it.states.slice(1),
    );
    // Reference: the router's own run (2,261 mi, see the Task 7 report); the
    // Directions mockup's 2,258 mi is within 0.2% of it.
    expect(Math.abs(it.meters / MI - 2_261) / 2_261).toBeLessThan(0.005);
    expect(Math.abs(it.meters / MI - 2_258) / 2_258).toBeLessThan(0.02);
    expect(it.seconds).toBeCloseTo(
      requiredFixtureValue(legSeconds[0], "expected legSeconds[0]") +
        requiredFixtureValue(legSeconds[1], "expected legSeconds[1]"),
      6,
    );
    const driven = instructions(it).reduce((m, s) => m + s.legMeters, 0);
    expect(driven).toBeCloseTo(it.meters, 3);
    expect(it.steps.filter((s) => s.kind === "stop").map((s) => s.near)).toEqual(["Denver"]);
    // Natural Earth's "I-70" between York and Seward, NE is corrected to I-80 (ne-road-fixes.json).
    expect(
      instructions(it).some(
        (s) =>
          requiredFixtureValue(s.road, "expected s.road").kind === "I" &&
          requiredFixtureValue(s.road, "expected s.road").number === "70",
      ),
    ).toBe(false);
    expect(it.steps[0]).toMatchObject({ kind: "depart", near: "San Francisco" });
    expect(it.steps.at(-1)).toMatchObject({ kind: "arrive", near: "Chicago" });
    expect(it.days).toBe(it.steps.filter((s) => s.kind === "overnight").length + 1);
    expect(it.days).toBe(5);
    const hours = dayHours(it, DEFAULT_TRIP);
    expect(hours.length).toBe(5);
    for (const h of hours) expect(h).toBeLessThanOrEqual(8 + 1e-9);
    for (let k = 1; k < it.steps.length; k++) {
      expect(
        requiredFixtureValue(it.steps[k], "expected it.steps[k]").totalMeters,
      ).toBeGreaterThanOrEqual(
        requiredFixtureValue(it.steps[k - 1], "expected it.steps[k - 1]").totalMeters - 1e-6,
      );
      expect(
        requiredFixtureValue(it.steps[k], "expected it.steps[k]").clock,
      ).toBeGreaterThanOrEqual(
        requiredFixtureValue(it.steps[k - 1], "expected it.steps[k - 1]").clock,
      );
    }
  });
});

describe("itinerary on TIGER data", () => {
  const TIGER: Partial<ItineraryContext> = { scale: TIGER_SCALE, stateSource: "roads" };
  const freeway = (pts: [number, number][], name: string) =>
    road(pts, name, { lvl: "I", cls: "A1", type: "Major Highway" });
  const street = (pts: [number, number][], name: string) =>
    road(pts, name, { lvl: "S", cls: "A3" });
  const ramp = (pts: [number, number][]) => road(pts, "", { lvl: "S", cls: "ramp", ramp: true });
  const p10 = dest(O, 90, 10_000);
  const q = dest(p10, 90, 500);

  test("exit via ramp", () => {
    const { it } = plan(
      [freeway([O, p10], "95"), ramp([p10, q]), street([q, dest(q, 0, 10_000)], "Boston Post Rd")],
      [dest(O, 90, 500), dest(q, 0, 9_500)],
      TIGER,
    );
    const ins = instructions(it);
    expect(ins.map((s) => s.kind)).toEqual(["depart", "exit"]);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(ins[1], "expected ins[1]").road,
        'expected requiredFixtureValue(ins[1], "expected ins[1]").road',
      ).name,
    ).toBe("Boston Post Rd");
    expect(it.steps.some((s) => s.road && s.road.name === "")).toBe(false);
  });

  test("merge via ramp", () => {
    const { it } = plan(
      [street([O, p10], "Main St"), ramp([p10, q]), freeway([q, dest(q, 90, 10_000)], "95")],
      [dest(O, 90, 500), dest(q, 90, 9_500)],
      TIGER,
    );
    const ins = instructions(it);
    expect(ins.map((s) => s.kind)).toEqual(["depart", "merge"]);
    expect(requiredFixtureValue(ins[1], "expected ins[1]").road).toEqual({
      kind: "I",
      number: "95",
      name: "95",
    });
  });

  test("freeway to freeway", () => {
    const { it } = plan(
      [freeway([O, p10], "91"), ramp([p10, q]), freeway([q, dest(q, 45, 10_000)], "95")],
      [dest(O, 90, 500), dest(q, 45, 9_500)],
      TIGER,
    );
    expect(instructions(it).map((s) => s.kind)).toEqual(["depart", "exit"]);
  });

  test("short jog kept", () => {
    const j = dest(p10, 0, 300);
    const roads = [
      street([O, p10], "Main St"),
      street([p10, j], "Elm St"),
      street([j, dest(j, 90, 10_000)], "Main St"),
    ];
    const stops: [number, number][] = [dest(O, 90, 500), dest(j, 90, 9_500)];
    expect(
      instructions(plan(roads, stops, TIGER).it).map(
        (s) => requiredFixtureValue(s.road, "expected s.road").name,
      ),
    ).toEqual(["Main St", "Elm St", "Main St"]);
    expect(
      instructions(plan(roads, stops, { scale: NE_SCALE }).it).map(
        (s) => requiredFixtureValue(s.road, "expected s.road").name,
      ),
    ).toEqual(["Main St"]);
  });

  test("state from roads", () => {
    const a = dest(O, 90, 10_000);
    const b = dest(a, 90, 10_000);
    const c = dest(b, 90, 10_000);
    const st = (pts: [number, number][], state?: string) => ({
      ...street(pts, "Main St"),
      ...(state ? { state } : {}),
    });
    const { it } = plan(
      [st([O, a], "Connecticut"), st([a, b]), st([b, c], "Rhode Island")],
      [dest(O, 90, 500), dest(b, 90, 9_500)],
      TIGER,
    );
    const rows = it.steps.filter((s) => s.kind === "state");
    expect(rows).toHaveLength(1);
    expect(requiredFixtureValue(rows[0], "expected rows[0]").state).toBe("Rhode Island");
    expect(it.states).toEqual(["Connecticut", "Rhode Island"]);
  });

  test("one stretch across names", () => {
    const a = dest(O, 90, 10_000);
    const { it } = plan(
      [
        { ...street([O, a], "9"), identity: "CT 9" },
        { ...street([a, dest(a, 90, 10_000)], "Chester Bowles Hwy"), alt: "9", identity: "CT 9" },
      ],
      [dest(O, 90, 500), dest(a, 90, 9_500)],
      TIGER,
    );
    expect(instructions(it).map((s) => s.kind)).toEqual(["depart"]);
  });

  test("a ferry is its own step, never the route it carries", () => {
    // The Glastonbury–Rocky Hill ferry: TIGER files it A65 with the route it
    // carries (CT 160), between two stretches of CT 160.
    const f0 = dest(O, 90, 5_000);
    const f1 = dest(f0, 90, 800);
    const ct160 = (pts: [number, number][]) => ({ ...street(pts, "160"), identity: "S160" });
    const { it } = plan(
      [
        ct160([O, f0]),
        {
          ...road([f0, f1], "Glastonbury-Rocky Hill Ferry", { lvl: "S", cls: "ferry" }),
          alt: "160",
          identity: "S160",
        },
        ct160([f1, dest(f1, 90, 5_000)]),
      ],
      [dest(O, 90, 500), dest(f1, 90, 4_500)],
      TIGER,
    );
    const driving = it.steps.filter((s) => s.legMeters > 0);
    expect(driving.map((s) => s.kind)).toEqual(["depart", "ferry", "continue"]);
    expect(requiredFixtureValue(driving[1], "expected driving[1]").road).toEqual({
      kind: "S",
      name: "Glastonbury-Rocky Hill Ferry",
    });
    expect(requiredFixtureValue(driving[1], "expected driving[1]").legMeters).toBeCloseTo(800, -1);
  });

  test("9A shield", () => {
    const net = buildNetwork([road([O, p10], "9A", { lvl: "S" })], { joinMeters: 50 });
    expect(roadRef(net, 0)).toEqual({ kind: "S", number: "9A", name: "9A" });
  });

  test("given snaps", () => {
    const roads = [
      road([O, p10], "First", { lvl: "S", cls: "A3" }),
      road([O, p10], "Second", { lvl: "I", cls: "A1" }),
    ];
    const net = buildNetwork(roads, { joinMeters: 50 });
    const stops: ResolvedStop[] = [
      { lon: dest(O, 90, 1_000)[0], lat: dest(O, 90, 1_000)[1], label: "A" },
      { lon: dest(O, 90, 9_000)[0], lat: dest(O, 90, 9_000)[1], label: "B" },
    ];
    const onSecond = (lon: number, lat: number): ReturnType<typeof snap> => {
      const s0 = requiredFixtureValue(snap(net, lon, lat), "expected snap(net, lon, lat)");
      const here = requiredFixtureValue(net.edges[s0.edge], "expected net.edges[s0.edge]");
      const e = net.edges.findIndex(
        (x, i) => x.road === 1 && x.from === here.from && x.to === here.to && i >= 0,
      );
      return { ...s0, edge: e };
    };
    const a = requiredFixtureValue(
      onSecond(
        requiredFixtureValue(stops[0], "expected stops[0]").lon,
        requiredFixtureValue(stops[0], "expected stops[0]").lat,
      ),
      'expected onSecond(requiredFixtureValue(stops[0], "expected stops[0]").lon, requ',
    );
    const b = requiredFixtureValue(
      onSecond(
        requiredFixtureValue(stops[1], "expected stops[1]").lon,
        requiredFixtureValue(stops[1], "expected stops[1]").lat,
      ),
      'expected onSecond(requiredFixtureValue(stops[1], "expected stops[1]").lon, requ',
    );
    const r = requiredFixtureValue(route(net, a, b, QUICK), "expected route(net, a, b, QUICK)");
    const it = buildItinerary(
      net,
      [r],
      stops,
      { states: [], cities: [], trip: DEFAULT_TRIP, departDate: DEPART_DATE },
      [[a, b]],
    );
    expect(
      requiredFixtureValue(
        requiredFixtureValue(it.steps[0], "expected it.steps[0]").road,
        'expected requiredFixtureValue(it.steps[0], "expected it.steps[0]").road',
      ).name,
    ).toBe("Second");
  });
});
