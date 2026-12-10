// streets.ts — the `streets.bin` street store ("ATS1"): its encoders and the
// reader the map and the router draw from.
//
// File layout (all integers little-endian):
//   - a 52-byte header: the 12-byte v3 street header, then u32 tileMicro
//     (50,000), u32 bucketTiles (10), u32 q (20), u64 dirOffset, u32 dirLen,
//     u64 bucketsOffset, u32 bucketsLen, u32 visitorsLen (the visitors section
//     follows the bucket table);
//   - one deflated geometry block per tile, in directory (Hilbert) order;
//   - one deflated names block per 0.5° bucket, in bucket-table order, the
//     first starting where the last geometry block ends;
//   - the deflated directory, bucket table and visitors.
//
// A tile's geometry block holds five length-prefixed columns:
//   nodes  each new node's (dx, dy) in q-cells from the last new node, the
//          first from the tile's origin cell; nodes are keyed by (cell, layer)
//   refs   each chain's start then end: 0 = a new node, k = the k-th most
//          recent node (1 = the newest)
//   class  per chain, classIdx × 4 + end0 + 2·end1
//   npts   per chain, the interior point count
//   pts    the interior points, each a (dx, dy) in q-cells from the point
//          before it (the first from the start node)
// Chains are in `orderTileChains` order; chain id = chainId(tile, i).
//
// A bucket's names block: the sorted `dirp|name|type|dirs` table, the sorted
// FIPS list, then per tile (its bucket's tiles in directory order) and per
// chain: alts × 2 + (primary ? 1 : 0), the name ids (primary first), and the
// state index (0 = none, else 1 + its place in the list).
//
// Encoders take a `Deflate`; the reader inflates with DecompressionStream.
// Decoded geometry is not cached here (callers cache); a bucket's names are,
// in a small LRU (`NAMES_CACHE_BUCKETS`), since every tile of the bucket
// shares one names block. Loads headless.

import { atIndex, must } from "../must.ts";
import type { TigerClass } from "./classes.ts";
import {
  ByteReader,
  ByteWriter,
  type Deflate,
  hilbertIndex,
  onHilbertGrid,
  inflateNamed,
  readRange,
  mortonKey,
  readStreetHeader,
  splitChainId,
  writeStreetHeader,
} from "./codec.ts";
import type { Feature } from "./names.ts";
import { BUCKET_TILES, STREET_TILE_MICRO } from "./street-grid.ts";
import { promiseLru } from "./promise-lru.ts";
import { cellMicro, quantCell, STREET_Q } from "./street-length.ts";

export const STREETS_MAGIC = "ATS1";
export const STREETS_FILE = "streets.bin";
export { BUCKET_TILES, STREET_TILE_MICRO } from "./street-grid.ts";
export const STREETS_HEADER_BYTES = 52;
/** Buckets whose decoded names `openStreetStore` keeps, most recently used last. */
export const NAMES_CACHE_BUCKETS = 8;
/**
 * And at most this many (estimated) bytes of them. CT 1992's densest bucket
 * (-146,83, 45,382 chains) estimates 4.8 MB (its heap measured about 5.7 MB
 * with the store), so this holds all eight of a dense city's buckets; a run
 * of denser national buckets is cut short (Wyoming's densest estimates
 * 0.9 MB). A 16 MB bound held three and slowed CT directions' p95 by 20 ms
 * (stitch-timing, seed 2: buckets decoded again). With the geometry
 * cache's 16 MB (street-routing.ts) the two stay under ~56 MB.
 */
export const NAMES_CACHE_BYTES = 40_000_000;
/** Most chains a tile may hold (chain ids pack the index in 16 bits). */
export const MAX_TILE_CHAINS = 65_536;

const CELLS_PER_TILE = STREET_TILE_MICRO / STREET_Q;
const MORTON_MAX = 4095;

/** One row of the per-disc class table: CFCC and its effective routing class (null: drawn only). */
export type StreetClass = readonly [cfcc: string, cls: TigerClass | null];

/** A chain as the builder hands it in. */
export interface StreetChain {
  /** Final µdeg cell centres, start to end. */
  pts: [number, number][];
  classIdx: number;
  ends: [0 | 1, 0 | 1];
  primary: Feature | null;
  alts: Feature[];
  /** FIPS; "" when the two sides differ, or for drawn-only chains. */
  state: string;
  tlid: number;
}

export interface StreetDirEntry {
  tx: number;
  ty: number;
  offset: number;
  length: number;
  chains: number;
  reachE: 0 | 1 | 2 | 3;
  reachN: 0 | 1 | 2 | 3;
}

export interface TileGeometry {
  index: number;
  /** µdeg lon,lat interleaved, every chain's points end to end. */
  coords: Int32Array;
  /** Chain i's points are point indices starts[i] .. starts[i + 1] − 1 (coords × 2). */
  starts: Uint32Array;
  classIdx: Uint8Array;
  /** end0 + 2·end1. */
  ends: Uint8Array;
}

/**
 * One decoded names block: every tile of the bucket carries the same object
 * while the store keeps the block decoded, so a reader can hang per-bucket
 * work off it (a WeakMap) and let it go when the block leaves the cache.
 */
export interface NamesBucket {
  /** The block, as errors name it ("streets.bin bucket bx,by names"). */
  readonly key: string;
}

export interface TileNames {
  /** The decoded block this tile's names came from (shared by the bucket's tiles). */
  bucket: NamesBucket;
  primary: (Feature | null)[];
  alts: Feature[][];
  /** FIPS per chain, "" for none. */
  state: string[];
}

export interface StreetStore {
  readonly tiles: number;
  readonly classes: readonly StreetClass[];
  entry(index: number): StreetDirEntry;
  /** The directory index of tile (tx, ty), −1 when absent. */
  find(tx: number, ty: number): number;
  /** The home tile of a chain id. */
  homeTile(id: number): [number, number];
  /** Chain ids from other tiles that reach into this one. */
  visitors(index: number): number[];
  geometry(index: number): Promise<TileGeometry>;
  /**
   * Tiles from..to inclusive, read with one Blob slice. With `only`, the
   * tiles it refuses (the gaps `coalesceRuns` joined in) are not inflated or
   * decoded, and left out of the result.
   */
  geometryRun(from: number, to: number, only?: (index: number) => boolean): Promise<TileGeometry[]>;
  /** A tile's names. Shared with every later call (cached per bucket): do not change them. */
  names(index: number): Promise<TileNames>;
}

// ---------------------------------------------------------------- helpers

function cellOf(micro: number, what: string): number {
  const c = quantCell(micro);
  if (!Number.isSafeInteger(micro) || cellMicro(c) !== micro)
    throw new RangeError(`${what}: ${String(micro)} µdeg is not a q-cell centre`);
  return c;
}

function tileName(tx: number, ty: number): string {
  return `tile ${String(tx)},${String(ty)}`;
}

function cmpNum(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Code-unit order (never locale). */
function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortKey(c: StreetChain, ox: number, oy: number, tile: string): number {
  const p = c.pts[0];
  if (!p) throw new RangeError(`${STREETS_FILE} ${tile}: a chain has no points`);
  const dx = cellOf(p[0], tile) - ox;
  const dy = cellOf(p[1], tile) - oy;
  if (dx < 0 || dy < 0)
    throw new RangeError(
      `${STREETS_FILE} ${tile}: chain ${String(c.tlid)} starts west or south of its home tile`,
    );
  // A chain's home is its bbox's south-west tile, so its start may lie
  // several tiles east or north; past ~1.6 tiles the key saturates and
  // TLID (then the points) orders such chains.
  return mortonKey(Math.min(dx, MORTON_MAX), Math.min(dy, MORTON_MAX));
}

function cmpPts(a: [number, number][], b: [number, number][]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const p = atIndex(a, i);
    const q = atIndex(b, i);
    const d = cmpNum(p[0], q[0]) || cmpNum(p[1], q[1]);
    if (d) return d;
  }
  return cmpNum(a.length, b.length);
}

/** A tile's chains in store order: Morton key of the start cell relative to the tile origin, then TLID. */
export function orderTileChains(chains: StreetChain[], tx: number, ty: number): StreetChain[] {
  const tile = tileName(tx, ty);
  const ox = tx * CELLS_PER_TILE;
  const oy = ty * CELLS_PER_TILE;
  const keyed = chains.map((c) => ({ c, k: sortKey(c, ox, oy, tile) }));
  keyed.sort(
    (a, b) =>
      cmpNum(a.k, b.k) ||
      cmpNum(a.c.tlid, b.c.tlid) ||
      cmpPts(a.c.pts, b.c.pts) ||
      cmpNum(a.c.classIdx, b.c.classIdx) ||
      cmpNum(a.c.ends[0] + 2 * a.c.ends[1], b.c.ends[0] + 2 * b.c.ends[1]),
  );
  return keyed.map((k) => k.c);
}

function column(w: ByteWriter, col: ByteWriter): void {
  const b = col.finish();
  w.uvarint(b.length).bytes(b);
}

// ---------------------------------------------------------------- geometry

/**
 * A tile's geometry block, deflated. `chains` must already be in
 * `orderTileChains(chains, tx, ty)` order (the names block relies on the same
 * order); anything else throws.
 */
export function encodeTileGeometry(
  tx: number,
  ty: number,
  chains: StreetChain[],
  deflate: Deflate,
): Uint8Array {
  const tile = tileName(tx, ty);
  if (chains.length >= MAX_TILE_CHAINS)
    throw new RangeError(
      `${STREETS_FILE} ${tile}: ${String(chains.length)} chains (the limit is ${String(MAX_TILE_CHAINS - 1)})`,
    );
  const ordered = orderTileChains(chains, tx, ty);
  for (let i = 0; i < chains.length; i++)
    if (ordered[i] !== chains[i])
      throw new Error(`${STREETS_FILE} ${tile}: chains are not in orderTileChains order`);

  const nodes = new ByteWriter();
  const refs = new ByteWriter();
  const cls = new ByteWriter();
  const npts = new ByteWriter();
  const pts = new ByteWriter();
  const table = new Map<string, number>();
  let count = 0;
  let lx = tx * CELLS_PER_TILE;
  let ly = ty * CELLS_PER_TILE;
  const node = (cx: number, cy: number, layer: number): void => {
    const key = `${String(cx)},${String(cy)},${String(layer)}`;
    const at = table.get(key);
    if (at !== undefined) {
      refs.uvarint(count - at);
      return;
    }
    refs.uvarint(0);
    nodes.svarint(cx - lx).svarint(cy - ly);
    lx = cx;
    ly = cy;
    table.set(key, count++);
  };
  for (const c of chains) {
    if (c.pts.length < 2)
      throw new RangeError(`${STREETS_FILE} ${tile}: chain ${String(c.tlid)} has under 2 points`);
    if (!Number.isInteger(c.classIdx) || c.classIdx < 0 || c.classIdx > 255)
      throw new RangeError(
        `${STREETS_FILE} ${tile}: class index ${String(c.classIdx)} is not 0..255`,
      );
    const cells = c.pts.map((p): [number, number] => [cellOf(p[0], tile), cellOf(p[1], tile)]);
    const first = atIndex(cells, 0);
    const last = atIndex(cells, cells.length - 1);
    node(first[0], first[1], c.ends[0]);
    node(last[0], last[1], c.ends[1]);
    cls.uvarint(c.classIdx * 4 + c.ends[0] + 2 * c.ends[1]);
    npts.uvarint(cells.length - 2);
    let px = first[0];
    let py = first[1];
    for (let i = 1; i < cells.length - 1; i++) {
      const p = atIndex(cells, i);
      pts.svarint(p[0] - px).svarint(p[1] - py);
      px = p[0];
      py = p[1];
    }
  }
  const out = new ByteWriter();
  column(out, nodes);
  column(out, refs);
  column(out, cls);
  column(out, npts);
  column(out, pts);
  return deflate(out.finish());
}

export function decodeTileGeometry(
  raw: Uint8Array,
  index: number,
  entry: StreetDirEntry,
  classCount: number,
  what: string,
): TileGeometry {
  const r = new ByteReader(raw, what);
  let ptsBytes = 0;
  const col = (name: string): ByteReader => {
    const b = r.bytes(r.uvarint());
    if (name === "pts") ptsBytes = b.length;
    return new ByteReader(b, `${what} ${name}`);
  };
  const nodes = col("nodes");
  const refs = col("refs");
  const cls = col("class");
  const npts = col("npts");
  const pts = col("pts");
  if (!r.done) throw new Error(`${what}: bytes after the columns`);
  const n = entry.chains;
  if (n >= MAX_TILE_CHAINS) throw new Error(`${what}: ${String(n)} chains is over the limit`);
  // An interior point takes at least two bytes of the pts column: refuse a
  // count the column cannot hold before allocating for it (and before a
  // Uint32Array store could wrap it).
  const maxInterior = Math.floor(ptsBytes / 2);
  // The class table is stored in a Uint8Array: an index past 255 must not wrap.
  const classLimit = Math.min(classCount, 256);
  let interior = 0;
  const classIdx = new Uint8Array(n);
  const ends = new Uint8Array(n);
  const counts = new Uint32Array(n);
  const starts = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) {
    const v = cls.uvarint();
    const ci = Math.floor(v / 4);
    if (ci >= classLimit)
      throw new Error(`${what}: class index ${String(ci)} is past the class table`);
    classIdx[i] = ci;
    ends[i] = v % 4;
    const inner = npts.uvarint();
    interior += inner;
    if (interior > maxInterior)
      throw new Error(
        `${what}: ${String(interior)} interior points do not fit the ${String(ptsBytes)}-byte pts column`,
      );
    const k = inner + 2;
    counts[i] = k;
    starts[i + 1] = atIndex(starts, i) + k;
  }
  const coords = new Int32Array(atIndex(starts, n) * 2);
  const nx: number[] = [];
  const ny: number[] = [];
  let lx = entry.tx * CELLS_PER_TILE;
  let ly = entry.ty * CELLS_PER_TILE;
  const node = (): [number, number] => {
    const ref = refs.uvarint();
    if (ref === 0) {
      lx += nodes.svarint();
      ly += nodes.svarint();
      nx.push(lx);
      ny.push(ly);
      return [lx, ly];
    }
    if (ref > nx.length)
      throw new Error(`${what}: back-reference ${String(ref)} past ${String(nx.length)} nodes`);
    return [atIndex(nx, nx.length - ref), atIndex(ny, ny.length - ref)];
  };
  for (let i = 0; i < n; i++) {
    const [sx, sy] = node();
    const [ex, ey] = node();
    let o = atIndex(starts, i) * 2;
    coords[o++] = cellMicro(sx);
    coords[o++] = cellMicro(sy);
    let px = sx;
    let py = sy;
    for (let k = atIndex(counts, i) - 2; k > 0; k--) {
      px += pts.svarint();
      py += pts.svarint();
      coords[o++] = cellMicro(px);
      coords[o++] = cellMicro(py);
    }
    coords[o++] = cellMicro(ex);
    coords[o] = cellMicro(ey);
  }
  for (const [name, c] of [
    ["nodes", nodes],
    ["refs", refs],
    ["class", cls],
    ["npts", npts],
    ["pts", pts],
  ] as const)
    if (!c.done) throw new Error(`${what}: ${name} column has bytes left over`);
  return { index, coords, starts, classIdx, ends };
}

// ---------------------------------------------------------------- names

function featureKey(f: Feature): string {
  for (const v of [f.dirp, f.name, f.type, f.dirs])
    if (v.includes("|")) throw new RangeError(`${STREETS_FILE}: name field "${v}" contains "|"`);
  return `${f.dirp}|${f.name}|${f.type}|${f.dirs}`;
}

const utf8 = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function writeString(w: ByteWriter, s: string): void {
  const b = utf8.encode(s);
  w.uvarint(b.length).bytes(b);
}

function readString(r: ByteReader): string {
  return utf8Decoder.decode(r.bytes(r.uvarint()));
}

/**
 * A bucket's names block, deflated. `tiles` are the bucket's tiles in
 * directory (Hilbert) order, each tile's chains in the order its geometry
 * block was written (`orderTileChains`).
 */
export function encodeBucketNames(tiles: StreetChain[][], deflate: Deflate): Uint8Array {
  const names = new Set<string>();
  const states = new Set<string>();
  for (const t of tiles)
    for (const c of t) {
      if (c.primary) names.add(featureKey(c.primary));
      for (const a of c.alts) names.add(featureKey(a));
      if (c.state !== "") states.add(c.state);
    }
  const nameList = [...names].sort(cmpStr);
  const stateList = [...states].sort(cmpStr);
  const nameId = new Map(nameList.map((n, i) => [n, i]));
  const stateId = new Map(stateList.map((s, i) => [s, i + 1]));
  const w = new ByteWriter();
  w.uvarint(nameList.length);
  for (const n of nameList) writeString(w, n);
  w.uvarint(stateList.length);
  for (const s of stateList) writeString(w, s);
  w.uvarint(tiles.length);
  for (const t of tiles) {
    w.uvarint(t.length);
    for (const c of t) {
      w.uvarint(c.alts.length * 2 + (c.primary ? 1 : 0));
      if (c.primary) w.uvarint(must(nameId.get(featureKey(c.primary)), "name id"));
      for (const a of c.alts) w.uvarint(must(nameId.get(featureKey(a)), "name id"));
      w.uvarint(c.state === "" ? 0 : must(stateId.get(c.state), "state id"));
    }
  }
  return deflate(w.finish());
}

function parseFeature(key: string, what: string): Feature {
  const parts = key.split("|");
  if (parts.length !== 4) throw new Error(`${what}: name "${key}" is not dirp|name|type|dirs`);
  const [dirp, name, type, dirs] = parts as [string, string, string, string];
  return { dirp, name, type, dirs };
}

/**
 * Every tile's names in one bucket's names block, in slot order. `tiles`
 * are the bucket's directory entries in slot order: each tile's chain count
 * is checked against its entry (`what(slot)` names the tile in an error).
 * The features are one object per name id, shared by every chain that
 * carries it: readers must not change them.
 */
export function decodeBucketNames(
  raw: Uint8Array,
  tiles: readonly StreetDirEntry[],
  what: (slot: number) => string,
  bucket: string,
): { tiles: TileNames[]; bytes: number } {
  const r = new ByteReader(raw, bucket);
  const nameCount = r.uvarint();
  const features: Feature[] = [];
  // A rough heap estimate for the cache's byte bound: a feature object and
  // its four strings, then per chain its slots, alternates array and refs.
  let bytes = 0;
  for (let i = 0; i < nameCount; i++) {
    const text = readString(r);
    bytes += 96 + 2 * text.length;
    features.push(parseFeature(text, bucket));
  }
  const stateCount = r.uvarint();
  const states: string[] = [];
  for (let i = 0; i < stateCount; i++) states.push(readString(r));
  const count = r.uvarint();
  if (count !== tiles.length)
    throw new Error(
      `${what(0)}: names block holds ${String(count)} tiles, not ${String(tiles.length)}`,
    );
  const out: TileNames[] = [];
  const shared: NamesBucket = { key: bucket };
  for (let t = 0; t < count; t++) {
    const w = what(t);
    const feat = (): Feature => {
      const id = r.uvarint();
      const f = features[id];
      if (!f) throw new Error(`${w}: name id ${String(id)} is past the table`);
      return f;
    };
    const n = r.uvarint();
    const chains = atIndex(tiles, t).chains;
    if (n !== chains)
      throw new Error(`${w}: names hold ${String(n)} chains, the directory ${String(chains)}`);
    const names: TileNames = { bucket: shared, primary: [], alts: [], state: [] };
    for (let i = 0; i < n; i++) {
      const v = r.uvarint();
      const primary = v % 2 === 1 ? feat() : null;
      const alts: Feature[] = [];
      for (let k = Math.floor(v / 2); k > 0; k--) alts.push(feat());
      const s = r.uvarint();
      if (s > states.length) throw new Error(`${w}: state index ${String(s)} is past the list`);
      names.primary.push(primary);
      names.alts.push(alts);
      names.state.push(s === 0 ? "" : atIndex(states, s - 1));
      bytes += 80 + 8 * alts.length;
    }
    out.push(names);
  }
  if (!r.done) throw new Error(`${what(0)}: trailing bytes after the names block's tiles`);
  return { tiles: out, bytes };
}

// ---------------------------------------------------------------- sections

function reach(v: number, what: string): 0 | 1 | 2 | 3 {
  if (v !== 0 && v !== 1 && v !== 2 && v !== 3)
    throw new RangeError(`${what}: reach ${String(v)} is not 0..3`);
  return v;
}

/** The directory section, deflated. Entries must be in strictly increasing Hilbert order. */
export function encodeStreetDirectory(entries: StreetDirEntry[], deflate: Deflate): Uint8Array {
  const w = new ByteWriter().uvarint(entries.length);
  let ptx = 0;
  let pty = 0;
  let pend = 0;
  let ph = -1;
  for (const e of entries) {
    const tile = `${STREETS_FILE} ${tileName(e.tx, e.ty)}`;
    const h = hilbertIndex(e.tx, e.ty);
    if (h <= ph) throw new Error(`${tile}: directory is not in Hilbert order`);
    ph = h;
    if (e.offset < pend) throw new Error(`${tile}: block overlaps the one before`);
    if (e.chains >= MAX_TILE_CHAINS)
      throw new RangeError(`${tile}: ${String(e.chains)} chains is over the limit`);
    w.svarint(e.tx - ptx)
      .svarint(e.ty - pty)
      .uvarint(e.offset - pend)
      .uvarint(e.length)
      .uvarint(e.chains)
      .u8(reach(e.reachE, tile) + 4 * reach(e.reachN, tile));
    ptx = e.tx;
    pty = e.ty;
    pend = e.offset + e.length;
  }
  return deflate(w.finish());
}

export function decodeStreetDirectory(raw: Uint8Array): StreetDirEntry[] {
  const r = new ByteReader(raw, `${STREETS_FILE} directory`);
  const n = r.uvarint();
  const out: StreetDirEntry[] = [];
  let tx = 0;
  let ty = 0;
  let end = 0;
  for (let i = 0; i < n; i++) {
    tx += r.svarint();
    ty += r.svarint();
    const offset = end + r.uvarint();
    const length = r.uvarint();
    const chains = r.uvarint();
    const rb = r.u8();
    const what = `${STREETS_FILE} ${tileName(tx, ty)}`;
    if (chains >= MAX_TILE_CHAINS)
      throw new Error(`${what}: ${String(chains)} chains is over the limit`);
    out.push({
      tx,
      ty,
      offset,
      length,
      chains,
      reachE: reach(rb % 4, what),
      reachN: reach(Math.floor(rb / 4), what),
    });
    end = offset + length;
  }
  if (!r.done) throw new Error(`${STREETS_FILE} directory: bytes after ${String(n)} entries`);
  return out;
}

/** The bucket table, deflated: each names block's bucket and length, in file order. */
export function encodeBucketTable(
  rows: { bx: number; by: number; length: number }[],
  deflate: Deflate,
): Uint8Array {
  const w = new ByteWriter().uvarint(rows.length);
  let pbx = 0;
  let pby = 0;
  const seen = new Set<string>();
  for (const b of rows) {
    const key = `${String(b.bx)},${String(b.by)}`;
    if (seen.has(key))
      throw new Error(`${STREETS_FILE} bucket table: bucket ${key} is listed twice`);
    seen.add(key);
    w.svarint(b.bx - pbx)
      .svarint(b.by - pby)
      .uvarint(b.length);
    pbx = b.bx;
    pby = b.by;
  }
  return deflate(w.finish());
}

export function decodeBucketTable(raw: Uint8Array): { bx: number; by: number; length: number }[] {
  const r = new ByteReader(raw, `${STREETS_FILE} bucket table`);
  const n = r.uvarint();
  const out: { bx: number; by: number; length: number }[] = [];
  const seen = new Set<string>();
  let bx = 0;
  let by = 0;
  for (let i = 0; i < n; i++) {
    bx += r.svarint();
    by += r.svarint();
    const key = `${String(bx)},${String(by)}`;
    if (seen.has(key))
      throw new Error(`${STREETS_FILE} bucket table: bucket ${key} is listed twice`);
    seen.add(key);
    out.push({ bx, by, length: r.uvarint() });
  }
  if (!r.done) throw new Error(`${STREETS_FILE} bucket table: bytes after ${String(n)} rows`);
  return out;
}

/** The visitors section, deflated: per visited tile index, the chain ids that reach it. */
export function encodeVisitors(byTile: Map<number, number[]>, deflate: Deflate): Uint8Array {
  const keys = [...byTile.keys()].filter((k) => (byTile.get(k) ?? []).length > 0).sort(cmpNum);
  const w = new ByteWriter().uvarint(keys.length);
  let pk = 0;
  for (const k of keys) {
    const ids = [...new Set(must(byTile.get(k), "visitors"))].sort(cmpNum);
    w.uvarint(k - pk).uvarint(ids.length);
    pk = k;
    let pid = 0;
    for (const id of ids) {
      w.uvarint(id - pid);
      pid = id;
    }
  }
  return deflate(w.finish());
}

export function decodeVisitors(raw: Uint8Array): Map<number, number[]> {
  const r = new ByteReader(raw, `${STREETS_FILE} visitors`);
  const n = r.uvarint();
  const out = new Map<number, number[]>();
  let k = 0;
  for (let i = 0; i < n; i++) {
    k += r.uvarint();
    const m = r.uvarint();
    const ids: number[] = [];
    let id = 0;
    for (let j = 0; j < m; j++) {
      id += r.uvarint();
      ids.push(id);
    }
    out.set(k, ids);
  }
  if (!r.done) throw new Error(`${STREETS_FILE} visitors: bytes after ${String(n)} tiles`);
  return out;
}

/** The 0.5° bucket (names block) a tile belongs to. */
export function bucketOf(tx: number, ty: number): [number, number] {
  return [Math.floor(tx / BUCKET_TILES), Math.floor(ty / BUCKET_TILES)];
}

export function writeU64(v: DataView, at: number, n: number): void {
  v.setUint32(at, n % 2 ** 32, true);
  v.setUint32(at + 4, Math.floor(n / 2 ** 32), true);
}

export function readU64(v: DataView, at: number): number {
  return v.getUint32(at, true) + v.getUint32(at + 4, true) * 2 ** 32;
}

/**
 * The 52-byte header of a file whose directory starts at `dirOffset` (the
 * end of the last names block), followed by the bucket table and visitors.
 */
export function encodeStreetsHeader(
  dirOffset: number,
  dirLen: number,
  bucketsLen: number,
  visitorsLen: number,
): Uint8Array {
  const head = new Uint8Array(STREETS_HEADER_BYTES);
  head.set(writeStreetHeader(STREETS_MAGIC));
  const v = new DataView(head.buffer);
  v.setUint32(12, STREET_TILE_MICRO, true);
  v.setUint32(16, BUCKET_TILES, true);
  v.setUint32(20, STREET_Q, true);
  writeU64(v, 24, dirOffset);
  v.setUint32(32, dirLen, true);
  writeU64(v, 36, dirOffset + dirLen);
  v.setUint32(44, bucketsLen, true);
  v.setUint32(48, visitorsLen, true);
  return head;
}

/**
 * The whole file in memory (tests, `memoryStreetDisc`). Tiles must be in
 * Hilbert order (their position is the tile index chain ids and `visitors`
 * use), buckets in the order their names blocks are to be written.
 */
export function encodeStreetsFile(
  tiles: {
    tx: number;
    ty: number;
    block: Uint8Array;
    chains: number;
    reachE: number;
    reachN: number;
  }[],
  buckets: { bx: number; by: number; block: Uint8Array }[],
  visitors: Map<number, number[]>,
  deflate: Deflate,
): Uint8Array {
  let at = STREETS_HEADER_BYTES;
  const entries: StreetDirEntry[] = tiles.map((t) => {
    const what = `${STREETS_FILE} ${tileName(t.tx, t.ty)}`;
    const e: StreetDirEntry = {
      tx: t.tx,
      ty: t.ty,
      offset: at,
      length: t.block.length,
      chains: t.chains,
      reachE: reach(t.reachE, what),
      reachN: reach(t.reachN, what),
    };
    at += t.block.length;
    return e;
  });
  const dir = encodeStreetDirectory(entries, deflate);
  const table = encodeBucketTable(
    buckets.map((b) => ({ bx: b.bx, by: b.by, length: b.block.length })),
    deflate,
  );
  const vis = encodeVisitors(visitors, deflate);
  for (const b of buckets) at += b.block.length;
  const head = encodeStreetsHeader(at, dir.length, table.length, vis.length);

  const w = new ByteWriter().bytes(head);
  for (const t of tiles) w.bytes(t.block);
  for (const b of buckets) w.bytes(b.block);
  return w.bytes(dir).bytes(table).bytes(vis).finish();
}

// ---------------------------------------------------------------- reader

/** Sorted indices → inclusive [from, to] runs, joining runs at most `maxGapTiles` missing tiles apart. */
export function coalesceRuns(indices: number[], maxGapTiles: number): [number, number][] {
  const sorted = [...new Set(indices)].sort(cmpNum);
  const out: [number, number][] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i - last[1] - 1 <= maxGapTiles) last[1] = i;
    else out.push([i, i]);
  }
  return out;
}

/** Open a `streets.bin`: reads the header and the three sections once. */
export async function openStreetStore(
  blob: Blob,
  classes: readonly StreetClass[],
): Promise<StreetStore> {
  const F = STREETS_FILE;
  const head = await readRange(blob, 0, Math.min(STREETS_HEADER_BYTES, blob.size), F);
  if (head.length < STREETS_HEADER_BYTES) throw new Error(`${F}: truncated header`);
  readStreetHeader(head, STREETS_MAGIC, F);
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const fixed: [string, number, number][] = [
    ["tileMicro", v.getUint32(12, true), STREET_TILE_MICRO],
    ["bucketTiles", v.getUint32(16, true), BUCKET_TILES],
    ["q", v.getUint32(20, true), STREET_Q],
  ];
  for (const [name, got, want] of fixed)
    if (got !== want) throw new Error(`${F}: ${name} ${String(got)} is not ${String(want)}`);
  const dirOffset = readU64(v, 24);
  const dirLen = v.getUint32(32, true);
  const bucketsOffset = readU64(v, 36);
  const bucketsLen = v.getUint32(44, true);
  const visitorsLen = v.getUint32(48, true);

  const dirRaw = await readRange(blob, dirOffset, dirLen, `${F} directory`);
  const tableRaw = await readRange(blob, bucketsOffset, bucketsLen, `${F} bucket table`);
  const visRaw = await readRange(blob, bucketsOffset + bucketsLen, visitorsLen, `${F} visitors`);
  const entries = decodeStreetDirectory(await inflateNamed(dirRaw, `${F} directory`));
  const table = decodeBucketTable(await inflateNamed(tableRaw, `${F} bucket table`));
  const visitorMap = decodeVisitors(await inflateNamed(visRaw, `${F} visitors`));

  const hilbert = new Float64Array(entries.length);
  let geomEnd = STREETS_HEADER_BYTES;
  entries.forEach((e, i) => {
    const what = `${F} ${tileName(e.tx, e.ty)}`;
    const h = hilbertIndex(e.tx, e.ty);
    if (i > 0 && h <= atIndex(hilbert, i - 1))
      throw new Error(`${what}: directory is not in Hilbert order`);
    hilbert[i] = h;
    if (e.offset < geomEnd) throw new Error(`${what}: block overlaps the one before`);
    if (e.offset + e.length > dirOffset || e.offset + e.length > blob.size)
      throw new Error(
        `${what}: block ${String(e.offset)}..${String(e.offset + e.length)} is past the end (${String(Math.min(dirOffset, blob.size))} bytes)`,
      );
    geomEnd = e.offset + e.length;
  });

  // A chain id names its home tile and its index there: both must exist.
  const chainHome = (id: number, what: string): StreetDirEntry => {
    if (!Number.isSafeInteger(id) || id < 0)
      throw new Error(`${what}: chain id ${String(id)} is not a chain id`);
    const [t, i] = splitChainId(id);
    const e = entries[t];
    if (!e)
      throw new Error(
        `${what}: chain id ${String(id)} names tile ${String(t)} of ${String(entries.length)}`,
      );
    if (i >= e.chains)
      throw new Error(
        `${what}: chain id ${String(id)} names chain ${String(i)} of ${String(e.chains)} in ${tileName(e.tx, e.ty)}`,
      );
    return e;
  };
  for (const [k, ids] of visitorMap) {
    const v = entries[k];
    if (!v)
      throw new Error(
        `${F} visitors: tile index ${String(k)} is past ${String(entries.length)} tiles`,
      );
    for (const id of ids) chainHome(id, `${F} visitors of ${tileName(v.tx, v.ty)}`);
  }

  // Names blocks: cumulative from the last geometry block's end.
  const bucketAt = new Map<string, { offset: number; length: number; tiles: number[] }>();
  let at = geomEnd;
  for (const b of table) {
    bucketAt.set(`${String(b.bx)},${String(b.by)}`, { offset: at, length: b.length, tiles: [] });
    at += b.length;
  }
  if (at !== dirOffset)
    throw new Error(
      `${F}: names blocks end at ${String(at)}, not the directory offset ${String(dirOffset)}`,
    );
  const slotOf = new Int32Array(entries.length).fill(-1);
  entries.forEach((e, i) => {
    const [bx, by] = bucketOf(e.tx, e.ty);
    const b = bucketAt.get(`${String(bx)},${String(by)}`);
    if (b) {
      slotOf[i] = b.tiles.length;
      b.tiles.push(i);
    }
  });

  const entry = (index: number): StreetDirEntry => {
    const e = entries[index];
    if (!e) throw new RangeError(`${F}: tile index ${String(index)} is out of range`);
    return e;
  };
  const tileWhat = (e: StreetDirEntry): string => `${F} ${tileName(e.tx, e.ty)}`;
  const decode = async (index: number, block: Uint8Array): Promise<TileGeometry> => {
    const e = entry(index);
    const what = tileWhat(e);
    const raw = await inflateNamed(block, what);
    try {
      return decodeTileGeometry(raw, index, e, classes.length, what);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(msg.startsWith(what) ? msg : `${what}: ${msg}`, { cause: err });
    }
  };

  // Inflated names blocks, most recently used last: every tile of a bucket
  // shares one block, so a window's tiles read and decode it once.
  const namesCache = promiseLru<string, { tiles: TileNames[]; bytes: number }>({
    count: NAMES_CACHE_BUCKETS,
    bytes: NAMES_CACHE_BYTES,
    sizeOf: (v) => v.bytes,
  });

  return {
    tiles: entries.length,
    classes,
    entry,
    find(tx, ty) {
      if (!onHilbertGrid(tx, ty)) return -1;
      const h = hilbertIndex(tx, ty);
      let lo = 0;
      let hi = entries.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const m = atIndex(hilbert, mid);
        if (m === h) return mid;
        if (m < h) lo = mid + 1;
        else hi = mid - 1;
      }
      return -1;
    },
    homeTile(id) {
      const e = chainHome(id, F);
      return [e.tx, e.ty];
    },
    visitors(index) {
      entry(index);
      return [...(visitorMap.get(index) ?? [])];
    },
    async geometry(index) {
      const e = entry(index);
      return decode(index, await readRange(blob, e.offset, e.length, tileWhat(e)));
    },
    async geometryRun(from, to, only) {
      if (to < from) return [];
      const a = entry(from);
      const z = entry(to);
      const base = a.offset;
      const all = await readRange(
        blob,
        base,
        z.offset + z.length - base,
        `${F} tiles ${String(from)}..${String(to)}`,
      );
      const out: Promise<TileGeometry>[] = [];
      for (let i = from; i <= to; i++) {
        if (only && !only(i)) continue;
        const e = entry(i);
        out.push(decode(i, all.subarray(e.offset - base, e.offset - base + e.length)));
      }
      return Promise.all(out);
    },
    async names(index) {
      const e = entry(index);
      const [bx, by] = bucketOf(e.tx, e.ty);
      const key = `${String(bx)},${String(by)}`;
      const b = bucketAt.get(key);
      if (!b) throw new Error(`${tileWhat(e)}: no names block for bucket ${key}`);
      const what = (slot: number): string => `${tileWhat(entry(atIndex(b.tiles, slot)))} names`;
      const bucket = `${F} bucket ${key} names`;
      const p = namesCache.get(key, async () => {
        const raw = await inflateNamed(await readRange(blob, b.offset, b.length, bucket), bucket);
        return decodeBucketNames(
          raw,
          b.tiles.map((i) => entry(i)),
          what,
          bucket,
        );
      });
      return atIndex((await p).tiles, atIndex(slotOf, index));
    },
  };
}
