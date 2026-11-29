// graph3.ts — routing/graph.bin v3 ("ATG3"): the long-distance graph,
// compact and deflated. Decodes into the same `TigerGraph` arrays as v2.
//
// Layout: the 12-byte v3 header (codec.ts), then ONE deflate-raw stream of
//   uvarint nodes, edges, members, roads JSON bytes
//   nodes, sorted (lon, lat, layer): svarint Δlon / 10, svarint Δlat / 10
//     (from the previous node, the first from 0), u8 layer
//   edges, in index order: uvarint a, svarint b − a, uvarint cm, uvarint road
//   members, per edge: uvarint count, then per member
//     uvarint zigzag(Δ chain id) × 2 + reversed (Δ from the previous member
//     in the file, the first from 0)
//   roads: UTF-8 JSON `GraphRoad[]` (`roadJson` key order)
// Node coordinates must be multiples of 10 µdeg (the street build's
// q = 20 cell centres are). `tlids` holds chain ids, not TLIDs, and
// `memberReversed` the walk's direction per member (plan ruling 8), so a
// loop chain stitches forward. `graph-geom.bin` is gone: `geomOffset` decodes
// empty. Headless: no DOM, no node: imports.

import { atIndex } from "../must.ts";
import {
  ByteReader,
  ByteWriter,
  inflateRaw,
  readStreetHeader,
  writeStreetHeader,
  type Deflate,
} from "./codec.ts";
import { NO_IDENTITY, roadJson, type GraphRoad, type TigerGraph } from "./format.ts";

export const GRAPH3_MAGIC = "ATG3";
export const GRAPH3_FILE = "graph.bin";
/** Node coordinates are stored in units of this many µdeg. */
export const GRAPH3_NODE_Q = 10;

const HEADER_BYTES = 12;
const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder("utf-8", { fatal: true });

/** The CSR over the edges, each listed at both its nodes (a loop twice), in edge order. */
function adjacency(n: number, edgeA: Uint32Array, edgeB: Uint32Array): [Uint32Array, Uint32Array] {
  const m = edgeA.length;
  const first = new Uint32Array(n + 1);
  for (let e = 0; e < m; e++) {
    const a = atIndex(edgeA, e);
    const b = atIndex(edgeB, e);
    first[a + 1] = atIndex(first, a + 1) + 1;
    first[b + 1] = atIndex(first, b + 1) + 1;
  }
  for (let v = 0; v < n; v++) first[v + 1] = atIndex(first, v + 1) + atIndex(first, v);
  const adjEdge = new Uint32Array(2 * m);
  const fill = first.slice(0, n);
  for (let e = 0; e < m; e++)
    for (const v of [atIndex(edgeA, e), atIndex(edgeB, e)]) {
      const slot = atIndex(fill, v);
      fill[v] = slot + 1;
      adjEdge[slot] = e;
    }
  return [first, adjEdge];
}

/**
 * The graph as v3 stores it: nodes sorted (lon, lat, layer), edges kept in
 * index order (A and B renumbered, never swapped: members run A → B),
 * adjacency rebuilt in edge order, `geomOffset` empty. Two nodes at one
 * (lon, lat, layer) throw.
 */
export function canonicalGraph(g: TigerGraph): TigerGraph {
  const n = g.nodeLon.length;
  const order = Array.from({ length: n }, (_, v) => v).sort(
    (a, b) =>
      atIndex(g.nodeLon, a) - atIndex(g.nodeLon, b) ||
      atIndex(g.nodeLat, a) - atIndex(g.nodeLat, b) ||
      atIndex(g.nodeLayer, a) - atIndex(g.nodeLayer, b),
  );
  const newId = new Uint32Array(n);
  order.forEach((v, i) => {
    newId[v] = i;
    if (i > 0) {
      const u = atIndex(order, i - 1);
      if (
        atIndex(g.nodeLon, u) === atIndex(g.nodeLon, v) &&
        atIndex(g.nodeLat, u) === atIndex(g.nodeLat, v) &&
        atIndex(g.nodeLayer, u) === atIndex(g.nodeLayer, v)
      )
        throw new Error(
          `${GRAPH3_FILE}: nodes ${String(u)} and ${String(v)} are both at ${String(g.nodeLon[v])},${String(g.nodeLat[v])} layer ${String(g.nodeLayer[v])}`,
        );
    }
  });
  const m = g.edgeA.length;
  if (g.edgeB.length !== m) throw new Error(`${GRAPH3_FILE}: edgeA and edgeB differ in length`);
  for (let e = 0; e < m; e++)
    for (const v of [atIndex(g.edgeA, e), atIndex(g.edgeB, e)])
      if (v >= n)
        throw new Error(
          `${GRAPH3_FILE}: edge ${String(e)} names node ${String(v)} of ${String(n)}`,
        );
  const edgeA = Uint32Array.from(g.edgeA, (v) => atIndex(newId, v));
  const edgeB = Uint32Array.from(g.edgeB, (v) => atIndex(newId, v));
  const [first, adjEdge] = adjacency(n, edgeA, edgeB);
  return {
    nodeLon: Int32Array.from(order, (v) => atIndex(g.nodeLon, v)),
    nodeLat: Int32Array.from(order, (v) => atIndex(g.nodeLat, v)),
    nodeLayer: Uint8Array.from(order, (v) => atIndex(g.nodeLayer, v)),
    first,
    adjEdge,
    edgeA,
    edgeB,
    edgeCm: g.edgeCm.slice(),
    edgeRoad: g.edgeRoad.slice(),
    geomOffset: new Float64Array(0),
    tlidFirst: g.tlidFirst.slice(),
    tlids: g.tlids.slice(),
    ...(g.memberReversed ? { memberReversed: g.memberReversed.slice() } : {}),
    roads: g.roads.map(roadJson),
  };
}

const zigzag = (n: number): number => (n >= 0 ? 2 * n : -2 * n - 1);
const unzigzag = (z: number): number => (z % 2 === 0 ? z / 2 : -(z + 1) / 2);

/** graph.bin v3's bytes. Throws on a node off the 10 µdeg grid or a missing `memberReversed`. */
export function encodeGraph3(g: TigerGraph, deflate: Deflate): Uint8Array {
  const F = GRAPH3_FILE;
  const c = canonicalGraph(g);
  const n = c.nodeLon.length;
  const m = c.edgeA.length;
  const t = c.tlids.length;
  const rev = c.memberReversed;
  if (!rev) throw new Error(`${F}: memberReversed is missing (a loop member's direction)`);
  if (rev.length !== t)
    throw new Error(
      `${F}: memberReversed has ${String(rev.length)} entries for ${String(t)} members`,
    );
  if (c.tlidFirst.length !== m + 1 || c.tlidFirst[0] !== 0 || c.tlidFirst[m] !== t)
    throw new Error(`${F}: tlidFirst does not span the ${String(t)} members`);
  const roads = utf8.encode(JSON.stringify(c.roads));
  const w = new ByteWriter();
  w.uvarint(n).uvarint(m).uvarint(t).uvarint(roads.length);
  let px = 0;
  let py = 0;
  for (let v = 0; v < n; v++) {
    const x = atIndex(c.nodeLon, v);
    const y = atIndex(c.nodeLat, v);
    const layer = atIndex(c.nodeLayer, v);
    // Refuse what decodeGraph3 refuses, so every file written reads back.
    if (layer > 1) throw new Error(`${F}: node ${String(v)} layer ${String(layer)} is not 0 or 1`);
    if (Math.abs(x) > 180e6 || Math.abs(y) > 90e6)
      throw new Error(`${F}: node ${String(v)} at ${String(x)},${String(y)} is off the globe`);
    if (x % GRAPH3_NODE_Q !== 0 || y % GRAPH3_NODE_Q !== 0)
      throw new Error(
        `${F}: node ${String(v)} at ${String(x)},${String(y)} µdeg is not a multiple of ${String(GRAPH3_NODE_Q)} µdeg`,
      );
    w.svarint((x - px) / GRAPH3_NODE_Q)
      .svarint((y - py) / GRAPH3_NODE_Q)
      .u8(layer);
    px = x;
    py = y;
  }
  for (let e = 0; e < m; e++) {
    const a = atIndex(c.edgeA, e);
    if (atIndex(c.edgeRoad, e) >= c.roads.length)
      throw new Error(
        `${F}: edge ${String(e)} names road ${String(c.edgeRoad[e])} of ${String(c.roads.length)}`,
      );
    w.uvarint(a)
      .svarint(atIndex(c.edgeB, e) - a)
      .uvarint(atIndex(c.edgeCm, e))
      .uvarint(atIndex(c.edgeRoad, e));
  }
  let prev = 0;
  for (let e = 0; e < m; e++) {
    const from = atIndex(c.tlidFirst, e);
    const to = atIndex(c.tlidFirst, e + 1);
    if (to < from) throw new Error(`${F}: tlidFirst is not monotone at edge ${String(e)}`);
    if (to === from) throw new Error(`${F}: edge ${String(e)} has no members`);
    w.uvarint(to - from);
    for (let k = from; k < to; k++) {
      const id = atIndex(c.tlids, k);
      const r = atIndex(rev, k);
      if (!Number.isSafeInteger(id) || id < 0)
        throw new Error(`${F}: edge ${String(e)} member ${String(id)} is not a chain id`);
      if (r !== 0 && r !== 1)
        throw new Error(`${F}: edge ${String(e)} member reversed bit is ${String(r)}`);
      w.uvarint(zigzag(id - prev) * 2 + r);
      prev = id;
    }
  }
  w.bytes(roads);
  const body = deflate(w.finish());
  const out = new Uint8Array(HEADER_BYTES + body.length);
  out.set(writeStreetHeader(GRAPH3_MAGIC), 0);
  out.set(body, HEADER_BYTES);
  return out;
}

/** Decode graph.bin v3 into `canonicalGraph`'s form; every fault throws naming the file and where. */
export async function decodeGraph3(bytes: Uint8Array): Promise<TigerGraph> {
  const F = GRAPH3_FILE;
  readStreetHeader(bytes.subarray(0, HEADER_BYTES), GRAPH3_MAGIC, F);
  let raw: Uint8Array;
  try {
    raw = await inflateRaw(bytes.subarray(HEADER_BYTES));
  } catch (e) {
    throw new Error(`${F}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  let where = "counts";
  try {
    return parse(raw, (w) => {
      where = w;
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`${F} ${where}: ${msg.startsWith(F) ? msg.slice(F.length + 2) : msg}`, {
      cause: e,
    });
  }
}

function parse(raw: Uint8Array, at: (where: string) => void): TigerGraph {
  const r = new ByteReader(raw, GRAPH3_FILE);
  const n = r.uvarint();
  const m = r.uvarint();
  const t = r.uvarint();
  const roadBytes = r.uvarint();
  // Every node, edge and member takes at least one byte: refuse counts the
  // stream cannot hold before allocating for them.
  if (n + m + t > raw.length) throw new Error("counts exceed the stream");
  const nodeLon = new Int32Array(n);
  const nodeLat = new Int32Array(n);
  const nodeLayer = new Uint8Array(n);
  let x = 0;
  let y = 0;
  for (let v = 0; v < n; v++) {
    at(`node ${String(v)}`);
    x += r.svarint() * GRAPH3_NODE_Q;
    y += r.svarint() * GRAPH3_NODE_Q;
    const layer = r.u8();
    if (Math.abs(x) > 180e6 || Math.abs(y) > 90e6)
      throw new Error(`${String(x)},${String(y)} is off the globe`);
    if (layer > 1) throw new Error(`layer ${String(layer)}`);
    if (v > 0) {
      const d =
        x - atIndex(nodeLon, v - 1) ||
        y - atIndex(nodeLat, v - 1) ||
        layer - atIndex(nodeLayer, v - 1);
      if (d <= 0) throw new Error("nodes are not sorted");
    }
    nodeLon[v] = x;
    nodeLat[v] = y;
    nodeLayer[v] = layer;
  }
  const edgeA = new Uint32Array(m);
  const edgeB = new Uint32Array(m);
  const edgeCm = new Uint32Array(m);
  const edgeRoad = new Uint32Array(m);
  for (let e = 0; e < m; e++) {
    at(`edge ${String(e)}`);
    const a = r.uvarint();
    const b = a + r.svarint();
    if (a >= n || b < 0 || b >= n)
      throw new Error(`names node ${String(a >= n ? a : b)} of ${String(n)}`);
    const cm = r.uvarint();
    if (cm > 0xffffffff) throw new Error(`${String(cm)} cm overflows u32`);
    edgeA[e] = a;
    edgeB[e] = b;
    edgeCm[e] = cm;
    const road = r.uvarint();
    // Every road takes more than one byte of the JSON: bound the index before
    // a Uint32Array store could wrap it.
    if (road >= roadBytes)
      throw new Error(`names road ${String(road)} of at most ${String(roadBytes)}`);
    edgeRoad[e] = road;
  }
  const tlidFirst = new Uint32Array(m + 1);
  const tlids = new Float64Array(t);
  const memberReversed = new Uint8Array(t);
  let k = 0;
  let prev = 0;
  for (let e = 0; e < m; e++) {
    at(`members of edge ${String(e)}`);
    tlidFirst[e] = k;
    const count = r.uvarint();
    // Every graph edge is at least one chain.
    if (count === 0) throw new Error("none");
    if (k + count > t) throw new Error(`${String(k + count)} members, more than ${String(t)}`);
    for (let j = 0; j < count; j++, k++) {
      const v = r.uvarint();
      const bit = v % 2;
      const id = prev + unzigzag((v - bit) / 2);
      if (id < 0) throw new Error(`chain id ${String(id)} is negative`);
      tlids[k] = id;
      memberReversed[k] = bit;
      prev = id;
    }
  }
  tlidFirst[m] = k;
  if (k !== t) throw new Error(`${String(k)} members, not ${String(t)}`);
  at("roads");
  const roadText = r.bytes(roadBytes);
  let roads: GraphRoad[];
  try {
    roads = (JSON.parse(fromUtf8.decode(roadText)) as GraphRoad[]).map((x) => ({
      ...roadJson(x),
      identity: x.identity || NO_IDENTITY,
    }));
  } catch (e) {
    throw new Error(`bad JSON: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  if (!r.done) throw new Error("trailing bytes after the roads");
  for (let e = 0; e < m; e++)
    if (atIndex(edgeRoad, e) >= roads.length) {
      at(`edge ${String(e)}`);
      throw new Error(`names road ${String(edgeRoad[e])} of ${String(roads.length)}`);
    }
  const [first, adjEdge] = adjacency(n, edgeA, edgeB);
  return {
    nodeLon,
    nodeLat,
    nodeLayer,
    first,
    adjEdge,
    edgeA,
    edgeB,
    edgeCm,
    edgeRoad,
    geomOffset: new Float64Array(0),
    tlidFirst,
    tlids,
    memberReversed,
    roads,
  };
}
