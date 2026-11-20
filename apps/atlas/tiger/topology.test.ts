import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { route, snap } from "../router.ts";
import type { TigerClass } from "./classes.ts";
import {
  buildTigerNetwork,
  isLimitedAccessEnd,
  layerChains,
  nodeLayers,
  roadIdentity,
  topoInput,
  type TopoChain,
} from "./topology.ts";

const ep = (cls: TigerClass, ...identities: string[]) => ({ cls, identities });

describe("nodeLayers", () => {
  test("a freeway passing over a street: freeway 1, street 0", () => {
    expect(nodeLayers([ep("A4", "N:SPRINGBROOK RD"), ep("A1", "I95"), ep("A1", "I95")])).toEqual([
      0, 1, 1,
    ]);
  });
  test("a ramp at a freeway node is on the freeway side; a street there is not", () => {
    expect(
      nodeLayers([ep("A1", "I95"), ep("ramp"), ep("A1", "I95", "US1"), ep("A2", "US1")]),
    ).toEqual([1, 1, 1, 0]);
  });
  test("a ramp with no freeway at the node is on layer 0", () => {
    expect(nodeLayers([ep("ramp"), ep("A3", "N:MAIN ST")])).toEqual([0, 0]);
  });
  test("a freeway terminus puts every chain on layer 1", () => {
    // Saybrook Rd carries S82 too, but it is A3: only A1 chains continue a freeway.
    const at = [ep("A3", "S82", "S154"), ep("A1", "S82"), ep("A3", "S154")];
    expect(isLimitedAccessEnd(at)).toBe(true);
    expect(nodeLayers(at)).toEqual([1, 1, 1]);
  });
  test("a concurrency continues when any identity is shared", () => {
    // CT 9 + CT 17 meeting CT 17-only chains.
    const at = [ep("A1", "S9", "S17"), ep("A1", "S17"), ep("A3", "N:MAIN ST")];
    expect(isLimitedAccessEnd(at)).toBe(false);
    expect(nodeLayers(at)).toEqual([1, 1, 0]);
  });
  test("disjoint identities end both freeways", () => {
    expect(isLimitedAccessEnd([ep("A1", "S9"), ep("A1", "S17"), ep("A4", "N:X")])).toBe(true);
  });
  test("an unnamed freeway is a wildcard: it never creates an end", () => {
    expect(isLimitedAccessEnd([ep("A1"), ep("A1", "I95"), ep("A4", "N:X")])).toBe(false);
    expect(isLimitedAccessEnd([ep("A1"), ep("A1", "S9"), ep("A1", "S17")])).toBe(false);
    // Alone at a node, it still does not end.
    expect(isLimitedAccessEnd([ep("A1"), ep("A4", "N:X")])).toBe(false);
    expect(nodeLayers([ep("A1"), ep("A4", "N:X")])).toEqual([1, 0]);
  });
  test("a lone named freeway end is an end", () => {
    expect(nodeLayers([ep("A1", "I95"), ep("A4", "N:X")])).toEqual([1, 1]);
  });
});

function chain(
  tlid: number,
  cls: TigerClass,
  identities: string[],
  pts: [number, number][],
  name = "",
): Omit<TopoChain, "ends"> {
  const identity = identities[0];
  return {
    tlid,
    cls,
    identities,
    pts,
    road: { name, lvl: "O", ...(identity ? { identity } : {}) },
  };
}

describe("buildTigerNetwork", () => {
  // A freeway west→east over a street south→north at (0, 0); the street meets
  // the freeway's coordinate but there is no exit.
  const chains = layerChains([
    chain(
      1,
      "A1",
      ["I95"],
      [
        [-10000, 0],
        [0, 0],
      ],
      "95",
    ),
    chain(
      2,
      "A1",
      ["I95"],
      [
        [0, 0],
        [10000, 0],
      ],
      "95",
    ),
    chain(
      3,
      "A4",
      ["N:X"],
      [
        [0, -10000],
        [0, 0],
      ],
      "X",
    ),
    chain(
      4,
      "A4",
      ["N:X"],
      [
        [0, 0],
        [0, 10000],
      ],
      "X",
    ),
  ]);
  const { net, keys, chainOfRoad } = buildTigerNetwork(chains);

  test("networks over the same chain objects share their roads (Task 18b)", () => {
    const again = buildTigerNetwork([
      requiredFixtureValue(chains[2], "expected chains[2]"),
      requiredFixtureValue(chains[0], "expected chains[0]"),
    ]);
    expect(again.net.roads[0]).toBe(requiredFixtureValue(net.roads[2], "expected net.roads[2]"));
    expect(again.net.roads[1]).toBe(requiredFixtureValue(net.roads[0], "expected net.roads[0]"));
    // Nodes are numbered afresh; each road's ends still match its chain.
    for (const e of again.net.edges) {
      const c = requiredFixtureValue(
        [
          requiredFixtureValue(chains[2], "expected chains[2]"),
          requiredFixtureValue(chains[0], "expected chains[0]"),
        ][requiredFixtureValue(again.chainOfRoad[e.road], "expected again.chainOfRoad[e.road]")],
        'expected [requiredFixtureValue(chains[2], "expected chains[2]"), requiredFixtur',
      );
      const end =
        e.seg[0] === 0
          ? requiredFixtureValue(c.pts[0], "expected c.pts[0]")
          : requiredFixtureValue(c.pts[c.pts.length - 1], "expected c.pts[c.pts.length - 1]");
      expect([again.keys.lon[e.from], again.keys.lat[e.from]]).toEqual(end);
    }
  });

  test("two nodes at the overpass coordinate, one per layer", () => {
    const at = [...keys.lon.keys()].filter((v) => keys.lon[v] === 0 && keys.lat[v] === 0);
    expect(at.map((v) => keys.layer[v]).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([0, 1]);
    expect(net.nodes.length).toBe(2 * keys.lon.length);
    expect(Array.from(chainOfRoad)).toEqual([0, 1, 2, 3]);
  });
  test("one edge each way per chain, CSR by from-node, metres along the line", () => {
    expect(net.edges.length).toBe(8);
    for (let v = 0; v < keys.lon.length; v++)
      for (
        let i = requiredFixtureValue(net.out[v], "expected net.out[v]");
        i < requiredFixtureValue(net.out[v + 1], "expected net.out[v + 1]");
        i++
      )
        expect(requiredFixtureValue(net.edges[i], "expected net.edges[i]").from).toBe(v);
    expect(requiredFixtureValue(net.edges[0], "expected net.edges[0]").meters).toBeCloseTo(
      1111.95,
      1,
    );
  });
  test("the street cannot reach the freeway", () => {
    const a = requiredFixtureValue(snap(net, 0, -0.005), "expected snap(net, 0, -0.005)");
    const b = requiredFixtureValue(snap(net, 0.005, 0), "expected snap(net, 0.005, 0)");
    expect(
      requiredFixtureValue(
        net.roads[requiredFixtureValue(net.edges[a.edge], "expected net.edges[a.edge]").road],
        'expected net.roads[requiredFixtureValue(net.edges[a.edge], "expected net.edges[',
      ).tlid,
    ).toBe(3);
    expect(
      requiredFixtureValue(
        net.roads[requiredFixtureValue(net.edges[b.edge], "expected net.edges[b.edge]").road],
        'expected net.roads[requiredFixtureValue(net.edges[b.edge], "expected net.edges[',
      ).tlid,
    ).toBe(2);
    const o = { objective: "quickest", avoidTolls: false, avoidFerries: false } as const;
    expect(route(net, a, b, o)).toBeNull();
  });
  test("roads carry the TIGER fields", () => {
    expect(net.roads[0]).toMatchObject({ cls: "A1", tlid: 1, identity: "I95" });
  });
});

const feat = (name: string, type = "") => ({ dirp: "", name, type, dirs: "" });
const at = (
  cls: TigerClass,
  primary: ReturnType<typeof feat> | null,
  alts = [] as ReturnType<typeof feat>[],
) =>
  topoInput({
    tlid: 1,
    cls,
    primary,
    alts,
    pts: [
      [0, 0],
      [1, 1],
    ],
  }).road.identity;

describe("road identity (topoInput)", () => {
  test("the key of the route the road is shown as", () => {
    expect(at("A3", feat("State Hwy 9"))).toBe("S9");
    expect(at("A1", feat("Chester Bowles", "Hwy"), [feat("State Highway 9")])).toBe("S9");
    expect(at("A3", feat("State Highway 17 (Alt)"))).toBe("S17ALT");
    // netRoadNaming shows the best route (I > US > S), and so does the identity.
    expect(at("A2", feat("Main", "St"), [feat("State Hwy 9"), feat("US Hwy 1")])).toBe("US1");
    expect(at("A4", feat("Main", "St"))).toBe("N:MAIN ST");
    expect(at("A4", null)).toBeUndefined();
    expect(roadIdentity(null, [])).toBeUndefined();
  });
  test("a ferry filed under a route keeps the route's identity", () => {
    // The Chester–Hadlyme ferry is CT 148: driving CT 148 onto it is no change.
    expect(at("ferry", feat("State Hwy 148"))).toBe("S148");
    expect(
      topoInput({ tlid: 1, cls: "ferry", primary: feat("State Hwy 148"), alts: [], pts: [] }).road
        .lvl,
    ).toBe("F");
    expect(at("ferry", feat("Chester-Hadlyme", "Ferry"))).toBe("N:CHESTER-HADLYME FY");
  });
});

describe("a loop chain", () => {
  // A named freeway loop alone at its node, and a cul-de-sac circle off a street.
  test("a lone A1 loop does not end at its own node", () => {
    expect(isLimitedAccessEnd([ep("A1", "I95"), ep("A1", "I95"), ep("A4", "N:X")])).toBe(false);
  });
  test("routes onto and around it", () => {
    const chains = layerChains([
      chain(
        1,
        "A4",
        ["N:X"],
        [
          [0, 0],
          [0, 10000],
        ],
        "X",
      ),
      chain(
        2,
        "A4",
        ["N:CIRCLE"],
        [
          [0, 10000],
          [5000, 15000],
          [-5000, 15000],
          [0, 10000],
        ],
        "Circle",
      ),
    ]);
    expect(requiredFixtureValue(chains[1], "expected chains[1]").ends).toEqual([0, 0]);
    const { net } = buildTigerNetwork(chains);
    const loop = net.edges.filter((e) => e.road === 1);
    expect(loop.length).toBe(2);
    for (const e of loop) expect(e.from).toBe(e.to);
    const o = { objective: "quickest", avoidTolls: false, avoidFerries: false } as const;
    const a = requiredFixtureValue(snap(net, 0, 0.005), "expected snap(net, 0, 0.005)");
    const b = requiredFixtureValue(snap(net, 0, 0.015), "expected snap(net, 0, 0.015)");
    expect(requiredFixtureValue(net.edges[b.edge], "expected net.edges[b.edge]").road).toBe(1);
    const r = requiredFixtureValue(route(net, a, b, o), "expected route(net, a, b, o)");
    expect(r).not.toBeNull();
    // Up the street (~556 m), then round the circle to its top (~1.3 km).
    expect(r.meters).toBeGreaterThan(1500);
  });
});
