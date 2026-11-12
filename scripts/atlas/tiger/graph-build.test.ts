// Graph membership and contraction on the committed Middlesex County, CT
// records (scripts/atlas/tiger/graph-build.ts).

import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { inGraphChain } from "../../../apps/atlas/tiger/classes.ts";
import {
  chainCm,
  decodeGraph,
  decodeLine,
  encodeGraph,
  encodeTiles,
  findNode,
  NO_IDENTITY,
  tileChains,
  tileReader,
  type TileChain,
} from "../../../apps/atlas/tiger/format.ts";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import {
  isLimitedAccessEnd,
  layerChains,
  topoInput,
  type TopoChain,
} from "../../../apps/atlas/tiger/topology.ts";
import { buildGraph } from "./graph-build.ts";
import { assembleCounty } from "./county.ts";
import { ctFiles } from "./fixture.ts";

// Layered over EVERY routable chain, then filtered by buildGraph: layering
// only the graph classes would make freeways look like they end.
const chains: TopoChain[] = layerChains(
  assembleCounty(ctFiles(2006), 2006, "09", "007").chains.flatMap((x) =>
    x.cls === null ? [] : [topoInput({ ...x, cls: x.cls })],
  ),
);
const built = buildGraph(chains);
const g = built.graph;
const graphChains = chains.filter(inGraphChain);

function meters(pts: [number, number][]): number {
  let m = 0;
  for (let k = 1; k < pts.length; k++)
    m += haversineMeters(
      pts[k - 1]![0] / 1e6,
      pts[k - 1]![1] / 1e6,
      pts[k]![0] / 1e6,
      pts[k]![1] / 1e6,
    );
  return m;
}

const nodeKey = (p: [number, number], layer: number) => `${p[0]},${p[1]},${layer}`;

/** Graph-chain ends at each (lon, lat, layer) node, before contraction. */
const ends = new Map<string, TopoChain[]>();
for (const c of graphChains)
  for (const e of [0, 1] as const) {
    const k = nodeKey(e === 0 ? c.pts[0]! : c.pts[c.pts.length - 1]!, c.ends[e]);
    const list = ends.get(k);
    if (list) list.push(c);
    else ends.set(k, [c]);
  }

/** All routable chain ends at each coordinate (both layers). */
const atCoord = new Map<string, TopoChain[]>();
for (const c of chains)
  for (const p of [c.pts[0]!, c.pts[c.pts.length - 1]!]) {
    const k = `${p[0]},${p[1]}`;
    const list = atCoord.get(k);
    if (list) list.push(c);
    else atCoord.set(k, [c]);
  }

function survives(k: string): boolean {
  const [lon, lat, layer] = k.split(",").map(Number) as [number, number, number];
  return findNode(g, lon, lat, layer as 0 | 1) >= 0;
}

describe("graph build, 2006 Middlesex", () => {
  test("contraction keeps junctions", () => {
    expect(built.stats.chains).toBe(graphChains.length);
    expect(built.stats.contracted).toBeGreaterThan(0);
    expect(built.stats.nodes).toBe(g.nodeLon.length);
    expect(built.stats.edges).toBe(g.edgeA.length);
    expect(built.stats.nodes + built.stats.contracted).toBe(ends.size);

    let degree = 0;
    let identityChange = 0;
    let laEnd = 0;
    let contractedOverpass = 0;
    for (const [k, list] of ends) {
      const [lon, lat] = k.split(",").map(Number) as [number, number];
      // A limited-access end: the freeway (layer 1) meets the surface (0).
      // Counted at every degree: since numbered A4 chains joined the graph
      // (Task 8), no Middlesex end has exactly two graph chain ends.
      if (isLimitedAccessEnd(atCoord.get(`${lon},${lat}`)!)) {
        laEnd++;
        expect(survives(k)).toBe(true);
      }
      // Degree ≠ 2 on the graph.
      if (list.length !== 2) {
        degree++;
        expect(survives(k)).toBe(true);
        continue;
      }
      const [a, b] = list as [TopoChain, TopoChain];
      // The road (identity, class) changes here.
      if (a.road.identity !== b.road.identity || a.cls !== b.cls) {
        identityChange++;
        expect(survives(k)).toBe(true);
      }
      if (
        a !== b &&
        a.cls === "A1" &&
        b.cls === "A1" &&
        a.road.identity === b.road.identity &&
        JSON.stringify(a.road) === JSON.stringify(b.road) &&
        k.endsWith(",1") &&
        (atCoord.get(`${lon},${lat}`) ?? []).some((c) => c.cls === "A4")
      ) {
        // An exit-less overpass: the freeway node is contracted (it is not a
        // boundary — the street below is on layer 0, not in the graph).
        contractedOverpass++;
        expect(survives(k)).toBe(false);
      }
    }
    // Each protected kind actually occurs.
    expect(degree).toBeGreaterThan(0);
    expect(identityChange).toBeGreaterThan(0);
    expect(laEnd).toBeGreaterThan(0);
    expect(contractedOverpass).toBeGreaterThan(0);

    // Springbrook Rd passes under I-95 here with no exit (Task 5).
    expect(survives("-72366828,41310598,1")).toBe(false);

    // Every surviving node is an original chain end.
    for (let v = 0; v < g.nodeLon.length; v++)
      expect(ends.has(`${g.nodeLon[v]},${g.nodeLat[v]},${g.nodeLayer[v]}`)).toBe(true);
  });

  test("metres and members are conserved", () => {
    let members = 0;
    for (const c of graphChains) members += meters(c.pts);
    let total = 0;
    for (let e = 0; e < g.edgeCm.length; e++) total += g.edgeCm[e]!;
    // Integer centimetres: exactly the members' chainCm, and within rounding of their metres.
    let memberCm = 0;
    for (const c of graphChains) memberCm += chainCm(c.pts);
    expect(total).toBe(memberCm);
    expect(Math.abs(total / 100 - members) / members).toBeLessThan(1e-6);

    // Every graph chain's TLID is in exactly one edge.
    const seen = new Map<number, number>();
    for (let i = 0; i < g.tlids.length; i++)
      seen.set(g.tlids[i]!, (seen.get(g.tlids[i]!) ?? 0) + 1);
    expect(seen.size).toBe(graphChains.length);
    for (const c of graphChains) expect(seen.get(c.tlid)).toBe(1);
    expect(g.tlidFirst[g.tlidFirst.length - 1]).toBe(g.tlids.length);
  });

  test("edges run A → B along their lines and carry the shared road", () => {
    const byTlid = new Map(graphChains.map((c) => [c.tlid, c]));
    expect(g.geomOffset.length).toBe(g.edgeA.length + 1);
    expect(g.geomOffset[g.edgeA.length]).toBe(built.geom.length);
    for (let e = 0; e < g.edgeA.length; e++) {
      const line = decodeLine(built.geom.subarray(g.geomOffset[e]!, g.geomOffset[e + 1]!));
      const a = g.edgeA[e]!;
      const b = g.edgeB[e]!;
      expect(line[0]).toEqual([g.nodeLon[a]!, g.nodeLat[a]!]);
      expect(line[line.length - 1]).toEqual([g.nodeLon[b]!, g.nodeLat[b]!]);
      const k = g.tlidFirst[e + 1]! - g.tlidFirst[e]!;
      expect(Math.abs(g.edgeCm[e]! - meters(line) * 100)).toBeLessThanOrEqual(k * 0.5 + 1e-6);
      const road = g.roads[g.edgeRoad[e]!]!;
      for (let i = g.tlidFirst[e]!; i < g.tlidFirst[e + 1]!; i++) {
        const c = byTlid.get(g.tlids[i]!)!;
        expect(c.cls).toBe(road.cls);
        expect(c.road.identity ?? NO_IDENTITY).toBe(road.identity);
        expect(c.road.name).toBe(road.name);
      }
    }
    // CSR: every edge is listed at both of its nodes.
    for (let e = 0; e < g.edgeA.length; e++)
      for (const v of [g.edgeA[e]!, g.edgeB[e]!]) {
        const adj = g.adjEdge.subarray(g.first[v]!, g.first[v + 1]!);
        expect(adj.includes(e)).toBe(true);
      }
    expect(g.first[g.nodeLon.length]).toBe(2 * g.edgeA.length);
  });

  test("a graph edge and its local copies carry one identity and cost", async () => {
    const dg = decodeGraph(encodeGraph(g).slice().buffer);
    const tiles = tileChains(graphChains);
    const reader = await tileReader(new Blob([encodeTiles(tiles, (b) => gzipSync(b))]));
    const local = new Map<number, TileChain>();
    for (const k of tiles.keys()) {
      const [tx, ty] = k.split(",").map(Number) as [number, number];
      for (const c of await reader.tile(tx, ty)) local.set(c.tlid, c);
    }
    let unnamed = 0;
    for (let e = 0; e < dg.edgeA.length; e++) {
      const road = dg.roads[dg.edgeRoad[e]!]!;
      let cm = 0;
      for (let i = dg.tlidFirst[e]!; i < dg.tlidFirst[e + 1]!; i++) {
        const c = local.get(dg.tlids[i]!)!;
        expect(c.road.identity).toBe(road.identity);
        if (c.road.identity === NO_IDENTITY) unnamed++;
        cm += c.cm;
      }
      expect(dg.edgeCm[e]).toBe(cm);
    }
    expect(unnamed).toBeGreaterThan(0);
  });

  test("deterministic and round-trips", () => {
    const again = buildGraph(chains);
    expect(again.geom).toEqual(built.geom);
    const bytes = encodeGraph(g);
    expect(encodeGraph(again.graph)).toEqual(bytes);
    expect(decodeGraph(bytes.slice().buffer)).toEqual(g);
    expect(new TextDecoder().decode(built.geom.subarray(0, 4))).toBe("ATGG");
  });
});
