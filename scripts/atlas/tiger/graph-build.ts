// scripts/atlas/tiger/graph-build.ts
// The long-distance graph from layered chains: membership (`inGraphChain`) and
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
// sum (integer centimetres, `chainCm` per member, so a contracted edge costs
// exactly what its local copies do). A ring of contractible nodes keeps one node. Deterministic: the same
// chains give the same bytes.

import { atIndex } from "../../../apps/atlas/must.ts";
import { inGraphChain } from "../../../apps/atlas/tiger/classes.ts";
import {
  chainCm,
  encodeLine,
  geomHeader,
  NO_IDENTITY,
  type GraphRoad,
  type TigerGraph,
} from "../../../apps/atlas/tiger/format.ts";
import type { TopoChain } from "../../../apps/atlas/tiger/topology.ts";
import { memProbe } from "./mem-debug.ts";

export interface GraphBuildStats {
  /** Graph chains in. */
  chains: number;
  nodes: number;
  edges: number;
  /** Nodes removed by contraction. */
  contracted: number;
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

/** A graph chain's road as one comparable string (contraction compares them; the graph stores the parsed road). */
export function graphRoadKey(c: TopoChain): string {
  return JSON.stringify(graphRoad(c));
}

/**
 * The graph chains (`inGraphChain`), in the order the graph is built from
 * them, as `buildGraphFrom` reads them. The disc build keeps only the
 * topology in memory and reads each line from disk once (`pts`).
 */
export interface GraphSource {
  count: number;
  tlid(i: number): number;
  /** A chain's start (e = 0) or end (e = 1) point, µdeg. */
  end(i: number, e: 0 | 1): [number, number];
  layer(i: number, e: 0 | 1): 0 | 1;
  /** `graphRoadKey` of the chain. */
  roadKey(i: number): string;
  /** `chainCm` of the chain. */
  cm(i: number): number;
  pts(i: number): [number, number][];
}

export function buildGraph(chains: TopoChain[]): {
  graph: TigerGraph;
  geom: Uint8Array;
  memberReversed: Uint8Array;
  stats: GraphBuildStats;
} {
  const gc = chains.filter(inGraphChain);
  return buildGraphFrom({
    count: gc.length,
    tlid: (i) => atIndex(gc, i).tlid,
    end: (i, e) => {
      const p = atIndex(gc, i).pts;
      return e === 0 ? atIndex(p, 0) : atIndex(p, p.length - 1);
    },
    layer: (i, e) => atIndex(gc, i).ends[e],
    roadKey: (i) => graphRoadKey(atIndex(gc, i)),
    cm: (i) => chainCm(atIndex(gc, i).pts),
    pts: (i) => atIndex(gc, i).pts,
  });
}

/**
 * `memberReversed` is beside the graph, not in it (graph.bin v2 has no room
 * for it): per member, 1 when the walk took the chain from its end to its
 * start. Graph.bin v3 stores it (`TigerGraph.memberReversed`), so a loop
 * chain stitches in the walk's direction.
 */
export function buildGraphFrom(src: GraphSource): {
  graph: TigerGraph;
  geom: Uint8Array;
  memberReversed: Uint8Array;
  stats: GraphBuildStats;
} {
  const count = src.count;
  const roadKeys = Array.from({ length: count }, (_, i) => src.roadKey(i));

  // Nodes: (lon, lat, layer) of every chain end; end id = 2 * chain + end.
  const nodeIndex = new Map<string, number>();
  const nLon: number[] = [];
  const nLat: number[] = [];
  const nLayer: number[] = [];
  const nodeOfEnd = new Int32Array(2 * count);
  const endsAt: number[][] = [];
  for (let i = 0; i < count; i++) {
    for (const e of [0, 1] as const) {
      const p = src.end(i, e);
      const layer = src.layer(i, e);
      const k = `${String(p[0])},${String(p[1])},${String(layer)}`;
      let v = nodeIndex.get(k);
      if (v === undefined) {
        v = nLon.length;
        nodeIndex.set(k, v);
        nLon.push(p[0]);
        nLat.push(p[1]);
        nLayer.push(layer);
        endsAt.push([]);
      }
      nodeOfEnd[2 * i + e] = v;
      atIndex(endsAt, v).push(2 * i + e);
    }
  }
  const total = nLon.length;
  memProbe(`graph build: ${String(total)} nodes indexed`);
  const order = Array.from({ length: total }, (_, v) => v).sort(
    (a, b) =>
      atIndex(nLon, a) - atIndex(nLon, b) ||
      atIndex(nLat, a) - atIndex(nLat, b) ||
      atIndex(nLayer, a) - atIndex(nLayer, b),
  );

  const keep = new Uint8Array(total);
  for (let v = 0; v < total; v++) {
    const e = atIndex(endsAt, v);
    const contractible =
      e.length === 2 &&
      atIndex(e, 0) >> 1 !== atIndex(e, 1) >> 1 &&
      roadKeys[atIndex(e, 0) >> 1] === roadKeys[atIndex(e, 1) >> 1];
    keep[v] = contractible ? 0 : 1;
  }

  interface Walk {
    a: number;
    b: number;
    members: number[]; // chain indices, in line order
    reversed: number[]; // per member, 1 when walked end → start
    cm: number;
    road: string;
  }
  const walks: Walk[] = [];
  const used = new Uint8Array(count);
  // Each walk's line is encoded as the walk ends (edge i is walk i), so only
  // the encoded geometry is held, never every walk's points.
  const lines: Uint8Array[] = [geomHeader()];

  // Walk from a kept node out through end `start` until a kept node.
  const walk = (from: number, start: number): void => {
    let end = start;
    const members: number[] = [];
    const reversed: number[] = [];
    const line: [number, number][] = [];
    let cm = 0;
    for (;;) {
      const c = end >> 1;
      used[c] = 1;
      members.push(c);
      reversed.push(end & 1);
      const pts = src.pts(c);
      const seq = (end & 1) === 0 ? pts : pts.slice().reverse();
      for (let k = line.length === 0 ? 0 : 1; k < seq.length; k++) line.push(atIndex(seq, k));
      cm += src.cm(c);
      const out = end ^ 1;
      const w = atIndex(nodeOfEnd, out);
      if (keep[w]) {
        walks.push({ a: from, b: w, members, reversed, cm, road: atIndex(roadKeys, c) });
        lines.push(encodeLine(line));
        return;
      }
      const at = atIndex(endsAt, w);
      end = at[0] === out ? atIndex(at, 1) : atIndex(at, 0);
    }
  };
  for (const v of order) {
    if (!keep[v]) continue;
    for (const e of atIndex(endsAt, v)) if (!used[e >> 1]) walk(v, e);
  }
  // Rings of contractible nodes: keep the first node met, in node order.
  for (const v of order) {
    if (keep[v]) continue;
    const e = atIndex(atIndex(endsAt, v), 0);
    if (used[e >> 1]) continue;
    keep[v] = 1;
    walk(v, e);
  }

  memProbe(`graph build: ${String(walks.length)} walks`);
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
  const edgeCm = new Uint32Array(m);
  const edgeRoad = new Uint32Array(m);
  const geomOffset = new Float64Array(m + 1);
  const tlidFirst = new Uint32Array(m + 1);
  const tlidList: number[] = [];
  const revList: number[] = [];
  let off = atIndex(lines, 0).length;
  walks.forEach((w, i) => {
    edgeA[i] = atIndex(newId, w.a);
    edgeB[i] = atIndex(newId, w.b);
    if (w.cm > 0xffffffff)
      throw new Error(`graph edge ${String(i)}: ${String(w.cm)} cm overflows u32`);
    edgeCm[i] = w.cm;
    let r = roadIndex.get(w.road);
    if (r === undefined) {
      r = roads.length;
      roadIndex.set(w.road, r);
      roads.push(JSON.parse(w.road) as GraphRoad);
    }
    edgeRoad[i] = r;
    tlidFirst[i] = tlidList.length;
    for (const c of w.members) tlidList.push(src.tlid(c));
    revList.push(...w.reversed);
    geomOffset[i] = off;
    off += atIndex(lines, i + 1).length;
  });
  geomOffset[m] = off;
  tlidFirst[m] = tlidList.length;

  // CSR: each edge at both its nodes (a loop twice at its one), in edge order.
  const first = new Uint32Array(n + 1);
  for (let e = 0; e < m; e++) {
    first[atIndex(edgeA, e) + 1] = atIndex(first, atIndex(edgeA, e) + 1) + 1;
    first[atIndex(edgeB, e) + 1] = atIndex(first, atIndex(edgeB, e) + 1) + 1;
  }
  for (let v = 0; v < n; v++) first[v + 1] = atIndex(first, v + 1) + atIndex(first, v);
  const adjEdge = new Uint32Array(2 * m);
  const fill = first.slice(0, n);
  for (let e = 0; e < m; e++) {
    {
      const slot = atIndex(fill, atIndex(edgeA, e));
      fill[atIndex(edgeA, e)] = slot + 1;
      adjEdge[slot] = e;
    }
    {
      const slot = atIndex(fill, atIndex(edgeB, e));
      fill[atIndex(edgeB, e)] = slot + 1;
      adjEdge[slot] = e;
    }
  }

  const geom = new Uint8Array(off);
  let p = 0;
  for (const l of lines) {
    geom.set(l, p);
    p += l.length;
  }

  return {
    graph: {
      nodeLon: Int32Array.from(kept, (v) => atIndex(nLon, v)),
      nodeLat: Int32Array.from(kept, (v) => atIndex(nLat, v)),
      nodeLayer: Uint8Array.from(kept, (v) => atIndex(nLayer, v)),
      first,
      adjEdge,
      edgeA,
      edgeB,
      edgeCm,
      edgeRoad,
      geomOffset,
      tlidFirst,
      tlids: Float64Array.from(tlidList),
      roads,
    },
    geom,
    memberReversed: Uint8Array.from(revList),
    stats: { chains: count, nodes: n, edges: m, contracted: total - n },
  };
}
