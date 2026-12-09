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

/**
 * Decode graph.bin v3 from a `Blob` by streaming decompression into the final
 * typed arrays so the whole uncompressed buffer is never allocated at once.
 */
export async function decodeGraph3Blob(blob: Blob): Promise<TigerGraph> {
  const F = GRAPH3_FILE;
  const head = new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer());
  readStreetHeader(head, GRAPH3_MAGIC, F);
  let where = "counts";
  const at = (w: string): void => {
    where = w;
  };
  const decompressed = blob
    .slice(HEADER_BYTES)
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const r = new StreamByteReader(decompressed.getReader(), F);
  try {
    await r.fill(64);
    const n = r.uvarint();
    const m = r.uvarint();
    const t = r.uvarint();
    const roadBytes = r.uvarint();
    const maxUncompressed = Math.max(blob.size * 1032, 65_536);
    if (n + m + t > maxUncompressed || n > 0x7fffffff || m > 0x7fffffff || t > 0x7fffffff)
      throw new Error("counts exceed the stream");
    const nodeLon = new Int32Array(n);
    const nodeLat = new Int32Array(n);
    const nodeLayer = new Uint8Array(n);
    let x = 0;
    let y = 0;
    for (let v = 0; v < n; v++) {
      at(`node ${String(v)}`);
      if (r.avail < 32 && !r.eof) await r.fill(32);
      x += r.svarint() * GRAPH3_NODE_Q;
      y += r.svarint() * GRAPH3_NODE_Q;
      const layer = r.u8();
      checkNode(x, y, layer, v, nodeLon, nodeLat, nodeLayer);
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
      if (r.avail < 48 && !r.eof) await r.fill(48);
      const a = r.uvarint();
      const b = a + r.svarint();
      const cm = r.uvarint();
      const road = r.uvarint();
      checkEdge(a, b, cm, road, n, roadBytes);
      edgeA[e] = a;
      edgeB[e] = b;
      edgeCm[e] = cm;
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
      if (r.avail < 16 && !r.eof) await r.fill(16);
      const count = r.uvarint();
      if (count === 0) throw new Error("none");
      if (k + count > t) throw new Error(`${String(k + count)} members, more than ${String(t)}`);
      for (let j = 0; j < count; j++, k++) {
        if (r.avail < 16 && !r.eof) await r.fill(16);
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
    const roadText = await r.bytes(roadBytes);
    const trailing = !(await r.isDone());
    return finishGraph(
      n,
      m,
      nodeLon,
      nodeLat,
      nodeLayer,
      edgeA,
      edgeB,
      edgeCm,
      edgeRoad,
      tlidFirst,
      tlids,
      memberReversed,
      roadText,
      trailing,
      at,
    );
  } catch (e) {
    if (e instanceof InflateStreamError) {
      const msg = e.inner instanceof Error ? e.inner.message : String(e.inner);
      throw new Error(`${F}: ${msg}`, { cause: e.inner });
    }
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`${F} ${where}: ${msg.startsWith(F) ? msg.slice(F.length + 2) : msg}`, {
      cause: e,
    });
  } finally {
    await r.close();
  }
}

class InflateStreamError extends Error {
  readonly inner: unknown;
  constructor(inner: unknown) {
    super(inner instanceof Error ? inner.message : String(inner));
    this.inner = inner;
  }
}

/** Streaming varint/byte cursor backed by a `ReadableStreamDefaultReader`. */
class StreamByteReader {
  #reader: ReadableStreamDefaultReader<Uint8Array>;
  #what: string;
  #buf = new Uint8Array(65_536);
  #pos = 0;
  #end = 0;
  #eof = false;

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>, what: string) {
    this.#reader = reader;
    this.#what = what;
  }

  get avail(): number {
    return this.#end - this.#pos;
  }

  get eof(): boolean {
    return this.#eof;
  }

  #append(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    if (this.#end + chunk.length > this.#buf.length) {
      const avail = this.avail;
      if (avail + chunk.length <= this.#buf.length) {
        this.#buf.copyWithin(0, this.#pos, this.#end);
        this.#pos = 0;
        this.#end = avail;
      } else {
        let cap = this.#buf.length;
        while (cap < avail + chunk.length) cap *= 2;
        const next = new Uint8Array(cap);
        next.set(this.#buf.subarray(this.#pos, this.#end), 0);
        this.#buf = next;
        this.#pos = 0;
        this.#end = avail;
      }
    }
    this.#buf.set(chunk, this.#end);
    this.#end += chunk.length;
  }

  async #readChunk(): Promise<{ value: Uint8Array | undefined; done: boolean }> {
    try {
      const res = await this.#reader.read();
      return { value: res.value, done: res.done };
    } catch (e) {
      throw new InflateStreamError(e);
    }
  }

  async fill(minBytes: number): Promise<void> {
    while (!this.#eof && this.avail < minBytes) {
      const { value, done } = await this.#readChunk();
      if (done) {
        this.#eof = true;
        break;
      }
      if (value && value.length > 0) this.#append(value);
    }
  }

  #next(): number {
    const v = this.#buf[this.#pos];
    if (v === undefined || this.#pos >= this.#end) throw new Error(`${this.#what}: truncated`);
    this.#pos++;
    return v;
  }

  uvarint(): number {
    let n = 0;
    let mul = 1;
    for (;;) {
      const v = this.#next();
      n += (v % 128) * mul;
      if (n > Number.MAX_SAFE_INTEGER) throw new Error(`${this.#what}: varint exceeds 2^53 - 1`);
      if (v < 128) return n;
      mul *= 128;
      if (mul > 2 ** 56) throw new Error(`${this.#what}: varint too long`);
    }
  }

  svarint(): number {
    const z = this.uvarint();
    return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
  }

  u8(): number {
    return this.#next();
  }

  async bytes(n: number): Promise<Uint8Array> {
    if (!Number.isInteger(n) || n < 0)
      throw new RangeError(`${this.#what}: bad byte count ${String(n)}`);
    const out = new Uint8Array(n);
    let filled = 0;
    const take = Math.min(n, this.avail);
    if (take > 0) {
      out.set(this.#buf.subarray(this.#pos, this.#pos + take), 0);
      this.#pos += take;
      filled += take;
    }
    while (filled < n) {
      const { value, done } = await this.#readChunk();
      if (done) {
        this.#eof = true;
        throw new Error(`${this.#what}: truncated`);
      }
      if (!value || value.length === 0) continue;
      const need = n - filled;
      if (value.length <= need) {
        out.set(value, filled);
        filled += value.length;
      } else {
        out.set(value.subarray(0, need), filled);
        this.#append(value.subarray(need));
        filled = n;
      }
    }
    return out;
  }

  async isDone(): Promise<boolean> {
    if (this.avail > 0) return false;
    await this.fill(1);
    return this.avail === 0;
  }

  async close(): Promise<void> {
    try {
      await this.#reader.cancel().catch(() => {});
    } finally {
      this.#reader.releaseLock();
    }
  }
}

function checkNode(
  x: number,
  y: number,
  layer: number,
  v: number,
  nodeLon: Int32Array,
  nodeLat: Int32Array,
  nodeLayer: Uint8Array,
): void {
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
}

function checkEdge(
  a: number,
  b: number,
  cm: number,
  road: number,
  n: number,
  roadBytes: number,
): void {
  if (a >= n || b < 0 || b >= n)
    throw new Error(`names node ${String(a >= n ? a : b)} of ${String(n)}`);
  if (cm > 0xffffffff) throw new Error(`${String(cm)} cm overflows u32`);
  if (road >= roadBytes)
    throw new Error(`names road ${String(road)} of at most ${String(roadBytes)}`);
}

function finishGraph(
  n: number,
  m: number,
  nodeLon: Int32Array,
  nodeLat: Int32Array,
  nodeLayer: Uint8Array,
  edgeA: Uint32Array,
  edgeB: Uint32Array,
  edgeCm: Uint32Array,
  edgeRoad: Uint32Array,
  tlidFirst: Uint32Array,
  tlids: Float64Array,
  memberReversed: Uint8Array,
  roadText: Uint8Array,
  hasTrailing: boolean,
  at: (where: string) => void,
): TigerGraph {
  let roads: GraphRoad[];
  try {
    roads = (JSON.parse(fromUtf8.decode(roadText)) as GraphRoad[]).map((x) => ({
      ...roadJson(x),
      identity: x.identity || NO_IDENTITY,
    }));
  } catch (e) {
    throw new Error(`bad JSON: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  if (hasTrailing) throw new Error("trailing bytes after the roads");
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
    checkNode(x, y, layer, v, nodeLon, nodeLat, nodeLayer);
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
    const cm = r.uvarint();
    const road = r.uvarint();
    checkEdge(a, b, cm, road, n, roadBytes);
    edgeA[e] = a;
    edgeB[e] = b;
    edgeCm[e] = cm;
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
  return finishGraph(
    n,
    m,
    nodeLon,
    nodeLat,
    nodeLayer,
    edgeA,
    edgeB,
    edgeCm,
    edgeRoad,
    tlidFirst,
    tlids,
    memberReversed,
    roadText,
    !r.done,
    at,
  );
}
