import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  buildNetwork,
  edgeGeometry,
  haversineMeters,
  NE_BRIDGE_METERS,
  NE_JOIN_METERS,
  NE_LINK_METERS,
  type NetRoad,
  type Network,
} from "./network.ts";
import {
  CHANGE_PENALTY_S,
  pathCoords,
  pathPieces,
  route,
  routingRoads,
  snap,
  speedMph,
  type Objective,
  type RouteOptions,
  type RoutingFile,
  type Snap,
} from "./router.ts";

// Metres per degree of latitude on the mean-radius sphere (R = 6,371,008.8 m).
const M_PER_DEG = (6_371_008.8 * Math.PI) / 180;
const dLat = (m: number) => m / M_PER_DEG;
const LAT = 40;
const OPTS = { joinMeters: 50 };
const QUICK: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
const SHORT: RouteOptions = { ...QUICK, objective: "shortest" };

function road(pts: [number, number][], over: Partial<NetRoad> = {}): NetRoad {
  return {
    pts,
    name: "R",
    type: "Secondary Highway",
    lvl: "S",
    toll: false,
    expressway: false,
    ...over,
  };
}

/** Roads an edge list follows (non-connector), in travel order, deduplicated runs. */
function roadsOf(net: Network, edges: number[]): number[] {
  const out: number[] = [];
  for (const i of edges) {
    const e = requiredFixtureValue(net.edges[i], "expected net.edges[i]");
    if (e.connector) continue;
    if (out[out.length - 1] !== e.road) out.push(e.road);
  }
  return out;
}

function mustSnap(net: Network, lon: number, lat: number): Snap {
  const s = snap(net, lon, lat);
  if (!s) throw new Error("no snap");
  return s;
}

/**
 * Two ways from (-100, LAT) to (-99, LAT): road 0+1 straight along the
 * parallel (short), road 2+3 a detour north (long). Endpoints share nodes.
 */
function twoWays(straight: Partial<NetRoad>, detour: Partial<NetRoad>): NetRoad[] {
  const north = LAT + 0.3;
  return [
    road(
      [
        [-100, LAT],
        [-99.5, LAT],
      ],
      { name: "A", ...straight },
    ),
    road(
      [
        [-99.5, LAT],
        [-99, LAT],
      ],
      { name: "A", ...straight },
    ),
    road(
      [
        [-100, LAT],
        [-99.5, north],
      ],
      { name: "B", ...detour },
    ),
    road(
      [
        [-99.5, north],
        [-99, LAT],
      ],
      { name: "B", ...detour },
    ),
    // stubs so the snaps land on a neutral road at each end
    road(
      [
        [-100.2, LAT],
        [-100, LAT],
      ],
      { name: "S" },
    ),
    road(
      [
        [-99, LAT],
        [-98.8, LAT],
      ],
      { name: "S" },
    ),
  ];
}

describe("speedMph", () => {
  test("follows the speed table", () => {
    expect(speedMph(road([], { lvl: "I", type: "Major Highway" }))).toBe(65);
    expect(speedMph(road([], { lvl: "US", type: "Major Highway", expressway: true }))).toBe(65);
    expect(speedMph(road([], { lvl: "US", type: "Major Highway" }))).toBe(55);
    expect(speedMph(road([], { lvl: "S", type: "Beltway" }))).toBe(55);
    expect(speedMph(road([], { lvl: "US", type: "Secondary Highway" }))).toBe(45);
    expect(speedMph(road([], { lvl: "S", type: "Road" }))).toBe(35);
    expect(speedMph(road([], { lvl: "F", type: "Ferry Route" }))).toBe(10);
    expect(speedMph(road([], { lvl: "O", type: "Ferry Route" }))).toBe(10);
  });
});

describe("route", () => {
  test("shortest takes the shorter road", () => {
    // Straight road is slow (Road, 35), detour is an Interstate (65).
    const net = buildNetwork(twoWays({ type: "Road" }, { type: "Major Highway", lvl: "I" }), OPTS);
    const a = mustSnap(net, -100.1, LAT);
    const b = mustSnap(net, -98.9, LAT);
    const r = requiredFixtureValue(route(net, a, b, SHORT), "expected route(net, a, b, SHORT)");
    expect(roadsOf(net, r.edges)).toEqual([4, 0, 1, 5]);
  });

  test("quickest takes the faster road", () => {
    const net = buildNetwork(twoWays({ type: "Road" }, { type: "Major Highway", lvl: "I" }), OPTS);
    const a = mustSnap(net, -100.1, LAT);
    const b = mustSnap(net, -98.9, LAT);
    const r = requiredFixtureValue(route(net, a, b, QUICK), "expected route(net, a, b, QUICK)");
    expect(roadsOf(net, r.edges)).toEqual([4, 2, 3, 5]);
    const s = requiredFixtureValue(route(net, a, b, SHORT), "expected route(net, a, b, SHORT)");
    expect(r.seconds).toBeLessThan(s.seconds);
    expect(r.meters).toBeGreaterThan(s.meters);
  });

  test("avoid tolls", () => {
    const net = buildNetwork(twoWays({ toll: true }, {}), OPTS);
    const a = mustSnap(net, -100.1, LAT);
    const b = mustSnap(net, -98.9, LAT);
    expect(
      roadsOf(
        net,
        requiredFixtureValue(route(net, a, b, QUICK), "expected route(net, a, b, QUICK)").edges,
      ),
    ).toEqual([4, 0, 1, 5]);
    const avoid = requiredFixtureValue(
      route(net, a, b, { ...QUICK, avoidTolls: true }),
      "expected route(net, a, b, { ...QUICK, avoidTolls: true })",
    );
    expect(roadsOf(net, avoid.edges)).toEqual([4, 2, 3, 5]);
    // With the detour tolled too, there is no way: the route fails.
    const both = buildNetwork(twoWays({ toll: true }, { toll: true }), OPTS);
    const a2 = mustSnap(both, -100.1, LAT);
    const b2 = mustSnap(both, -98.9, LAT);
    expect(route(both, a2, b2, { ...SHORT, avoidTolls: true })).toBeNull();
  });

  test("avoid ferries", () => {
    // The straight way is a ferry (10 mph) but far shorter.
    const net = buildNetwork(
      twoWays({ type: "Ferry Route", lvl: "F" }, { type: "Secondary Highway" }),
      OPTS,
    );
    const a = mustSnap(net, -100.1, LAT);
    const b = mustSnap(net, -98.9, LAT);
    expect(
      roadsOf(
        net,
        requiredFixtureValue(route(net, a, b, SHORT), "expected route(net, a, b, SHORT)").edges,
      ),
    ).toEqual([4, 0, 1, 5]);
    const avoid = requiredFixtureValue(
      route(net, a, b, { ...SHORT, avoidFerries: true }),
      "expected route(net, a, b, { ...SHORT, avoidFerries: true })",
    );
    expect(roadsOf(net, avoid.edges)).toEqual([4, 2, 3, 5]);
  });

  describe("ramps are transparent to the change penalty", () => {
    const I95 = { name: "95", lvl: "I", identity: "I95", cls: "A1", type: "" } as const;
    const RAMP = { name: "", lvl: "O", cls: "ramp", ramp: true, type: "" } as const;
    const US1 = { name: "1", lvl: "US", identity: "US1", cls: "A2", type: "" } as const;
    const build = (after: Partial<NetRoad>) =>
      buildNetwork(
        [
          road(
            [
              [-100, LAT],
              [-99.9, LAT],
            ],
            I95,
          ),
          road(
            [
              [-99.9, LAT],
              [-99.89, LAT],
            ],
            RAMP,
          ),
          road(
            [
              [-99.89, LAT],
              [-99.79, LAT],
            ],
            after,
          ),
        ],
        OPTS,
      );
    const travel = (net: Network, r: { edges: number[]; meters: number; seconds: number }) => {
      const a = mustSnap(net, -99.95, LAT);
      const b = mustSnap(net, -99.84, LAT);
      return pathPieces(net, a, b, r).reduce((t, p) => t + p.seconds, 0);
    };
    test("I-95 → ramp → US 1 pays exactly one penalty", () => {
      const net = build(US1);
      const a = mustSnap(net, -99.95, LAT);
      const b = mustSnap(net, -99.84, LAT);
      const r = requiredFixtureValue(route(net, a, b, QUICK), "expected route(net, a, b, QUICK)");
      expect(r.seconds).toBeCloseTo(travel(net, r) + CHANGE_PENALTY_S, 6);
      const pieces = pathPieces(net, a, b, r);
      expect(pieces.map((p) => p.penalty)).toEqual([0, 0, CHANGE_PENALTY_S]);
    });
    test("I-95 → ramp → I-95 pays none", () => {
      const net = build(I95);
      const r = requiredFixtureValue(
        route(net, mustSnap(net, -99.95, LAT), mustSnap(net, -99.84, LAT), QUICK),
        "expected route(net, mustSnap(net, -99.95, LAT), mustSnap(net, -99.84, LAT), QUI",
      );
      expect(r.seconds).toBeCloseTo(travel(net, r), 6);
    });
    test("a stop on a ramp routes, and pays nothing to leave it", () => {
      const net = build(US1);
      const a = mustSnap(net, -99.895, LAT);
      expect(
        requiredFixtureValue(
          net.roads[requiredFixtureValue(net.edges[a.edge], "expected net.edges[a.edge]").road],
          'expected net.roads[requiredFixtureValue(net.edges[a.edge], "expected net.edges[',
        ).cls,
      ).toBe("ramp");
      for (const [lon, road] of [
        [-99.84, 2],
        [-99.95, 0],
      ] as const) {
        const b = mustSnap(net, lon, LAT);
        const r = requiredFixtureValue(route(net, a, b, QUICK), "expected route(net, a, b, QUICK)");
        expect(r).not.toBeNull();
        const pieces = pathPieces(net, a, b, r);
        expect(
          requiredFixtureValue(
            net.edges[
              requiredFixtureValue(pieces[pieces.length - 1], "expected pieces[pieces.length - 1]")
                .edge
            ],
            'expected net.edges[requiredFixtureValue(pieces[pieces.length - 1], "expected pi',
          ).road,
        ).toBe(road);
        expect(r.seconds).toBeCloseTo(
          pieces.reduce((t, p) => t + p.seconds, 0),
          6,
        );
        // And arriving on one from a named road pays nothing either.
        const back = requiredFixtureValue(
          route(net, b, a, QUICK),
          "expected route(net, b, a, QUICK)",
        );
        expect(back.seconds).toBeCloseTo(
          pathPieces(net, b, a, back).reduce((t, p) => t + p.seconds, 0),
          6,
        );
      }
    });
  });

  test("avoid ferries: a TIGER ferry by class", () => {
    const net = buildNetwork(
      twoWays({ cls: "ferry", type: "", lvl: "O" }, { type: "Secondary Highway" }),
      OPTS,
    );
    const a = mustSnap(net, -100.1, LAT);
    const b = mustSnap(net, -98.9, LAT);
    expect(
      roadsOf(
        net,
        requiredFixtureValue(route(net, a, b, SHORT), "expected route(net, a, b, SHORT)").edges,
      ),
    ).toEqual([4, 0, 1, 5]);
    expect(
      roadsOf(
        net,
        requiredFixtureValue(
          route(net, a, b, { ...SHORT, avoidFerries: true }),
          "expected route(net, a, b, { ...SHORT, avoidFerries: true })",
        ).edges,
      ),
    ).toEqual([4, 2, 3, 5]);
    // Never snapped to.
    expect(
      requiredFixtureValue(
        net.edges[mustSnap(net, -99.75, LAT).edge],
        "expected net.edges[mustSnap(net, -99.75, LAT).edge]",
      ).road,
    ).not.toBe(0);
  });

  test("change penalty prefers staying on one road at equal time", () => {
    // Two mirrored ways of equal time; one keeps the stubs' name (S), the other is X.
    const flat = buildNetwork(
      [
        road(
          [
            [-100.2, LAT],
            [-100, LAT],
          ],
          { name: "S" },
        ),
        // way X: 0.01° north (a few metres shorter: meridians converge)
        road(
          [
            [-100, LAT],
            [-100, LAT + 0.01],
            [-99, LAT + 0.01],
            [-99, LAT],
          ],
          { name: "X" },
        ),
        // way S: mirrored south
        road(
          [
            [-100, LAT],
            [-100, LAT - 0.01],
            [-99, LAT - 0.01],
            [-99, LAT],
          ],
          { name: "S" },
        ),
        road(
          [
            [-99, LAT],
            [-98.8, LAT],
          ],
          { name: "S" },
        ),
      ],
      OPTS,
    );
    const a = mustSnap(flat, -100.1, LAT);
    const b = mustSnap(flat, -98.9, LAT);
    const r = requiredFixtureValue(route(flat, a, b, QUICK), "expected route(flat, a, b, QUICK)");
    expect(roadsOf(flat, r.edges)).toEqual([0, 2, 3]);
    // Staying on one road: no penalty in the estimate.
    const travel = r.meters / ((45 * 1609.344) / 3600);
    expect(Math.abs(r.seconds - travel)).toBeLessThan(1e-6 * travel);
    expect(CHANGE_PENALTY_S).toBe(120);
  });

  test("a name change costs the penalty", () => {
    const net = buildNetwork(
      [
        road(
          [
            [-100, LAT],
            [-99.9, LAT],
          ],
          { name: "A" },
        ),
        road(
          [
            [-99.9, LAT],
            [-99.8, LAT],
          ],
          { name: "B" },
        ),
      ],
      OPTS,
    );
    const r = requiredFixtureValue(
      route(net, mustSnap(net, -99.95, LAT), mustSnap(net, -99.85, LAT), QUICK),
      "expected route(net, mustSnap(net, -99.95, LAT), mustSnap(net, -99.85, LAT), QUI",
    );
    const travel = r.meters / ((45 * 1609.344) / 3600);
    expect(r.seconds).toBeCloseTo(travel + CHANGE_PENALTY_S, 6);
  });

  test("TIGER speed", () => {
    // 1609.344 m due north (a meridian: metres per degree are exact).
    const net = buildNetwork(
      [
        road(
          [
            [-100, LAT],
            [-100, LAT + dLat(1609.344)],
          ],
          { cls: "A3", type: "", lvl: "O" },
        ),
      ],
      OPTS,
    );
    expect(speedMph(requiredFixtureValue(net.roads[0], "expected net.roads[0]"))).toBe(40);
    const r = requiredFixtureValue(
      route(net, mustSnap(net, -100, LAT), mustSnap(net, -100, LAT + dLat(1609.344)), QUICK),
      "expected route( net, mustSnap(net, -100, LAT), mustSnap(net, -100, LAT + dLat(1",
    );
    expect(r.meters).toBeCloseTo(1609.344, 3);
    expect(r.seconds).toBeCloseTo(90, 3);
  });

  test("TIGER classes: A1 is limited-access at 60, ramps 30, ferries", () => {
    expect(speedMph(road([], { cls: "A1", lvl: "I" }))).toBe(60);
    expect(speedMph(road([], { cls: "ramp", lvl: "O", type: "" }))).toBe(30);
    expect(speedMph(road([], { cls: "ferry", lvl: "O", type: "" }))).toBe(10);
  });

  test("one road under two names", () => {
    const net = buildNetwork(
      [
        road(
          [
            [-100, LAT],
            [-99.9, LAT],
          ],
          { name: "9", lvl: "S", identity: "S9", cls: "A3" },
        ),
        road(
          [
            [-99.9, LAT],
            [-99.8, LAT],
          ],
          {
            name: "Chester Bowles Hwy",
            alt: "9",
            lvl: "S",
            identity: "S9",
            cls: "A3",
          },
        ),
      ],
      OPTS,
    );
    const r = requiredFixtureValue(
      route(net, mustSnap(net, -99.95, LAT), mustSnap(net, -99.85, LAT), QUICK),
      "expected route(net, mustSnap(net, -99.95, LAT), mustSnap(net, -99.85, LAT), QUI",
    );
    expect(r.seconds).toBeCloseTo(r.meters / ((40 * 1609.344) / 3600), 6);
  });

  test("connectors carry no name: a bridged gap on one road is no change", () => {
    const build = (second: string) =>
      buildNetwork(
        [
          road(
            [
              [-100, LAT],
              [-99.9, LAT],
            ],
            { name: "A" },
          ),
          road(
            [
              [-99.9, LAT + dLat(500)],
              [-99.8, LAT + dLat(500)],
            ],
            { name: second },
          ),
        ],
        { joinMeters: 50, bridgeMeters: 1000 },
      );
    const go = (net: Network) =>
      requiredFixtureValue(
        route(net, mustSnap(net, -99.95, LAT), mustSnap(net, -99.85, LAT), QUICK),
        "expected route(net, mustSnap(net, -99.95, LAT), mustSnap(net, -99.85, LAT), QUI",
      );
    const same = build("A");
    const r = go(same);
    expect(
      r.edges.some((i) => requiredFixtureValue(same.edges[i], "expected same.edges[i]").connector),
    ).toBe(true);
    // The same trip onto a differently named road costs exactly one penalty more.
    expect(go(build("B")).seconds - r.seconds).toBeCloseTo(CHANGE_PENALTY_S, 6);
  });

  test("a stop on a toll road may leave it with avoid tolls; other toll edges stay closed", () => {
    // Deliberate: the snapped edges are where the stops are, so they are used
    // even when avoided; only the rest of the network obeys the avoid flags.
    const net = buildNetwork(
      twoWays({}, {}).map((r, i) => (i === 4 ? { ...r, toll: true } : r)),
      OPTS,
    );
    const a = mustSnap(net, -100.1, LAT);
    expect(
      requiredFixtureValue(
        net.roads[requiredFixtureValue(net.edges[a.edge], "expected net.edges[a.edge]").road],
        'expected net.roads[requiredFixtureValue(net.edges[a.edge], "expected net.edges[',
      ).toll,
    ).toBe(true);
    const b = mustSnap(net, -98.9, LAT);
    expect(route(net, a, b, { ...SHORT, avoidTolls: true })).not.toBeNull();
  });

  test("snap projects onto the segment interior", () => {
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99, LAT],
        ]),
      ],
      OPTS,
    );
    const s = mustSnap(net, -99.75, LAT + dLat(300));
    expect(s.lon).toBeCloseTo(-99.75, 6);
    expect(s.lat).toBeCloseTo(LAT, 6);
    expect(s.meters).toBeGreaterThan(290);
    expect(s.meters).toBeLessThan(310);
    // t runs from the edge's `from` node: a quarter of the way from the west end.
    const e = requiredFixtureValue(net.edges[s.edge], "expected net.edges[s.edge]");
    expect(
      requiredFixtureValue(net.nodes[e.from * 2], "expected net.nodes[e.from * 2]") <
        requiredFixtureValue(net.nodes[e.to * 2], "expected net.nodes[e.to * 2]")
        ? s.t
        : 1 - s.t,
    ).toBeCloseTo(0.25, 3);
  });

  test("snap skips ferries", () => {
    const net = buildNetwork(
      [
        road(
          [
            [-100, LAT],
            [-99, LAT],
          ],
          { type: "Ferry Route", lvl: "F" },
        ),
        road([
          [-100, LAT + 0.1],
          [-99, LAT + 0.1],
        ]),
      ],
      OPTS,
    );
    const s = mustSnap(net, -99.5, LAT);
    expect(requiredFixtureValue(net.edges[s.edge], "expected net.edges[s.edge]").road).toBe(1);
  });

  test("disconnected stops return null", () => {
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99, LAT],
        ]),
        road([
          [-90, LAT],
          [-89, LAT],
        ]),
      ],
      OPTS,
    );
    const a = mustSnap(net, -99.5, LAT);
    const b = mustSnap(net, -89.5, LAT);
    expect(route(net, a, b, QUICK)).toBeNull();
    expect(route(net, a, b, SHORT)).toBeNull();
  });

  test("same snap returns zero-length path", () => {
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99, LAT],
        ]),
      ],
      OPTS,
    );
    const a = mustSnap(net, -99.5, LAT);
    const r = requiredFixtureValue(route(net, a, a, QUICK), "expected route(net, a, a, QUICK)");
    expect(r).toEqual({ edges: [], meters: 0, seconds: 0 });
  });

  test("two stops on one edge travel straight along it, in either direction", () => {
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99, LAT],
        ]),
      ],
      OPTS,
    );
    const a = mustSnap(net, -99.8, LAT);
    const b = mustSnap(net, -99.3, LAT);
    const fwd = requiredFixtureValue(route(net, a, b, SHORT), "expected route(net, a, b, SHORT)");
    const back = requiredFixtureValue(route(net, b, a, SHORT), "expected route(net, b, a, SHORT)");
    // Snaps interpolate in lon/lat, so along a long segment on a parallel the
    // split is a hair off the great-circle one: compare relatively.
    const want = haversineMeters(-99.8, LAT, -99.3, LAT);
    expect(Math.abs(fwd.meters - want) / want).toBeLessThan(1e-5);
    expect(Math.abs(back.meters - want) / want).toBeLessThan(1e-5);
    expect(
      requiredFixtureValue(
        net.edges[requiredFixtureValue(fwd.edges[0], "expected fwd.edges[0]")],
        'expected net.edges[requiredFixtureValue(fwd.edges[0], "expected fwd.edges[0]")]',
      ).from,
    ).not.toBe(
      requiredFixtureValue(
        net.edges[requiredFixtureValue(back.edges[0], "expected back.edges[0]")],
        'expected net.edges[requiredFixtureValue(back.edges[0], "expected back.edges[0]"',
      ).from,
    );
    expect(fwd.edges.length).toBe(1);
    const line = pathCoords(net, a, b, fwd);
    expect(requiredFixtureValue(line[0], "expected line[0]")[0]).toBeCloseTo(-99.8, 6);
    expect(
      requiredFixtureValue(line[line.length - 1], "expected line[line.length - 1]")[0],
    ).toBeCloseTo(-99.3, 6);
  });

  test("path coordinates start and end at the snapped points", () => {
    const net = buildNetwork(twoWays({}, {}), OPTS);
    const a = mustSnap(net, -100.1, LAT + dLat(200));
    const b = mustSnap(net, -98.9, LAT);
    const r = requiredFixtureValue(route(net, a, b, SHORT), "expected route(net, a, b, SHORT)");
    const line = pathCoords(net, a, b, r);
    expect(line[0]).toEqual([a.lon, a.lat]);
    expect(line[line.length - 1]).toEqual([b.lon, b.lat]);
    let m = 0;
    for (let k = 1; k < line.length; k++)
      m += haversineMeters(
        requiredFixtureValue(line[k - 1], "expected line[k - 1]")[0],
        requiredFixtureValue(line[k - 1], "expected line[k - 1]")[1],
        requiredFixtureValue(line[k], "expected line[k]")[0],
        requiredFixtureValue(line[k], "expected line[k]")[1],
      );
    expect(m).toBeCloseTo(r.meters, 3);
  });
});

// ── Oracle: A* against a plain Dijkstra over the same cost model ────────────

const MPH = 1609.344 / 3600;

/**
 * Textbook Dijkstra, written independently of router.ts: states are
 * (node, last route) with a string key, a simple binary heap, the same
 * snaps, edge lengths from the edge geometry, speeds from speedMph,
 * connectors at 25 mph keeping the last route, and the change penalty in
 * Quickest only.
 */
function dijkstra(net: Network, a: Snap, b: Snap, o: RouteOptions, len: Float64Array): number {
  const quick = o.objective === "quickest";
  /** Closed when avoided; the snapped edges are where the stops are and stay open. */
  const closed = (i: number): boolean => {
    const e = requiredFixtureValue(net.edges[i], "expected net.edges[i]");
    if (e.connector) return false;
    const r = requiredFixtureValue(net.roads[e.road], "expected net.roads[e.road]");
    return (
      (o.avoidTolls && r.toll) || (o.avoidFerries && (r.lvl === "F" || r.type === "Ferry Route"))
    );
  };
  const cost = (i: number): number => {
    const e = requiredFixtureValue(net.edges[i], "expected net.edges[i]");
    if (!quick) return requiredFixtureValue(len[i], "expected len[i]");
    return (
      requiredFixtureValue(len[i], "expected len[i]") /
      ((e.connector
        ? 25
        : speedMph(requiredFixtureValue(net.roads[e.road], "expected net.roads[e.road]"))) *
        MPH)
    );
  };
  const keyOf = (i: number): string => {
    const r = requiredFixtureValue(
      net.roads[requiredFixtureValue(net.edges[i], "expected net.edges[i]").road],
      'expected net.roads[requiredFixtureValue(net.edges[i], "expected net.edges[i]").',
    );
    return `${r.lvl}:${r.name}`;
  };
  const ea = requiredFixtureValue(net.edges[a.edge], "expected net.edges[a.edge]");
  const eb = requiredFixtureValue(net.edges[b.edge], "expected net.edges[b.edge]");
  const aKey = quick ? keyOf(a.edge) : "";
  const bKey = quick ? keyOf(b.edge) : "";
  let best = Infinity;
  // Both stops on one undirected edge: straight along it.
  if (a.edge === b.edge) best = Math.abs(a.t - b.t) * cost(a.edge);
  else if (
    ea.from === eb.to &&
    ea.to === eb.from &&
    ea.road === eb.road &&
    ea.seg[0] === eb.seg[1] &&
    ea.seg[1] === eb.seg[0] &&
    !ea.connector === !eb.connector
  )
    best = Math.abs(a.t - (1 - b.t)) * cost(a.edge);
  const dist = new Map<string, number>();
  const heap: [number, number, string][] = [];
  const push = (d: number, v: number, k: string) => {
    const id = `${String(v)}|${k}`;
    if (d >= (dist.get(id) ?? Infinity)) return;
    dist.set(id, d);
    heap.push([d, v, k]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (
        requiredFixtureValue(heap[p], "expected heap[p]")[0] <=
        requiredFixtureValue(heap[i], "expected heap[i]")[0]
      )
        break;
      [heap[p], heap[i]] = [
        requiredFixtureValue(heap[i], "expected heap[i]"),
        requiredFixtureValue(heap[p], "expected heap[p]"),
      ];
      i = p;
    }
  };
  const pop = (): [number, number, string] => {
    const top = requiredFixtureValue(heap[0], "expected heap[0]");
    const last = requiredFixtureValue(heap.pop(), "expected heap.pop()");
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (
          l < heap.length &&
          requiredFixtureValue(heap[l], "expected heap[l]")[0] <
            requiredFixtureValue(heap[m], "expected heap[m]")[0]
        )
          m = l;
        if (
          r < heap.length &&
          requiredFixtureValue(heap[r], "expected heap[r]")[0] <
            requiredFixtureValue(heap[m], "expected heap[m]")[0]
        )
          m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [
          requiredFixtureValue(heap[i], "expected heap[i]"),
          requiredFixtureValue(heap[m], "expected heap[m]"),
        ];
        i = m;
      }
    }
    return top;
  };
  push((1 - a.t) * cost(a.edge), ea.to, aKey);
  push(a.t * cost(a.edge), ea.from, aKey);
  while (heap.length) {
    const [d, v, k] = pop();
    if (d > (dist.get(`${String(v)}|${k}`) ?? Infinity)) continue;
    if (d >= best) break;
    const pen = quick && k !== bKey ? CHANGE_PENALTY_S : 0;
    if (v === eb.from) best = Math.min(best, d + b.t * cost(b.edge) + pen);
    if (v === eb.to) best = Math.min(best, d + (1 - b.t) * cost(b.edge) + pen);
    for (
      let i = requiredFixtureValue(net.out[v], "expected net.out[v]");
      i < requiredFixtureValue(net.out[v + 1], "expected net.out[v + 1]");
      i++
    ) {
      if (closed(i)) continue;
      const e = requiredFixtureValue(net.edges[i], "expected net.edges[i]");
      let nk = k;
      let p = 0;
      if (quick && !e.connector) {
        nk = keyOf(i);
        if (nk !== k) p = CHANGE_PENALTY_S;
      }
      push(d + cost(i) + p, e.to, nk);
    }
  }
  return best;
}

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("A* equals Dijkstra on us-routing.json", () => {
  const PAIRS = 200;
  const BATCHES = 4;
  let net: Network;
  let len: Float64Array;
  let cityList: { name: string; lon: number; lat: number }[] = [];
  let pairs: [Snap, Snap][] = [];
  let skipped = 0;
  const islanded: string[] = [];

  beforeAll(() => {
    const roads = routingRoads(
      JSON.parse(
        readFileSync(new URL("./us-routing.json", import.meta.url), "utf8"),
      ) as RoutingFile,
    );
    net = buildNetwork(roads, {
      joinMeters: NE_JOIN_METERS,
      bridgeMeters: NE_BRIDGE_METERS,
      linkMeters: NE_LINK_METERS,
    });
    len = new Float64Array(net.edges.length);
    for (let i = 0; i < net.edges.length; i++) {
      const g = edgeGeometry(net, requiredFixtureValue(net.edges[i], "expected net.edges[i]"));
      let m = 0;
      for (let k = 1; k < g.length; k++)
        m += haversineMeters(
          requiredFixtureValue(g[k - 1], "expected g[k - 1]")[0],
          requiredFixtureValue(g[k - 1], "expected g[k - 1]")[1],
          requiredFixtureValue(g[k], "expected g[k]")[0],
          requiredFixtureValue(g[k], "expected g[k]")[1],
        );
      len[i] = m;
    }
    // Components, to skip pairs whose snaps cannot reach each other.
    const n = net.nodes.length / 2;
    const parent = Int32Array.from({ length: n }, (_, i) => i);
    const find = (x: number): number => {
      while (parent[x] !== x)
        x = parent[x] = requiredFixtureValue(
          parent[requiredFixtureValue(parent[x], "expected parent[x]")],
          'expected parent[requiredFixtureValue(parent[x], "expected parent[x]")]',
        );
      return x;
    };
    for (const e of net.edges) parent[find(e.from)] = find(e.to);
    const cities = (
      JSON.parse(readFileSync(new URL("./us.json", import.meta.url), "utf8")) as {
        cities: { name: string; lon: number; lat: number }[];
      }
    ).cities;
    let main = 0;
    const sizes = new Map<number, number>();
    for (let v = 0; v < n; v++) {
      const r = find(v);
      sizes.set(r, (sizes.get(r) ?? 0) + 1);
      if (requiredFixtureValue(sizes.get(r), "expected sizes.get(r)") > (sizes.get(main) ?? 0))
        main = r;
    }
    cityList = cities;
    for (const c of cities) {
      const s = mustSnap(net, c.lon, c.lat);
      if (
        find(requiredFixtureValue(net.edges[s.edge], "expected net.edges[s.edge]").from) !==
        find(main)
      )
        islanded.push(c.name);
    }
    const next = rng(20261112);
    const snaps = new Map<number, Snap>();
    const snapCity = (i: number): Snap => {
      let s = snaps.get(i);
      if (!s) {
        s = mustSnap(
          net,
          requiredFixtureValue(cities[i], "expected cities[i]").lon,
          requiredFixtureValue(cities[i], "expected cities[i]").lat,
        );
        snaps.set(i, s);
      }
      return s;
    };
    while (pairs.length + skipped < PAIRS) {
      const i = Math.floor(next() * cities.length);
      let j = Math.floor(next() * (cities.length - 1));
      if (j >= i) j++;
      const a = snapCity(i);
      const b = snapCity(j);
      if (
        find(requiredFixtureValue(net.edges[a.edge], "expected net.edges[a.edge]").from) !==
        find(requiredFixtureValue(net.edges[b.edge], "expected net.edges[b.edge]").from)
      )
        skipped++;
      else pairs.push([a, b]);
    }
  });

  test("every city snaps onto the main network; at most 2% of pairs skipped", () => {
    // Tucson (AZ 210) and El Paso (TX 20) snapped to islands more than the
    // 1 km bridge off until island links (linkMeters) joined them.
    expect(islanded).toEqual([]);
    expect(skipped).toBeLessThanOrEqual(PAIRS * 0.02);
    expect(pairs.length + skipped).toBe(PAIRS);
  });

  test("Tucson → Phoenix and El Paso → Albuquerque route", () => {
    const at = (n: string) => {
      const c = requiredFixtureValue(
        cityList.find((x) => x.name === n),
        "expected cityList.find((x) => x.name === n)",
      );
      return mustSnap(net, c.lon, c.lat);
    };
    for (const [from, to, miles] of [
      ["Tucson", "Phoenix", 115],
      ["El Paso", "Albuquerque", 265],
    ] as const) {
      const r = route(net, at(from), at(to), QUICK);
      expect(r).not.toBeNull();
      // Road miles near the real drive, not a detour across the island gap.
      expect(requiredFixtureValue(r, "expected r").meters / 1609.344).toBeGreaterThan(miles * 0.8);
      expect(requiredFixtureValue(r, "expected r").meters / 1609.344).toBeLessThan(miles * 1.25);
    }
  });

  test("known answers: the main road between real cities", () => {
    /** The route a trip spends most miles on ("I 15"). */
    const main = (from: string, to: string, objective: Objective): string => {
      const at = (n: string) => {
        const c = requiredFixtureValue(
          cityList.find((x) => x.name === n),
          "expected cityList.find((x) => x.name === n)",
        );
        return mustSnap(net, c.lon, c.lat);
      };
      const r = requiredFixtureValue(
        route(net, at(from), at(to), {
          objective,
          avoidTolls: false,
          avoidFerries: false,
        }),
        "expected route(net, at(from), at(to), { objective, avoidTolls: false, avoidFerr",
      );
      const by = new Map<string, number>();
      for (const i of r.edges) {
        const e = requiredFixtureValue(net.edges[i], "expected net.edges[i]");
        if (e.connector) continue;
        const k = `${requiredFixtureValue(net.roads[e.road], "expected net.roads[e.road]").lvl} ${requiredFixtureValue(net.roads[e.road], "expected net.roads[e.road]").name}`;
        by.set(k, (by.get(k) ?? 0) + e.meters);
      }
      return requiredFixtureValue(
        [...by].sort((x, y) => y[1] - x[1])[0],
        "expected [...by].sort((x, y) => y[1] - x[1])[0]",
      )[0];
    };
    expect(main("Los Angeles", "Las Vegas", "quickest")).toBe("I 15");
    expect(main("Chicago", "Milwaukee", "quickest")).toBe("I 94");
    // Quickest stays on the Interstate; Shortest takes the shorter US 40.
    expect(main("Denver", "Salt Lake City", "quickest")).toBe("I 80");
    expect(main("Denver", "Salt Lake City", "shortest")).toBe("US 40");
  });

  /** Compares A* with Dijkstra for one pair and set of options. */
  const check = (a: Snap, b: Snap, o: RouteOptions): void => {
    const r = route(net, a, b, o);
    const want = dijkstra(net, a, b, o, len);
    const label = `${o.objective}${o.avoidTolls ? " avoid tolls" : ""}${o.avoidFerries ? " avoid ferries" : ""}`;
    if (want === Infinity) {
      if (r !== null) throw new Error(`${label}: A* found a route Dijkstra did not`);
      return;
    }
    if (r === null) throw new Error(`${label}: A* found no route; Dijkstra ${String(want)}`);
    for (let k = 1; k < r.edges.length; k++)
      expect(
        requiredFixtureValue(
          net.edges[requiredFixtureValue(r.edges[k], "expected r.edges[k]")],
          'expected net.edges[requiredFixtureValue(r.edges[k], "expected r.edges[k]")]',
        ).from,
      ).toBe(
        requiredFixtureValue(
          net.edges[requiredFixtureValue(r.edges[k - 1], "expected r.edges[k - 1]")],
          'expected net.edges[requiredFixtureValue(r.edges[k - 1], "expected r.edges[k - 1',
        ).to,
      );
    const got = o.objective === "quickest" ? r.seconds : r.meters;
    if (Math.abs(got - want) > 1e-6 * Math.max(1, want))
      throw new Error(`${label}: A* ${String(got)} vs Dijkstra ${String(want)}`);
  };

  // Batch 1 also compares the avoid options (tolls, ferries, both): one test
  // per option, so each test does about a batch's work (all four in one test
  // took ~6 s idle, past the 15 s limit on a loaded CI runner).
  const AVOIDS = [
    { label: "", avoidTolls: false, avoidFerries: false },
    { label: ", avoid tolls", avoidTolls: true, avoidFerries: false },
    { label: ", avoid ferries", avoidTolls: false, avoidFerries: true },
    { label: ", avoid tolls and ferries", avoidTolls: true, avoidFerries: true },
  ] as const;
  for (let batch = 0; batch < BATCHES; batch++) {
    for (const { label, avoidTolls, avoidFerries } of batch === 0 ? AVOIDS : AVOIDS.slice(0, 1)) {
      test(`batch ${String(batch + 1)} of ${String(BATCHES)}: both objectives${label}`, () => {
        const per = Math.ceil(pairs.length / BATCHES);
        for (const [a, b] of pairs.slice(batch * per, (batch + 1) * per))
          for (const objective of ["quickest", "shortest"] as const)
            check(a, b, { objective, avoidTolls, avoidFerries });
      });
    }
  }

  test("the avoid options change some routes in batch 1", () => {
    // Guards the avoid comparison against being vacuous.
    const per = Math.ceil(pairs.length / BATCHES);
    let changed = 0;
    for (const [a, b] of pairs.slice(0, per)) {
      const plain = route(net, a, b, QUICK);
      const avoid = route(net, a, b, { ...QUICK, avoidTolls: true, avoidFerries: true });
      if (plain && avoid && Math.abs(plain.seconds - avoid.seconds) > 1e-6) changed++;
    }
    expect(changed).toBeGreaterThan(0);
  });
});

describe("one-way snapped roads", () => {
  for (const options of [QUICK, SHORT]) {
    test(options.objective, () => {
      const segment = (x: number, y: number, oneWay = false) =>
        road(
          [
            [x, LAT],
            [y, LAT],
          ],
          oneWay ? { oneWay: true } : {},
        );
      // Store the middle road east-to-west. The indexed snap can be on
      // either of the two geometry edges, independently of travel direction.
      const net = buildNetwork([segment(0, 1), segment(2, 1, true), segment(2, 3)], OPTS);
      const drive = (x: number, y: number) =>
        route(net, mustSnap(net, x, LAT), mustSnap(net, y, LAT), options);
      expect(drive(1.75, 1.25)).not.toBeNull();
      expect(drive(1.25, 1.75)).toBeNull();
      expect(drive(1.5, 2.5)).toBeNull();
      expect(drive(0.5, 1.5)).toBeNull();
      expect(drive(0.5, 2.5)).toBeNull();
      expect(drive(2.5, 0.5)).not.toBeNull();
      expect(drive(1.5, 1.5)?.meters).toBe(0);
      expect(drive(1, 0.5)).not.toBeNull();
      expect(drive(2.5, 2)).not.toBeNull();
    });
  }
});
