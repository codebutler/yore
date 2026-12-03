// apps/atlas/tiger/format.ts
// The routing model a TIGER edition is planned on (TigerGraph, TileChain,
// the tile grid, centimetre lengths, the line codec), and the Find and
// address records. Pure and headless.
//
// A street-format disc stores its graph as graph.bin v3 (graph3.ts), its
// chains in streets.bin (streets.ts) and its addresses as v3 shards
// (address3.ts). The router's test fixture encodes the same model with
// codecs of its own (scripts/atlas/tiger/routing-codecs.ts). Routing
// distances are integer centimetres (`chainCm`), so the graph and the local
// tiles cost a road identically, and an unnamed road's identity decodes as
// `NO_IDENTITY`. places.json.gz (`PlacesFile`) and find/highways.json.gz
// (`HighwayRow[]`) are plain gzipped JSON; readers inflate with
// DecompressionStream.

import { atIndex } from "../must.ts";
import { haversineMeters, type RouteKind } from "../network.ts";
import type { TigerClass } from "./classes.ts";
import type { TopoChain } from "./topology.ts";

// 2: distances are integer centimetres (graph `edgeCm`, tile `TileChain.cm`);
//    a line carries its point count.
export const FORMAT_VERSION = 2;
const GEOM_MAGIC = "ATGG";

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
  /** Optional per-edge travel mask: bit 0 permits A → B, bit 1 permits B → A. */
  directions?: Uint8Array;
  roads: GraphRoad[];
}

/** A graph with no nodes or edges: a street disc with no routing (the 1980 DIME disc) opens on it. */
export function emptyGraph(): TigerGraph {
  return {
    nodeLon: new Int32Array(0),
    nodeLat: new Int32Array(0),
    nodeLayer: new Uint8Array(0),
    first: new Uint32Array(1),
    adjEdge: new Uint32Array(0),
    edgeA: new Uint32Array(0),
    edgeB: new Uint32Array(0),
    edgeCm: new Uint32Array(0),
    edgeRoad: new Uint32Array(0),
    geomOffset: new Float64Array(1),
    tlidFirst: new Uint32Array(1),
    tlids: new Float64Array(0),
    memberReversed: new Uint8Array(0),
    roads: [],
  };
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
  /**
   * The ZIP codes the post office files under this name, on a disc whose
   * ranges name no town (1994: ABI's city table, scripts/atlas/tiger94/
   * ctyst.ts). An address in one of them matches this name. Absent on
   * discs whose ranges carry place and county subdivision codes.
   */
  zips?: string[];
  /** A postal name chosen for Find and itinerary labels by the disc builder. */
  postalTown?: true;
}

/**
 * places.json.gz. `counties` maps a 5-digit county FIPS (state + county) to
 * its name without "County"/"Parish"; `zips` maps a ZIP code to its state FIPS.
 */
export interface PlacesFile {
  localities: Locality[];
  counties: Record<string, string>;
  zips: Record<string, string>;
  /** Additional regional shards containing the same postcode. */
  postcodeDistricts?: Record<string, string[]>;
  /**
   * The disc's RT7 point landmarks, drawn from `PLACE_MINZOOM`: degrees to
   * 6 decimals, sorted by lon, lat, name.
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

/** Writes a binary file's 8-byte header: `magic`, then `FORMAT_VERSION`. */
export function writeHeader(view: DataView, magic: string): void {
  for (let i = 0; i < 4; i++) view.setUint8(i, magic.charCodeAt(i));
  view.setUint32(4, FORMAT_VERSION, true);
}

/** A gzipped Blob as text (the browser's DecompressionStream; Bun has it too). */
export async function inflate(blob: Blob): Promise<string> {
  const stream = blob.stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

// ---------------------------------------------------------------- graph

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

// ---------------------------------------------------------------- addresses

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

/** A shard's dictionaries: the ids `AddressShard.walk` hands out index them. */
export interface AddressDictionaries {
  zips: string[];
  /** [place, cousub] codes. */
  places: [string, string][];
  /** [dirp, type, dirs]. */
  variants: [string, string, string][];
  /** Every core, sorted by `cmp`. */
  cores: string[];
}

export interface AddressShard {
  lookup(core: string): Promise<AddressEntry[]>;
  /** Every street core the shard indexes, sorted (address3.ts keeps them in a section of its own). */
  cores(): string[];
  /** Every entry of the shard, block by block, unsorted (a whole-shard pass: the businesses build's ZIP centroids). */
  scan?(fn: (e: AddressEntry) => void): Promise<void>;
  /** The dictionaries, held (not copied): never change them. */
  dictionaries?(): AddressDictionaries;
  /** Lets the core strings go until `cores()` or `dictionaries().cores` asks again. */
  releaseCores?(): void;
  /** Cores starting with `prefix` (equal to it when `exact`), at most `limit`, without holding the list's strings. */
  coresStarting?(prefix: string, exact: boolean, limit: number): string[];
  /**
   * Every range of the shard as numbers, in core order (`core` indexes
   * `dictionaries().cores`; `variant`, `zip` and `place` their lists): a
   * whole-shard pass that makes no objects (address-suggest.ts's street index).
   */
  walk?(
    fn: (
      core: number,
      chain: number,
      variant: number,
      from: number,
      to: number,
      zip: number,
      place: number,
    ) => void,
  ): Promise<void>;
}
