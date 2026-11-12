// scripts/atlas/tiger/graph-build.ts
// The long-distance graph from layered chains: membership (`inGraph`) and
// contraction → graph.bin's `TigerGraph` + graph-geom.bin.
//
// `chains` must already be layered over EVERY routable chain
// (`layerChains`): layering only the graph classes would make a freeway look
// like it ends where a street leaves it.
//
// A node is the exact (lon, lat, layer) of a graph chain's end. Contraction
// merges the two graph chains at a node when the node has exactly two graph
// chain ends, from two different chains, whose roads are the same: equal
// class and identity, and also equal name, alt, route kind and state, so the
// merged edge's road is truly the shared road (the itinerary reads its name
// and state). Only graph chains count: a street meeting an A2 at grade does
// not keep the node (the local tiles carry that junction). A merged edge's
// line is the concatenation (the junction point once) and its metres the
// sum. A ring of contractible nodes keeps one node. Deterministic: the same
// chains give the same bytes.

import { inGraph } from "../../../apps/atlas/tiger/classes.ts";
import {
  encodeLine,
  geomHeader,
  NO_IDENTITY,
  type GraphRoad,
  type TigerGraph,
} from "../../../apps/atlas/tiger/format.ts";
import type { TopoChain } from "../../../apps/atlas/tiger/topology.ts";
import { haversineMeters } from "../../../apps/atlas/network.ts";

export interface GraphBuildStats {
  /** Graph chains in. */
  chains: number;
  nodes: number;
  edges: number;
  /** Nodes removed by contraction. */
  contracted: number;
}

function chainMeters(pts: [number, number][]): number {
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

function graphRoad(c: TopoChain): GraphRoad {
  return {
    cls: c.cls,
    identity: c.road.identity ?? NO_IDENTITY,
    name: c.road.name,
    ...(c.road.alt !== undefined ? { alt: c.road.alt } : {}),
    lvl: c.road.lvl,
    ...(c.road.state !== undefined ? { state: c.road.state } : {}),
  };
}

export function buildGraph(chains: TopoChain[]): {
  graph: TigerGraph;
  geom: Uint8Array;
  stats: GraphBuildStats;
} {
  const gc = chains.filter((c) => inGraph(c.cls));
  const roadKeys = gc.map((c) => JSON.stringify(graphRoad(c)));

  // Nodes: (lon, lat, layer) of every chain end; end id = 2 * chain + end.
  const nodeIndex = new Map<string, number>();
  const nLon: number[] = [];
  const nLat: number[] = [];
  const nLayer: number[] = [];
  const nodeOfEnd = new Int32Array(2 * gc.length);
  const endsAt: number[][] = [];
  gc.forEach((c, i) => {
    for (const e of [0, 1] as const) {
      const p = e === 0 ? c.pts[0]! : c.pts[c.pts.length - 1]!;
      const k = `${p[0]},${p[1]},${c.ends[e]}`;
      let v = nodeIndex.get(k);
      if (v === undefined) {
        v = nLon.length;
        nodeIndex.set(k, v);
        nLon.push(p[0]);
        nLat.push(p[1]);
        nLayer.push(c.ends[e]);
        endsAt.push([]);
      }
      nodeOfEnd[2 * i + e] = v;
      endsAt[v]!.push(2 * i + e);
    }
  });
  const total = nLon.length;
  const order = Array.from({ length: total }, (_, v) => v).sort(
    (a, b) => nLon[a]! - nLon[b]! || nLat[a]! - nLat[b]! || nLayer[a]! - nLayer[b]!,
  );

  const keep = new Uint8Array(total);
  for (let v = 0; v < total; v++) {
    const e = endsAt[v]!;
    const contractible =
      e.length === 2 && e[0]! >> 1 !== e[1]! >> 1 && roadKeys[e[0]! >> 1] === roadKeys[e[1]! >> 1];
    keep[v] = contractible ? 0 : 1;
  }

  interface Walk {
    a: number;
    b: number;
    members: number[]; // chain indices, in line order
    line: [number, number][];
    meters: number;
    road: string;
  }
  const walks: Walk[] = [];
  const used = new Uint8Array(gc.length);

  // Walk from a kept node out through end `start` until a kept node.
  const walk = (from: number, start: number): void => {
    let end = start;
    const members: number[] = [];
    const line: [number, number][] = [];
    let meters = 0;
    for (;;) {
      const c = end >> 1;
      used[c] = 1;
      members.push(c);
      const pts = gc[c]!.pts;
      const seq = (end & 1) === 0 ? pts : pts.slice().reverse();
      for (let k = line.length === 0 ? 0 : 1; k < seq.length; k++) line.push(seq[k]!);
      meters += chainMeters(pts);
      const out = end ^ 1;
      const w = nodeOfEnd[out]!;
      if (keep[w]) {
        walks.push({ a: from, b: w, members, line, meters, road: roadKeys[c]! });
        return;
      }
      const at = endsAt[w]!;
      end = at[0] === out ? at[1]! : at[0]!;
    }
  };
  for (const v of order) {
    if (!keep[v]) continue;
    for (const e of endsAt[v]!) if (!used[e >> 1]) walk(v, e);
  }
  // Rings of contractible nodes: keep the first node met, in node order.
  for (const v of order) {
    if (keep[v]) continue;
    const e = endsAt[v]![0]!;
    if (used[e >> 1]) continue;
    keep[v] = 1;
    walk(v, e);
  }

  // Kept nodes, renumbered in (lon, lat, layer) order.
  const newId = new Int32Array(total).fill(-1);
  const kept: number[] = [];
  for (const v of order)
    if (keep[v]) {
      newId[v] = kept.length;
      kept.push(v);
    }
  const n = kept.length;
  const m = walks.length;

  const roads: GraphRoad[] = [];
  const roadIndex = new Map<string, number>();
  const edgeA = new Uint32Array(m);
  const edgeB = new Uint32Array(m);
  const edgeMeters = new Float32Array(m);
  const edgeRoad = new Uint32Array(m);
  const geomOffset = new Float64Array(m + 1);
  const tlidFirst = new Uint32Array(m + 1);
  const tlidList: number[] = [];
  const lines: Uint8Array[] = [geomHeader()];
  let off = lines[0]!.length;
  walks.forEach((w, i) => {
    edgeA[i] = newId[w.a]!;
    edgeB[i] = newId[w.b]!;
    edgeMeters[i] = w.meters;
    let r = roadIndex.get(w.road);
    if (r === undefined) {
      r = roads.length;
      roadIndex.set(w.road, r);
      roads.push(JSON.parse(w.road) as GraphRoad);
    }
    edgeRoad[i] = r;
    tlidFirst[i] = tlidList.length;
    for (const c of w.members) tlidList.push(gc[c]!.tlid);
    geomOffset[i] = off;
    const bytes = encodeLine(w.line);
    lines.push(bytes);
    off += bytes.length;
  });
  geomOffset[m] = off;
  tlidFirst[m] = tlidList.length;

  // CSR: each edge at both its nodes (a loop twice at its one), in edge order.
  const first = new Uint32Array(n + 1);
  for (let e = 0; e < m; e++) {
    first[edgeA[e]! + 1]!++;
    first[edgeB[e]! + 1]!++;
  }
  for (let v = 0; v < n; v++) first[v + 1]! += first[v]!;
  const adjEdge = new Uint32Array(2 * m);
  const fill = first.slice(0, n);
  for (let e = 0; e < m; e++) {
    adjEdge[fill[edgeA[e]!]!++] = e;
    adjEdge[fill[edgeB[e]!]!++] = e;
  }

  const geom = new Uint8Array(off);
  let p = 0;
  for (const l of lines) {
    geom.set(l, p);
    p += l.length;
  }

  return {
    graph: {
      nodeLon: Int32Array.from(kept, (v) => nLon[v]!),
      nodeLat: Int32Array.from(kept, (v) => nLat[v]!),
      nodeLayer: Uint8Array.from(kept, (v) => nLayer[v]!),
      first,
      adjEdge,
      edgeA,
      edgeB,
      edgeMeters,
      edgeRoad,
      geomOffset,
      tlidFirst,
      tlids: Float64Array.from(tlidList),
      roads,
    },
    geom,
    stats: { chains: gc.length, nodes: n, edges: m, contracted: total - n },
  };
}
