import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  buildNetwork,
  edgeGeometry,
  limitedAccess,
  type NetRoad,
  type Network,
} from "./network.ts";

// Metres per degree of latitude on the mean-radius sphere (R = 6,371,008.8 m).
const M_PER_DEG = (6_371_008.8 * Math.PI) / 180;
/** Degrees of latitude for a distance in metres. */
const dLat = (m: number) => m / M_PER_DEG;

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

/** Node ids an edge of `road` touches. */
function nodesOf(net: Network, roadIdx: number): Set<number> {
  const s = new Set<number>();
  for (const e of net.edges) if (e.road === roadIdx) s.add(e.from).add(e.to);
  return s;
}
function shared(net: Network, a: number, b: number): number[] {
  const nb = nodesOf(net, b);
  return [...nodesOf(net, a)].filter((n) => nb.has(n));
}
function edgesOf(net: Network, roadIdx: number) {
  return net.edges.filter((e) => e.road === roadIdx);
}

const LAT = 40;
const OPTS = { joinMeters: 50 };

describe("buildNetwork", () => {
  test("endpoints within 50 m join", () => {
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99.9, LAT],
        ]),
        road([
          [-99.9, LAT + dLat(40)],
          [-99.8, LAT + dLat(40)],
        ]),
      ],
      OPTS,
    );
    expect(shared(net, 0, 1).length).toBe(1);
    expect(net.nodes.length / 2).toBe(3);
  });

  test("endpoints 60 m apart do not", () => {
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99.9, LAT],
        ]),
        road([
          [-99.9, LAT + dLat(60)],
          [-99.8, LAT + dLat(60)],
        ]),
      ],
      OPTS,
    );
    expect(shared(net, 0, 1).length).toBe(0);
    expect(net.nodes.length / 2).toBe(4);
  });

  test("T-junction splits the other road", () => {
    // Road 1 ends 30 m north of road 0's middle.
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99.8, LAT],
        ]),
        road([
          [-99.9, LAT + 0.1],
          [-99.9, LAT + dLat(30)],
        ]),
      ],
      OPTS,
    );
    expect(shared(net, 0, 1).length).toBe(1);
    expect(edgesOf(net, 0).length).toBe(4); // two pieces, both directions
    const half = edgesOf(net, 0).map((e) => e.meters);
    const whole = (0.2 * M_PER_DEG * Math.cos((LAT * Math.PI) / 180)) / 2;
    for (const m of half) expect(Math.abs(m - whole)).toBeLessThan(5);
    // The split piece's geometry ends exactly at the shared node.
    const piece = requiredFixtureValue(edgesOf(net, 0)[0], "expected edgesOf(net, 0)[0]");
    const geom = edgeGeometry(net, piece);
    const to = piece.to;
    expect(geom[geom.length - 1]).toEqual([
      requiredFixtureValue(net.nodes[to * 2], "expected net.nodes[to * 2]"),
      requiredFixtureValue(net.nodes[to * 2 + 1], "expected net.nodes[to * 2 + 1]"),
    ]);
    // The split point is a vertex of the network's copy of the road; segs are indices.
    expect(requiredFixtureValue(net.roads[0], "expected net.roads[0]").pts.length).toBe(3);
    for (const e of net.edges) for (const i of e.seg) expect(Number.isInteger(i)).toBe(true);
  });

  test("T-junction onto an Interstate or expressway too", () => {
    for (const over of [{ lvl: "I" as const }, { expressway: true }]) {
      const net = buildNetwork(
        [
          road(
            [
              [-100, LAT],
              [-99.8, LAT],
            ],
            over,
          ),
          road([
            [-99.9, LAT + 0.1],
            [-99.9, LAT + dLat(30)],
          ]),
        ],
        OPTS,
      );
      expect(shared(net, 0, 1).length).toBe(1);
      expect(edgesOf(net, 0).length).toBe(4);
    }
  });

  test("a crossing is a junction: both roads split there", () => {
    const net = buildNetwork(
      [
        road(
          [
            [-100, LAT],
            [-99.8, LAT],
          ],
          { lvl: "I" },
        ),
        road([
          [-99.9, LAT - 0.1],
          [-99.9, LAT + 0.1],
        ]),
      ],
      OPTS,
    );
    expect(shared(net, 0, 1).length).toBe(1);
    expect(net.nodes.length / 2).toBe(5);
    expect(edgesOf(net, 0).length).toBe(4);
    expect(edgesOf(net, 1).length).toBe(4);
    expect(net.stats.crossings).toBe(1);
  });

  test("ferries do not cross roads", () => {
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99.8, LAT],
        ]),
        road(
          [
            [-99.9, LAT - 0.1],
            [-99.9, LAT + 0.1],
          ],
          { lvl: "F", type: "Ferry Route" },
        ),
      ],
      OPTS,
    );
    expect(shared(net, 0, 1).length).toBe(0);
  });

  test("dangling end bridges within N km with a connector edge", () => {
    // Road 1 stops 500 m short of road 0's middle.
    const roads = [
      road([
        [-100, LAT],
        [-99.8, LAT],
      ]),
      road([
        [-99.9, LAT + 0.1],
        [-99.9, LAT + dLat(500)],
      ]),
    ];
    expect(buildNetwork(roads, { joinMeters: 50, bridgeMeters: 300 }).stats.connectors).toBe(0);
    const net = buildNetwork(roads, { joinMeters: 50, bridgeMeters: 1000 });
    const conn = net.edges.filter((e) => e.connector);
    expect(conn.length).toBe(2);
    for (const e of conn) {
      expect(Math.abs(e.meters - 500)).toBeLessThan(1);
      expect(edgeGeometry(net, e).length).toBe(2);
    }
    expect(net.edges.filter((e) => !e.connector && e.road === 0).length).toBe(4); // road 0 split
    expect(net.stats.connectors).toBe(1);
  });

  test("pieces off the largest link to it within linkMeters", () => {
    // Main: a long road. Island: a short road 3 km north of its middle (past
    // the 1 km bridge), lying parallel so neither end dangles toward it.
    const main = road([
      [-101, LAT],
      [-99, LAT],
    ]);
    const island = road(
      [
        [-100.02, LAT + dLat(3000)],
        [-99.98, LAT + dLat(3000)],
      ],
      { name: "I" },
    );
    const far = road(
      [
        [-100.02, LAT + dLat(20_000)],
        [-99.98, LAT + dLat(20_000)],
      ],
      { name: "F" },
    );
    const opts = { joinMeters: 50, bridgeMeters: 1000 };
    expect(buildNetwork([main, island], opts).stats.componentLinks).toBe(0);
    const net = buildNetwork([main, island, far], { ...opts, linkMeters: 10_000 });
    expect(net.stats.componentLinks).toBe(1); // the island; `far` is 20 km off
    const links = net.edges.filter((e) => e.connector);
    expect(links.length).toBe(2);
    for (const e of links) expect(Math.abs(e.meters - 3000)).toBeLessThan(5);
    // The main road is split where the link lands.
    expect(net.edges.filter((e) => !e.connector && e.road === 0).length).toBe(4);
  });

  test("ferries never get connectors", () => {
    const ferry = { lvl: "F" as const, type: "Ferry Route" };
    // A ferry ending 500 m from a road, and a road ending 500 m from a ferry.
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99.8, LAT],
        ]),
        road(
          [
            [-99.9, LAT + 0.1],
            [-99.9, LAT + dLat(500)],
          ],
          ferry,
        ),
        road(
          [
            [-90, LAT],
            [-89.8, LAT],
          ],
          ferry,
        ),
        road([
          [-89.9, LAT + 0.1],
          [-89.9, LAT + dLat(500)],
        ]),
      ],
      { joinMeters: 50, bridgeMeters: 1000 },
    );
    expect(net.edges.some((e) => e.connector)).toBe(false);
  });

  test("an endpoint near several roads joins the nearest only", () => {
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99.8, LAT],
        ]),
        road([
          [-100, LAT + dLat(70)],
          [-99.8, LAT + dLat(70)],
        ]),
        // Ends 30 m north of road 0 and 40 m south of road 1.
        road([
          [-99.9, LAT - 0.1],
          [-99.9, LAT + dLat(30)],
        ]),
      ],
      OPTS,
    );
    expect(shared(net, 0, 2).length).toBe(1);
    expect(shared(net, 1, 2).length).toBe(0);
  });

  test("edge meters are haversine sums", () => {
    const net = buildNetwork(
      [
        road([
          [-100, 40],
          [-100, 40.5],
          [-100, 41],
        ]),
      ],
      OPTS,
    );
    expect(net.edges.length).toBe(2);
    for (const e of net.edges) expect(Math.abs(e.meters - 111_195)).toBeLessThan(1);
  });

  test("edges come in both directions and CSR offsets index them by from-node", () => {
    const net = buildNetwork(
      [
        road([
          [-100, LAT],
          [-99.9, LAT],
        ]),
        road([
          [-99.9, LAT],
          [-99.8, LAT],
        ]),
      ],
      OPTS,
    );
    const n = net.nodes.length / 2;
    expect(net.out.length).toBe(n + 1);
    expect(net.out[n]).toBe(net.edges.length);
    for (let v = 0; v < n; v++)
      for (
        let i = requiredFixtureValue(net.out[v], "expected net.out[v]");
        i < requiredFixtureValue(net.out[v + 1], "expected net.out[v + 1]");
        i++
      )
        expect(requiredFixtureValue(net.edges[i], "expected net.edges[i]").from).toBe(v);
    for (const e of net.edges)
      expect(net.edges.some((f) => f.from === e.to && f.to === e.from && f.road === e.road)).toBe(
        true,
      );
  });

  test("limitedAccess is Interstate or expressway", () => {
    expect(limitedAccess(road([], { lvl: "I" }))).toBe(true);
    expect(limitedAccess(road([], { expressway: true }))).toBe(true);
    expect(limitedAccess(road([], { lvl: "US" }))).toBe(false);
  });
});
