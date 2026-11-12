import { describe, expect, test } from "bun:test";
import { route, snap } from "../router.ts";
import type { TigerClass } from "./classes.ts";
import {
  buildTigerNetwork,
  isLimitedAccessEnd,
  layerChains,
  nodeLayers,
  roadIdentity,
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
  return { tlid, cls, identities, pts, road: { name, lvl: "O" } };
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

  test("two nodes at the overpass coordinate, one per layer", () => {
    const at = [...keys.lon.keys()].filter((v) => keys.lon[v] === 0 && keys.lat[v] === 0);
    expect(at.map((v) => keys.layer[v]).sort()).toEqual([0, 1]);
    expect(net.nodes.length).toBe(2 * keys.lon.length);
    expect(Array.from(chainOfRoad)).toEqual([0, 1, 2, 3]);
  });
  test("one edge each way per chain, CSR by from-node, metres along the line", () => {
    expect(net.edges.length).toBe(8);
    for (let v = 0; v < keys.lon.length; v++)
      for (let i = net.out[v]!; i < net.out[v + 1]!; i++) expect(net.edges[i]!.from).toBe(v);
    expect(net.edges[0]!.meters).toBeCloseTo(1111.95, 1);
  });
  test("the street cannot reach the freeway", () => {
    const a = snap(net, 0, -0.005)!;
    const b = snap(net, 0.005, 0)!;
    expect(net.roads[net.edges[a.edge]!.road]!.tlid).toBe(3);
    expect(net.roads[net.edges[b.edge]!.road]!.tlid).toBe(2);
    const o = { objective: "quickest", avoidTolls: false, avoidFerries: false } as const;
    expect(route(net, a, b, o)).toBeNull();
  });
  test("roads carry the TIGER fields", () => {
    expect(net.roads[0]).toMatchObject({ cls: "A1", tlid: 1, identity: "I95" });
  });
});

describe("roadIdentity", () => {
  test("the route the road is shown as", () => {
    expect(roadIdentity({ identities: ["S9"], road: { name: "9", lvl: "S" } })).toBe("S9");
    expect(
      roadIdentity({
        identities: ["S9"],
        road: { name: "Chester Bowles Hwy", alt: "9", lvl: "S" },
      }),
    ).toBe("S9");
    expect(roadIdentity({ identities: ["S17ALT"], road: { name: "17 Alt", lvl: "S" } })).toBe(
      "S17ALT",
    );
    expect(roadIdentity({ identities: ["N:MAIN ST"], road: { name: "Main St", lvl: "O" } })).toBe(
      "N:MAIN ST",
    );
    expect(roadIdentity({ identities: [], road: { name: "", lvl: "O" } })).toBeUndefined();
  });
});
