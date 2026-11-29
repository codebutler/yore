// scripts/atlas/tiger/routing-codecs.ts
// The router's test fixture codecs (routing-fixture.ts): a TigerGraph and the
// chains by local tile, encoded and decoded again, so the router is tested on
// exactly the model the street readers produce. No disc carries these bytes:
// they were the retired pmtiles layout's graph.bin and local.bin. Both are
// little-endian and start with a 4-byte magic and a u32 version
// (`FORMAT_VERSION`):
// - "ATG1": the long-distance graph (A1, A2, A3, ramps, ferries),
//   contracted at nodes where nothing changes. Sections are 8-byte aligned
//   so decoding is typed-array views, not a per-element loop. Each edge's
//   line (`encodeLine`, after `geomHeader`) is at `geomOffset[e]` ..
//   `geomOffset[e + 1]`.
// - "ATL1": every routable chain, by tile. A directory sorted by (tx, ty) of
//   (tx i16, ty i16, offset u64, length u32), then one gzip(JSON
//   TileChain[]) block per tile (a TopoChain plus its `cm`). A chain is in
//   every tile its bbox touches; readers dedupe by TLID (`uniqueChains`).

import { atIndex, must } from "../../../apps/atlas/must.ts";
import {
  chainCm,
  FORMAT_VERSION,
  inflate,
  NO_IDENTITY,
  roadJson,
  SHARED_ENDS,
  TILE_DEG,
  tileKey,
  tileOfMicro,
  writeHeader,
  type GraphRoad,
  type Gzip,
  type TigerGraph,
  type TileChain,
  type TileReader,
} from "../../../apps/atlas/tiger/format.ts";
import type { TopoChain } from "../../../apps/atlas/tiger/topology.ts";

const GRAPH_MAGIC = "ATG1";
const TILES_MAGIC = "ATL1";

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

function align8(n: number): number {
  return (n + 7) & ~7;
}

function checkHeader(view: DataView, magic: string, file: string): void {
  if (view.byteLength < 8) throw new Error(`${file}: too short (${String(view.byteLength)} bytes)`);
  let m = "";
  for (let i = 0; i < 4; i++) m += String.fromCharCode(view.getUint8(i));
  if (m !== magic) throw new Error(`${file}: magic ${JSON.stringify(m)}, expected ${magic}`);
  const v = view.getUint32(4, true);
  if (v !== FORMAT_VERSION)
    throw new Error(`${file}: version ${String(v)}, expected ${String(FORMAT_VERSION)}`);
}

type Numeric = Int32Array | Uint32Array | Uint8Array | Float32Array | Float64Array;

/** Write a typed array little-endian at `off`. */
function putArray(out: Uint8Array, off: number, a: Numeric): void {
  if (LITTLE_ENDIAN || a.BYTES_PER_ELEMENT === 1) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), off);
    return;
  }
  const view = new DataView(out.buffer, out.byteOffset + off, a.byteLength);
  const w = a.BYTES_PER_ELEMENT;
  for (let i = 0; i < a.length; i++) {
    const x = atIndex(a, i);
    if (a instanceof Int32Array) view.setInt32(i * w, x, true);
    else if (a instanceof Uint32Array) view.setUint32(i * w, x, true);
    else if (a instanceof Float32Array) view.setFloat32(i * w, x, true);
    else view.setFloat64(i * w, x, true);
  }
}

/** Read `count` little-endian elements at an 8-aligned `off` of `buf`. */
function getArray<T extends Numeric>(
  Ctor: {
    new (b: ArrayBuffer, off: number, n: number): T;
    new (n: number): T;
    BYTES_PER_ELEMENT: number;
  },
  buf: ArrayBuffer,
  off: number,
  count: number,
): T {
  if (off + count * Ctor.BYTES_PER_ELEMENT > buf.byteLength)
    throw new Error("graph.bin: truncated");
  if (LITTLE_ENDIAN || Ctor.BYTES_PER_ELEMENT === 1) return new Ctor(buf, off, count);
  const out = new Ctor(count);
  const view = new DataView(buf, off);
  const w = Ctor.BYTES_PER_ELEMENT;
  for (let i = 0; i < count; i++) {
    if (out instanceof Int32Array) out[i] = view.getInt32(i * w, true);
    else if (out instanceof Uint32Array) out[i] = view.getUint32(i * w, true);
    else if (out instanceof Float32Array) out[i] = view.getFloat32(i * w, true);
    else out[i] = view.getFloat64(i * w, true);
  }
  return out;
}

const GRAPH_HEADER = 32; // magic, version, nodes, edges, adjacency, tlids, roads bytes, 0

/** The graph as "ATG1" bytes. */
export function encodeGraph(g: TigerGraph): Uint8Array {
  const n = g.nodeLon.length;
  const m = g.edgeA.length;
  const roads = utf8.encode(JSON.stringify(g.roads.map(roadJson)));
  const sections: Numeric[] = [
    g.nodeLon,
    g.nodeLat,
    g.nodeLayer,
    g.first,
    g.adjEdge,
    g.edgeA,
    g.edgeB,
    g.edgeCm,
    g.edgeRoad,
    g.geomOffset,
    g.tlidFirst,
    g.tlids,
  ];
  let size = GRAPH_HEADER;
  for (const s of sections) size = align8(size + s.byteLength);
  const out = new Uint8Array(size + roads.length);
  const view = new DataView(out.buffer);
  writeHeader(view, GRAPH_MAGIC);
  view.setUint32(8, n, true);
  view.setUint32(12, m, true);
  view.setUint32(16, g.adjEdge.length, true);
  view.setUint32(20, g.tlids.length, true);
  view.setUint32(24, roads.length, true);
  let off = GRAPH_HEADER;
  for (const s of sections) {
    putArray(out, off, s);
    off = align8(off + s.byteLength);
  }
  out.set(roads, off);
  return out;
}

/** "ATG1" bytes as a graph, checked (`validateGraph`). */
export function decodeGraph(b: ArrayBuffer): TigerGraph {
  const view = new DataView(b);
  if (b.byteLength < GRAPH_HEADER) throw new Error("graph.bin: truncated");
  checkHeader(view, GRAPH_MAGIC, "graph.bin");
  const n = view.getUint32(8, true);
  const m = view.getUint32(12, true);
  const adj = view.getUint32(16, true);
  const t = view.getUint32(20, true);
  const roadBytes = view.getUint32(24, true);
  let off = GRAPH_HEADER;
  function next<T extends Numeric>(
    Ctor: {
      new (b: ArrayBuffer, off: number, n: number): T;
      new (n: number): T;
      BYTES_PER_ELEMENT: number;
    },
    count: number,
  ): T {
    const a = getArray(Ctor, b, off, count);
    off = align8(off + count * Ctor.BYTES_PER_ELEMENT);
    return a;
  }
  const g: Omit<TigerGraph, "roads"> = {
    nodeLon: next(Int32Array, n),
    nodeLat: next(Int32Array, n),
    nodeLayer: next(Uint8Array, n),
    first: next(Uint32Array, n + 1),
    adjEdge: next(Uint32Array, adj),
    edgeA: next(Uint32Array, m),
    edgeB: next(Uint32Array, m),
    edgeCm: next(Uint32Array, m),
    edgeRoad: next(Uint32Array, m),
    geomOffset: next(Float64Array, m + 1),
    tlidFirst: next(Uint32Array, m + 1),
    tlids: next(Float64Array, t),
  };
  if (off + roadBytes > b.byteLength) throw new Error("graph.bin: truncated");
  if (off + roadBytes !== b.byteLength)
    throw new Error(
      `graph.bin: ${String(b.byteLength - off - roadBytes)} trailing bytes after the roads`,
    );
  const roads = (JSON.parse(fromUtf8.decode(new Uint8Array(b, off, roadBytes))) as GraphRoad[]).map(
    (r) => ({ ...r, identity: r.identity || NO_IDENTITY }),
  );
  validateGraph(g, roads.length);
  return { ...g, roads };
}

/** One O(n + m) structural check of a decoded graph; throws on the first fault. */
function validateGraph(g: Omit<TigerGraph, "roads">, roads: number): void {
  const n = g.nodeLon.length;
  const m = g.edgeA.length;
  const fail = (why: string): never => {
    throw new Error(`graph.bin: ${why}`);
  };
  if (g.adjEdge.length !== 2 * m)
    fail(`adjacency ${String(g.adjEdge.length)}, expected 2 × ${String(m)} edges`);
  if (g.first[0] !== 0) fail("first[0] is not 0");
  for (let v = 0; v < n; v++)
    if (atIndex(g.first, v + 1) < atIndex(g.first, v))
      fail(`first is not monotone at node ${String(v)}`);
  if (g.first[n] !== g.adjEdge.length)
    fail(`first[n] ${String(g.first[n])} ≠ adjacency ${String(g.adjEdge.length)}`);
  for (let i = 0; i < g.adjEdge.length; i++)
    if (atIndex(g.adjEdge, i) >= m)
      fail(`adjacency ${String(i)} names edge ${String(g.adjEdge[i])} of ${String(m)}`);
  for (let v = 1; v < n; v++) {
    const d =
      atIndex(g.nodeLon, v) - atIndex(g.nodeLon, v - 1) ||
      atIndex(g.nodeLat, v) - atIndex(g.nodeLat, v - 1) ||
      atIndex(g.nodeLayer, v) - atIndex(g.nodeLayer, v - 1);
    if (d <= 0) fail(`nodes not sorted at ${String(v)}`);
  }
  for (let v = 0; v < n; v++)
    if (atIndex(g.nodeLayer, v) > 1) fail(`node ${String(v)} layer ${String(g.nodeLayer[v])}`);
  for (let e = 0; e < m; e++) {
    if (atIndex(g.edgeA, e) >= n || atIndex(g.edgeB, e) >= n)
      fail(`edge ${String(e)} names a node past ${String(n)}`);
    if (atIndex(g.edgeRoad, e) >= roads)
      fail(`edge ${String(e)} names road ${String(g.edgeRoad[e])} of ${String(roads)}`);
    if (atIndex(g.tlidFirst, e + 1) < atIndex(g.tlidFirst, e))
      fail(`tlidFirst is not monotone at edge ${String(e)}`);
    if (atIndex(g.geomOffset, e + 1) < atIndex(g.geomOffset, e))
      fail(`geomOffset is not monotone at edge ${String(e)}`);
  }
  if (g.tlidFirst[0] !== 0) fail("tlidFirst[0] is not 0");
  if (g.tlidFirst[m] !== g.tlids.length)
    fail(`tlidFirst[m] ${String(g.tlidFirst[m])} ≠ ${String(g.tlids.length)} tlids`);
}

/** Chains by tile: each in every tile its bbox touches, in input order. */
export function tileChains(chains: TopoChain[], deg: number = TILE_DEG): Map<string, TopoChain[]> {
  const out = new Map<string, TopoChain[]>();
  for (const c of chains) {
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let n = -Infinity;
    for (const [x, y] of c.pts) {
      if (x < w) w = x;
      if (x > e) e = x;
      if (y < s) s = y;
      if (y > n) n = y;
    }
    const [x0, y0] = tileOfMicro(w, s, deg);
    const [x1, y1] = tileOfMicro(e, n, deg);
    for (let tx = x0; tx <= x1; tx++)
      for (let ty = y0; ty <= y1; ty++) {
        const k = tileKey(tx, ty);
        const list = out.get(k);
        if (list) list.push(c);
        else out.set(k, [c]);
      }
  }
  return out;
}

const TILES_HEADER = 12; // magic, version, count
const TILE_ENTRY = 16; // tx i16, ty i16, offset u64, length u32

/** Chains by tile as "ATL1" bytes, tiles in (x, y) order. */
export function encodeTiles(tiles: Map<string, TopoChain[]>, gzip: Gzip): Uint8Array {
  const keys = [...tiles.keys()].map((k) => {
    const [tx, ty] = k.split(",").map(Number) as [number, number];
    return { k, tx, ty };
  });
  keys.sort((a, b) => a.tx - b.tx || a.ty - b.ty);
  const blocks = keys.map(({ k }) => encodeTileBlock(must(tiles.get(k), "tiles.get(k)"), gzip));
  const dir = tilesDirectory(
    keys.map(({ tx, ty }, i) => ({ tx, ty, length: atIndex(blocks, i).length })),
  );
  let size = dir.length;
  for (const b of blocks) size += b.length;
  const out = new Uint8Array(size);
  out.set(dir, 0);
  let off = dir.length;
  for (const b of blocks) {
    out.set(b, off);
    off += b.length;
  }
  return out;
}

/** One tile's block of local.bin: gzip(JSON TileChain[]), chains in the order given. */
function encodeTileBlock(chains: TopoChain[], gzip: Gzip): Uint8Array {
  return gzip(utf8.encode(JSON.stringify(chains.map((c) => ({ ...c, cm: chainCm(c.pts) })))));
}

/**
 * local.bin's header and directory for blocks that follow it in the order
 * given, which must be sorted by (tx, ty) (a streaming writer appends the
 * blocks after it; `encodeTiles` is this plus the blocks).
 */
function tilesDirectory(entries: { tx: number; ty: number; length: number }[]): Uint8Array {
  const dirEnd = TILES_HEADER + TILE_ENTRY * entries.length;
  const out = new Uint8Array(dirEnd);
  const view = new DataView(out.buffer);
  writeHeader(view, TILES_MAGIC);
  view.setUint32(8, entries.length, true);
  let off = dirEnd;
  entries.forEach(({ tx, ty, length }, i) => {
    if (
      !Number.isInteger(tx) ||
      !Number.isInteger(ty) ||
      Math.abs(tx) > 32767 ||
      Math.abs(ty) > 32767
    )
      throw new Error(`local.bin: bad tile key ${String(tx)},${String(ty)}`);
    const prev = entries[i - 1];
    if (prev && (prev.tx > tx || (prev.tx === tx && prev.ty >= ty)))
      throw new Error(`local.bin: tiles not sorted at ${String(tx)},${String(ty)}`);
    const d = TILES_HEADER + TILE_ENTRY * i;
    view.setInt16(d, tx, true);
    view.setInt16(d + 2, ty, true);
    view.setBigUint64(d + 4, BigInt(off), true);
    view.setUint32(d + 12, length, true);
    off += length;
  });
  return out;
}

/** One entry of local.bin's directory. */
export interface TileEntry {
  tx: number;
  ty: number;
  offset: number;
  length: number;
}

/** local.bin's directory, from the whole file's bytes. */
export function tileDirectory(bin: Uint8Array): TileEntry[] {
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  checkHeader(view, TILES_MAGIC, "local.bin");
  if (bin.byteLength < TILES_HEADER) throw new Error("local.bin: truncated");
  const count = view.getUint32(8, true);
  if (bin.byteLength < TILES_HEADER + TILE_ENTRY * count)
    throw new Error("local.bin: truncated directory");
  const out: TileEntry[] = [];
  for (let i = 0; i < count; i++) {
    const d = TILES_HEADER + TILE_ENTRY * i;
    out.push({
      tx: view.getInt16(d, true),
      ty: view.getInt16(d + 2, true),
      offset: Number(view.getBigUint64(d + 4, true)),
      length: view.getUint32(d + 12, true),
    });
  }
  return out;
}

/** Reads local.bin's directory once; each tile is one Blob slice. */
export async function tileReader(blob: Blob): Promise<TileReader> {
  const head = new DataView(await blob.slice(0, TILES_HEADER).arrayBuffer());
  checkHeader(head, TILES_MAGIC, "local.bin");
  if (head.byteLength < TILES_HEADER) throw new Error("local.bin: truncated");
  const count = head.getUint32(8, true);
  const dir = new DataView(
    await blob.slice(TILES_HEADER, TILES_HEADER + TILE_ENTRY * count).arrayBuffer(),
  );
  if (dir.byteLength !== TILE_ENTRY * count) throw new Error("local.bin: truncated directory");
  const dirEnd = TILES_HEADER + TILE_ENTRY * count;
  /** The directory entry of tile (tx, ty), or -1. */
  const find = (tx: number, ty: number): number => {
    let lo = 0;
    let hi = count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const d = mid * TILE_ENTRY;
      const c = dir.getInt16(d, true) - tx || dir.getInt16(d + 2, true) - ty;
      if (c === 0) return mid;
      if (c < 0) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  };
  return {
    async tile(tx, ty) {
      const k = find(tx, ty);
      if (k < 0) return [];
      const d = k * TILE_ENTRY;
      const off = Number(dir.getBigUint64(d + 4, true));
      const len = dir.getUint32(d + 12, true);
      if (off < dirEnd || off + len > blob.size)
        throw new Error(
          `local.bin: tile ${String(tx)},${String(ty)} block ${String(off)}+${String(len)} outside ${String(blob.size)} bytes`,
        );
      const list = JSON.parse(await inflate(blob.slice(off, off + len))) as TileChain[];
      // Chains of one street share one road, identity list and end layers
      // (a city tile files a street's name on dozens of chains); the decoded
      // copies were a large share of a route's heap (Task 18b). Nothing
      // writes them after this.
      const roads = new Map<string, TileChain["road"]>();
      const ids = new Map<string, string[]>();
      for (const c of list) {
        if (!Number.isInteger(c.cm) || c.cm < 0)
          throw new Error(
            `local.bin: tile ${String(tx)},${String(ty)} chain ${String(c.tlid)} has no cm`,
          );
        c.road.identity = c.road.identity || NO_IDENTITY;
        const rk = JSON.stringify(c.road);
        const r = roads.get(rk);
        if (r) c.road = r;
        else roads.set(rk, c.road);
        const ik = c.identities.join("\u0000");
        const i = ids.get(ik);
        if (i) c.identities = i;
        else ids.set(ik, c.identities);
        c.ends = atIndex(SHARED_ENDS, c.ends[0] * 2 + c.ends[1]);
      }
      return list;
    },
    bytes(tx, ty) {
      const k = find(tx, ty);
      return k < 0 ? 0 : dir.getUint32(k * TILE_ENTRY + 12, true);
    },
  };
}
