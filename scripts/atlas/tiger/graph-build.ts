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

/** A growing typed column (the graph's per-edge and per-member rows). */
class Grow<T extends Float64Array | Uint32Array | Uint8Array> {
  a: T;
  length = 0;
  constructor(private readonly make: (n: number) => T) {
    this.a = make(1024);
  }
  push(v: number): void {
    if (this.length === this.a.length) {
      const b = this.make(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.length++] = v;
  }
  /** The rows, exactly (a copy; the column may be dropped). */
  done(): T {
    return this.a.slice(0, this.length) as T;
  }
}

/** Bytes appended in 16 MB blocks, joined once at the end. */
class ByteSpool {
  #blocks: Uint8Array[] = [];
  #cur = new Uint8Array(16 * 1048576);
  #at = 0;
  length = 0;
  put(b: Uint8Array): void {
    let from = 0;
    while (from < b.length) {
      if (this.#at === this.#cur.length) {
        this.#blocks.push(this.#cur);
        this.#cur = new Uint8Array(this.#cur.length);
        this.#at = 0;
      }
      const n = Math.min(b.length - from, this.#cur.length - this.#at);
      this.#cur.set(b.subarray(from, from + n), this.#at);
      this.#at += n;
      from += n;
    }
    this.length += b.length;
  }
  join(): Uint8Array {
    const out = new Uint8Array(this.length);
    let p = 0;
    for (const b of this.#blocks) {
      out.set(b, p);
      p += b.length;
    }
    out.set(this.#cur.subarray(0, this.#at), p);
    this.#blocks = [];
    return out;
  }
}

/**
 * `memberReversed` is beside the graph, not in it (graph.bin v2 has no room
 * for it): per member, 1 when the walk took the chain from its end to its
 * start. Graph.bin v3 stores it (`TigerGraph.memberReversed`), so a loop
 * chain stitches in the walk's direction.
 *
 * Built in typed arrays only (a national 1992 build has 8.7M graph chains):
 * the nodes are the chain ends sorted by (lon, lat, layer), so a node's
 * number is already its place in that order, and each walk's rows go
 * straight into the edge columns as it ends. An earlier form kept a string
 * key per node, an array per node and an object per walk: 9.2 GB at its
 * peak, against the 4,500 MiB CI container (`ATLAS_MEM_DEBUG`).
 */
export function buildGraphFrom(src: GraphSource): {
  graph: TigerGraph;
  geom: Uint8Array;
  memberReversed: Uint8Array;
  stats: GraphBuildStats;
} {
  const count = src.count;

  // Nodes: (lon, lat, layer) of every chain end; end id = 2 * chain + end.
  // The ends sorted by (lon, lat, layer, end id) list each node's ends
  // together, in end-id order: node v's are byNode[nodeFirst[v] ..
  // nodeFirst[v + 1]), and nodes are numbered in (lon, lat, layer) order.
  const ends = 2 * count;
  const eLon = new Int32Array(ends);
  const eLat = new Int32Array(ends);
  const eLayer = new Uint8Array(ends);
  for (let i = 0; i < count; i++) {
    for (const e of [0, 1] as const) {
      const p = src.end(i, e);
      eLon[2 * i + e] = p[0];
      eLat[2 * i + e] = p[1];
      eLayer[2 * i + e] = src.layer(i, e);
    }
  }
  const byNode = new Uint32Array(ends);
  for (let k = 0; k < ends; k++) byNode[k] = k;
  byNode.sort(
    (a, b) =>
      atIndex(eLon, a) - atIndex(eLon, b) ||
      atIndex(eLat, a) - atIndex(eLat, b) ||
      atIndex(eLayer, a) - atIndex(eLayer, b) ||
      a - b,
  );
  const nodeOfEnd = new Int32Array(ends);
  const firstGrow = new Grow((n) => new Uint32Array(n));
  for (let k = 0; k < ends; k++) {
    const x = atIndex(byNode, k);
    if (k === 0) firstGrow.push(0);
    else {
      const y = atIndex(byNode, k - 1);
      if (
        atIndex(eLon, x) !== atIndex(eLon, y) ||
        atIndex(eLat, x) !== atIndex(eLat, y) ||
        atIndex(eLayer, x) !== atIndex(eLayer, y)
      )
        firstGrow.push(k);
    }
    nodeOfEnd[x] = firstGrow.length - 1;
  }
  const total = firstGrow.length;
  firstGrow.push(ends);
  const nodeFirst = firstGrow.done();
  const endCount = (v: number): number => atIndex(nodeFirst, v + 1) - atIndex(nodeFirst, v);
  const endAt = (v: number, j: number): number => atIndex(byNode, atIndex(nodeFirst, v) + j);
  memProbe(`graph build: ${String(total)} nodes indexed`);

  const keep = new Uint8Array(total);
  for (let v = 0; v < total; v++) {
    const contractible =
      endCount(v) === 2 &&
      endAt(v, 0) >> 1 !== endAt(v, 1) >> 1 &&
      src.roadKey(endAt(v, 0) >> 1) === src.roadKey(endAt(v, 1) >> 1);
    keep[v] = contractible ? 0 : 1;
  }

  // Edge i is walk i: its rows are filed as the walk ends.
  const roads: GraphRoad[] = [];
  const roadIndex = new Map<string, number>();
  const wA = new Grow((n) => new Uint32Array(n));
  const wB = new Grow((n) => new Uint32Array(n));
  const wCm = new Grow((n) => new Uint32Array(n));
  const wRoad = new Grow((n) => new Uint32Array(n));
  const wGeom = new Grow((n) => new Float64Array(n));
  const wTlidFirst = new Grow((n) => new Uint32Array(n));
  const tlidList = new Grow((n) => new Float64Array(n));
  const revList = new Grow((n) => new Uint8Array(n));
  const used = new Uint8Array(count);
  const geomBytes = new ByteSpool();
  geomBytes.put(geomHeader());

  // Walk from a kept node out through end `start` until a kept node.
  const walk = (from: number, start: number): void => {
    let end = start;
    const line: [number, number][] = [];
    let cm = 0;
    wTlidFirst.push(tlidList.length);
    for (;;) {
      const c = end >> 1;
      used[c] = 1;
      tlidList.push(src.tlid(c));
      revList.push(end & 1);
      const pts = src.pts(c);
      const seq = (end & 1) === 0 ? pts : pts.slice().reverse();
      for (let k = line.length === 0 ? 0 : 1; k < seq.length; k++) line.push(atIndex(seq, k));
      cm += src.cm(c);
      const out = end ^ 1;
      const w = atIndex(nodeOfEnd, out);
      if (keep[w]) {
        const i = wA.length;
        if (cm > 0xffffffff)
          throw new Error(`graph edge ${String(i)}: ${String(cm)} cm overflows u32`);
        wA.push(from);
        wB.push(w);
        wCm.push(cm);
        const road = src.roadKey(c);
        let r = roadIndex.get(road);
        if (r === undefined) {
          r = roads.length;
          roadIndex.set(road, r);
          roads.push(JSON.parse(road) as GraphRoad);
        }
        wRoad.push(r);
        wGeom.push(geomBytes.length);
        geomBytes.put(encodeLine(line));
        return;
      }
      end = endAt(w, 0) === out ? endAt(w, 1) : endAt(w, 0);
    }
  };
  for (let v = 0; v < total; v++) {
    if (!keep[v]) continue;
    for (let j = 0; j < endCount(v); j++) {
      const e = endAt(v, j);
      if (!used[e >> 1]) walk(v, e);
    }
  }
  // Rings of contractible nodes: keep the first node met, in node order.
  for (let v = 0; v < total; v++) {
    if (keep[v]) continue;
    const e = endAt(v, 0);
    if (used[e >> 1]) continue;
    keep[v] = 1;
    walk(v, e);
  }
  memProbe(`graph build: ${String(wA.length)} walks`);

  // Kept nodes, renumbered in (lon, lat, layer) order.
  const newId = new Int32Array(total).fill(-1);
  let n = 0;
  for (let v = 0; v < total; v++) if (keep[v]) newId[v] = n++;
  const nodeLon = new Int32Array(n);
  const nodeLat = new Int32Array(n);
  const nodeLayer = new Uint8Array(n);
  for (let v = 0; v < total; v++) {
    const id = atIndex(newId, v);
    if (id < 0) continue;
    const x = endAt(v, 0);
    nodeLon[id] = atIndex(eLon, x);
    nodeLat[id] = atIndex(eLat, x);
    nodeLayer[id] = atIndex(eLayer, x);
  }
  const m = wA.length;

  const edgeA = wA.done();
  const edgeB = wB.done();
  for (let e = 0; e < m; e++) {
    edgeA[e] = atIndex(newId, atIndex(edgeA, e));
    edgeB[e] = atIndex(newId, atIndex(edgeB, e));
  }
  const edgeCm = wCm.done();
  const edgeRoad = wRoad.done();
  wGeom.push(geomBytes.length);
  const geomOffset = wGeom.done();
  wTlidFirst.push(tlidList.length);
  const tlidFirst = wTlidFirst.done();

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

  return {
    graph: {
      nodeLon,
      nodeLat,
      nodeLayer,
      first,
      adjEdge,
      edgeA,
      edgeB,
      edgeCm,
      edgeRoad,
      geomOffset,
      tlidFirst,
      tlids: tlidList.done(),
      roads,
    },
    geom: geomBytes.join(),
    memberReversed: revList.done(),
    stats: { chains: count, nodes: n, edges: m, contracted: total - n },
  };
}
