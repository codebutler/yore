// apps/atlas/tiger/format.ts
// The routing data a TIGER disc carries, and its codecs. Shared by the
// routing worker (readers) and the disc build (encoders). Pure and headless.
//
// Binary files are little-endian and start with a 4-byte magic and a u32
// version (`FORMAT_VERSION`). Routing distances are integer centimetres
// (`chainCm`), so the graph and the local tiles cost a road identically, and
// an unnamed road's identity decodes as `NO_IDENTITY` in both:
// - graph.bin "ATG1": the long-distance graph (A1, A2, A3, ramps, ferries),
//   contracted at nodes where nothing changes; loaded whole. Sections are
//   8-byte aligned so decoding is typed-array views, not a per-element loop.
// - graph-geom.bin "ATGG": each graph edge's line (`encodeLine`), A → B, at
//   `geomOffset[e]` .. `geomOffset[e + 1]` (byte offsets into the file, so
//   the first is 8). Read by Blob range.
// - local.bin "ATL1": every routable chain, by tile. A directory sorted by
//   (tx, ty) of (tx i16, ty i16, offset u64, length u32), then one
//   gzip(JSON TileChain[]) block per tile (a TopoChain plus its `cm`). A
//   chain is in every tile its bbox touches; readers dedupe by TLID
//   (`uniqueChains`).
// - address/<ss>.bin "ATA1": a directory sorted by street core of (u16 byte
//   length, UTF-8 core, offset u64, length u32), then one gzip(JSON
//   AddressEntry[]) block per core.
// places.json.gz (`PlacesFile`) and find/highways.json.gz (`HighwayRow[]`)
// are plain gzipped JSON.
//
// The encoders take the gzip function as an argument: this module compiles
// without Node, and the build supplies node:zlib's gzipSync. The readers
// inflate with DecompressionStream.

import { atIndex, must } from "../must.ts";
import { haversineMeters, type RouteKind } from "../network.ts";
import type { TigerClass } from "./classes.ts";
import type { TopoChain } from "./topology.ts";

// 2: distances are integer centimetres (graph `edgeCm`, tile `TileChain.cm`);
//    a line carries its point count.
export const FORMAT_VERSION = 2;
const GRAPH_MAGIC = "ATG1";
const GEOM_MAGIC = "ATGG";
const TILES_MAGIC = "ATL1";
const ADDRESS_MAGIC = "ATA1";

/** A synchronous gzip (the build's node:zlib gzipSync). */
export type Gzip = (bytes: Uint8Array) => Uint8Array;

/**
 * A graph road. `identity` is the one identity the change penalty compares
 * (`TopoChain.road.identity`), or `NO_IDENTITY` for an unnamed road (which
 * `buildTigerNetwork` leaves without one).
 */
export interface GraphRoad {
  cls: TigerClass;
  identity: string;
  name: string;
  alt?: string;
  lvl: RouteKind;
  state?: string;
}

/** `GraphRoad.identity` of a road with none. */
export const NO_IDENTITY = "";

/**
 * The long-distance graph (graph.bin). Nodes are sorted by (lon, lat, layer),
 * µdeg; `first`/`adjEdge` are a CSR over the undirected edges (an edge is
 * listed at both its nodes, a loop twice at its one). `geomOffset` has one
 * entry more than the edges, as does `tlidFirst`; `tlids` are each edge's
 * member chains in line order (TLIDs exceed 2^32, so float64).
 */
export interface TigerGraph {
  nodeLon: Int32Array;
  nodeLat: Int32Array;
  nodeLayer: Uint8Array;
  first: Uint32Array;
  adjEdge: Uint32Array;
  edgeA: Uint32Array;
  edgeB: Uint32Array;
  /** Edge length, integer centimetres: the sum of its member chains' `chainCm`. */
  edgeCm: Uint32Array;
  edgeRoad: Uint32Array;
  geomOffset: Float64Array;
  tlidFirst: Uint32Array;
  tlids: Float64Array;
  /**
   * Graph.bin v3 only: per member (parallel to `tlids`), 1 when the edge's
   * A → B line runs along that chain from its end to its start. A loop
   * chain's direction cannot be read from its end points, so it is stored.
   */
  memberReversed?: Uint8Array;
  roads: GraphRoad[];
}

/** A town (place or county subdivision) and its point on a road, degrees. */
export interface Locality {
  kind: "place" | "cousub";
  state: string;
  county: string;
  code: string;
  name: string;
  /** Degrees. */
  lon: number;
  lat: number;
  /**
   * How many routable chains lie wholly inside it: Find's measure of how big
   * a town is (TIGER carries no population), so Boston, MA comes before the
   * Boston townships of Arkansas. Absent on discs built before Task 18b.
   */
  roads?: number;
}

/**
 * places.json.gz. `counties` maps a 5-digit county FIPS (state + county) to
 * its name without "County"/"Parish"; `zips` maps a ZIP code to its state FIPS.
 */
export interface PlacesFile {
  localities: Locality[];
  counties: Record<string, string>;
  zips: Record<string, string>;
  /**
   * A street-format disc's RT7 point landmarks (the pmtiles discs' "places"
   * layer), drawn from `PLACE_MINZOOM`: degrees to 6 decimals, sorted by
   * lon, lat, name. Absent on a pmtiles disc.
   */
  landmarks?: Landmark[];
}

/** One RT7 point landmark, degrees. */
export interface Landmark {
  name: string;
  lon: number;
  lat: number;
}

/** One row of find/highways.json.gz. `extent` is [west, south, east, north], degrees. */
export interface HighwayRow {
  id: string;
  label: string;
  detail: string;
  lon: number;
  lat: number;
  extent: [number, number, number, number];
}

/** One side of one chain's address range, indexed under its street core. */
export interface AddressEntry {
  core: string;
  dirp: string;
  type: string;
  dirs: string;
  side: "L" | "R";
  from: number;
  to: number;
  imputed: boolean;
  zip: string;
  place: string;
  cousub: string;
  tlid: number;
  tile: [number, number];
}

// ---------------------------------------------------------------- bytes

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

function writeHeader(view: DataView, magic: string): void {
  for (let i = 0; i < 4; i++) view.setUint8(i, magic.charCodeAt(i));
  view.setUint32(4, FORMAT_VERSION, true);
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

/** A gzipped Blob as text (the browser's DecompressionStream; Bun has it too). */
export async function inflate(blob: Blob): Promise<string> {
  const stream = blob.stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

// ---------------------------------------------------------------- graph

const GRAPH_HEADER = 32; // magic, version, nodes, edges, adjacency, tlids, roads bytes, 0

/** Fixed key order, defined keys only: the roads' JSON is deterministic. */
export function roadJson(r: GraphRoad): GraphRoad {
  return {
    cls: r.cls,
    identity: r.identity,
    name: r.name,
    ...(r.alt !== undefined ? { alt: r.alt } : {}),
    lvl: r.lvl,
    ...(r.state !== undefined ? { state: r.state } : {}),
  };
}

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

/** The graph node at (lon, lat, layer), µdeg; -1 when absent. */
export function findNode(g: TigerGraph, lon: number, lat: number, layer: 0 | 1): number {
  let lo = 0;
  let hi = g.nodeLon.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const d =
      atIndex(g.nodeLon, mid) - lon ||
      atIndex(g.nodeLat, mid) - lat ||
      atIndex(g.nodeLayer, mid) - layer;
    if (d === 0) return mid;
    if (d < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** graph-geom.bin's header, before the first line. */
export function geomHeader(): Uint8Array {
  const out = new Uint8Array(8);
  writeHeader(new DataView(out.buffer), GEOM_MAGIC);
  return out;
}

/** Check graph-geom.bin's first 8 bytes. */
export function checkGeomHeader(head: Uint8Array): void {
  checkHeader(
    new DataView(head.buffer, head.byteOffset, head.byteLength),
    GEOM_MAGIC,
    "graph-geom.bin",
  );
}

// ---------------------------------------------------------------- lines

function zigzag(n: number): number {
  return n >= 0 ? 2 * n : -2 * n - 1;
}

function unzigzag(z: number): number {
  return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
}

/**
 * A line of µdeg points: its point count, then zigzag varint deltas (the
 * first point from 0).
 * Arithmetic, not bitwise: a delta's zigzag can pass 2^31.
 */
export function encodeLine(pts: [number, number][]): Uint8Array {
  const out: number[] = [];
  let px = 0;
  let py = 0;
  const put = (v: number) => {
    let z = zigzag(v);
    while (z >= 128) {
      out.push((z % 128) | 128);
      z = Math.floor(z / 128);
    }
    out.push(z);
  };
  put(pts.length);
  for (const [x, y] of pts) {
    put(x - px);
    put(y - py);
    px = x;
    py = y;
  }
  return Uint8Array.from(out);
}

export function decodeLine(b: Uint8Array): [number, number][] {
  const pts: [number, number][] = [];
  let i = 0;
  const get = (): number => {
    let z = 0;
    let scale = 1;
    for (;;) {
      if (i >= b.length) throw new Error("line: truncated varint");
      const byte = atIndex(b, i++);
      z += (byte & 127) * scale;
      if (byte < 128) return unzigzag(z);
      scale *= 128;
    }
  };
  let x = 0;
  let y = 0;
  const count = get();
  if (count < 0) throw new Error("line: bad point count");
  for (let k = 0; k < count; k++) {
    x += get();
    y += get();
    pts.push([x, y]);
  }
  if (i !== b.length)
    throw new Error(`line: ${String(b.length - i)} bytes after ${String(count)} points`);
  return pts;
}

// ---------------------------------------------------------------- tiles

/** Local tile size, degrees: fixed by the statewide measurements (design spec, "Measured (project 2)"). */
export const TILE_DEG = 0.05;

/** A tile size in whole µdeg. */
function tileStep(deg: number): number {
  return Math.round(deg * 1e6);
}

/** The tile of a µdeg coordinate: floor(µ / step), in integers. */
export function tileOfMicro(lon: number, lat: number, deg: number = TILE_DEG): [number, number] {
  const s = tileStep(deg);
  return [Math.floor(lon / s), Math.floor(lat / s)];
}

/** The tile of a point in degrees (binned in integer µdeg, as the build does). */
export function tileOf(lonDeg: number, latDeg: number, deg: number = TILE_DEG): [number, number] {
  return tileOfMicro(Math.round(lonDeg * 1e6), Math.round(latDeg * 1e6), deg);
}

/** The `encodeTiles` map key of a tile. */
export function tileKey(tx: number, ty: number): string {
  return `${String(tx)},${String(ty)}`;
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

/**
 * A chain's routing length in integer centimetres: its haversine metres,
 * rounded once. The graph's `edgeCm` is the sum of its members', so a
 * contracted edge and its local copies cost exactly the same.
 */
export function chainCm(pts: [number, number][]): number {
  let m = 0;
  for (let k = 1; k < pts.length; k++)
    m += haversineMeters(
      atIndex(pts, k - 1)[0] / 1e6,
      atIndex(pts, k - 1)[1] / 1e6,
      atIndex(pts, k)[0] / 1e6,
      atIndex(pts, k)[1] / 1e6,
    );
  return Math.round(m * 100);
}

/**
 * A chain as a local tile gives it back: `cm` is its `chainCm`, and an
 * unnamed road's `road.identity` is `NO_IDENTITY` (as on graph roads), never
 * absent.
 */
export interface TileChain extends TopoChain {
  cm: number;
  road: TopoChain["road"] & { identity: string };
}

/** Chains from several tiles, each TLID once (first seen wins). */
export function uniqueChains<T extends TopoChain>(lists: T[][]): T[] {
  const seen = new Set<number>();
  const out: T[] = [];
  for (const list of lists)
    for (const c of list)
      if (!seen.has(c.tlid)) {
        seen.add(c.tlid);
        out.push(c);
      }
  return out;
}

const TILES_HEADER = 12; // magic, version, count
const TILE_ENTRY = 16; // tx i16, ty i16, offset u64, length u32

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
export function encodeTileBlock(chains: TopoChain[], gzip: Gzip): Uint8Array {
  return gzip(utf8.encode(JSON.stringify(chains.map((c) => ({ ...c, cm: chainCm(c.pts) })))));
}

/**
 * local.bin's header and directory for blocks that follow it in the order
 * given, which must be sorted by (tx, ty) (a streaming writer appends the
 * blocks after it; `encodeTiles` is this plus the blocks).
 */
export function tilesDirectory(entries: { tx: number; ty: number; length: number }[]): Uint8Array {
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

export interface TileReader {
  tile(tx: number, ty: number): Promise<TileChain[]>;
  /** A tile's compressed block length from the directory (0 when absent), without reading it. */
  bytes(tx: number, ty: number): number;
}

/** The four end-layer pairs, one frozen array each: every chain with the same ends shares one. */
export const SHARED_ENDS: readonly [0 | 1, 0 | 1][] = [
  Object.freeze([0, 0]) as [0, 0],
  Object.freeze([0, 1]) as [0, 1],
  Object.freeze([1, 0]) as [1, 0],
  Object.freeze([1, 1]) as [1, 1],
];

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

// ---------------------------------------------------------------- addresses

const ADDRESS_HEADER = 16; // magic, version, count, directory bytes

/** Fixed key order: an entry's JSON is deterministic. */
export function entryJson(e: AddressEntry): AddressEntry {
  return {
    core: e.core,
    dirp: e.dirp,
    type: e.type,
    dirs: e.dirs,
    side: e.side,
    from: e.from,
    to: e.to,
    imputed: e.imputed,
    zip: e.zip,
    place: e.place,
    cousub: e.cousub,
    tlid: e.tlid,
    tile: [e.tile[0], e.tile[1]],
  };
}

export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * An address shard built one entry at a time: each entry is kept only as its
 * JSON text, filed by core, so a large state (California, 2.8 M entries in
 * 2006) never holds its entries as objects. `finish` gives the same bytes as
 * `encodeAddressShard` over the same entries in any order.
 */
export class AddressShardBuilder {
  #byCore = new Map<string, string[]>();
  #count = 0;

  add(e: AddressEntry): void {
    const j = JSON.stringify(entryJson(e));
    const list = this.#byCore.get(e.core);
    if (list) list.push(j);
    else this.#byCore.set(e.core, [j]);
    this.#count++;
  }

  /** How many entries were added. */
  get count(): number {
    return this.#count;
  }

  /** The shard's bytes; the builder is empty afterwards. */
  finish(gzip: Gzip): Uint8Array {
    const byCore = this.#byCore;
    this.#byCore = new Map();
    this.#count = 0;
    const cores = [...byCore.keys()].sort(cmp);
    const names = cores.map((c) => utf8.encode(c));
    for (const [i, n] of names.entries())
      if (n.length > 65535) throw new Error(`address shard: core too long: ${String(cores[i])}`);
    // Each core's texts are let go as soon as its block is compressed.
    const blocks = cores.map((c) => {
      const block = gzip(
        utf8.encode(`[${must(byCore.get(c), "byCore.get(c)").sort(cmp).join(",")}]`),
      );
      byCore.delete(c);
      return block;
    });
    let dirBytes = 0;
    for (const n of names) dirBytes += 2 + n.length + 12;
    let size = ADDRESS_HEADER + dirBytes;
    for (const b of blocks) size += b.length;
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    writeHeader(view, ADDRESS_MAGIC);
    view.setUint32(8, cores.length, true);
    view.setUint32(12, dirBytes, true);
    let d = ADDRESS_HEADER;
    let off = ADDRESS_HEADER + dirBytes;
    names.forEach((n, i) => {
      view.setUint16(d, n.length, true);
      out.set(n, d + 2);
      d += 2 + n.length;
      view.setBigUint64(d, BigInt(off), true);
      view.setUint32(d + 8, atIndex(blocks, i).length, true);
      d += 12;
      out.set(atIndex(blocks, i), off);
      off += atIndex(blocks, i).length;
    });
    return out;
  }
}

export function encodeAddressShard(entries: AddressEntry[], gzip: Gzip): Uint8Array {
  const b = new AddressShardBuilder();
  for (const e of entries) b.add(e);
  return b.finish(gzip);
}

export interface AddressShard {
  lookup(core: string): Promise<AddressEntry[]>;
  /**
   * Every street core the shard indexes, sorted. The v1 shard keeps them in
   * its directory; the v3 shard (address3.ts) does not, and its `cores()`
   * throws rather than answer from a partial list.
   */
  cores(): string[];
}

/** Reads a shard's directory once; each core is one Blob slice. */
export async function addressShardReader(blob: Blob): Promise<AddressShard> {
  const head = new DataView(await blob.slice(0, ADDRESS_HEADER).arrayBuffer());
  checkHeader(head, ADDRESS_MAGIC, "address shard");
  if (head.byteLength < ADDRESS_HEADER) throw new Error("address shard: truncated");
  const count = head.getUint32(8, true);
  const dirBytes = head.getUint32(12, true);
  const dir = new Uint8Array(
    await blob.slice(ADDRESS_HEADER, ADDRESS_HEADER + dirBytes).arrayBuffer(),
  );
  if (dir.length !== dirBytes) throw new Error("address shard: truncated directory");
  const view = new DataView(dir.buffer);
  const cores: string[] = [];
  const offsets: number[] = [];
  const lengths: number[] = [];
  let d = 0;
  for (let i = 0; i < count; i++) {
    if (d + 2 > dirBytes)
      throw new Error(`address shard: directory ends inside entry ${String(i)}`);
    const len = view.getUint16(d, true);
    if (d + 2 + len + 12 > dirBytes)
      throw new Error(`address shard: directory ends inside entry ${String(i)}`);
    cores.push(fromUtf8.decode(dir.subarray(d + 2, d + 2 + len)));
    d += 2 + len;
    offsets.push(Number(view.getBigUint64(d, true)));
    lengths.push(view.getUint32(d + 8, true));
    d += 12;
  }
  if (d !== dirBytes)
    throw new Error(`address shard: ${String(dirBytes - d)} bytes left in the directory`);
  return {
    cores: () => [...cores],
    async lookup(core) {
      let lo = 0;
      let hi = count - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const c = cmp(atIndex(cores, mid), core);
        if (c === 0) {
          const off = atIndex(offsets, mid);
          const len = atIndex(lengths, mid);
          if (off < ADDRESS_HEADER + dirBytes || off + len > blob.size)
            throw new Error(
              `address shard: ${core} block ${String(off)}+${String(len)} outside ${String(blob.size)} bytes`,
            );
          return JSON.parse(await inflate(blob.slice(off, off + len))) as AddressEntry[];
        }
        if (c < 0) lo = mid + 1;
        else hi = mid - 1;
      }
      return [];
    },
  };
}
