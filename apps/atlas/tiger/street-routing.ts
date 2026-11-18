// apps/atlas/tiger/street-routing.ts
// Routing on a street-format disc's store (streets.bin): the same
// `TileReader` contract local.bin gives (tile(tx, ty) is every routable
// chain whose bbox touches the tile), and each graph edge's line stitched
// from its member chains' points (spec "Routing", ruling 5).
//
// A chain is stored once, in its home tile (its bbox's south-west tile).
// The chains that touch a tile are therefore its own, those of its W, S and
// SW neighbours whose reach covers it (`reachE`/`reachN` ≥ 1), and its
// visitors (chains homed two or more tiles away). A tile may be absent from
// the directory and still hold neighbours' chains, so the neighbours are
// read whatever `find` says.
//
// A routable chain's `TileChain` comes from its geometry (points, class,
// end layers), its bucket's names block (primary, alternates, state) and
// `topoInput`, run once per distinct name set per bucket: chains of one
// street share one road object and one identity list, as `tileReader`
// shares them. `tlid` is the chain id; `cm` is `streetCm` of the stored
// points, which the graph build used too.
//
// Headless: no DOM, no node: imports. Runs in the route worker.

import { atIndex, must } from "../must.ts";
import { STATE_FIPS } from "../states.ts";
import { chainId, splitChainId } from "./codec.ts";
import {
  NO_IDENTITY,
  SHARED_ENDS,
  TILE_DEG,
  tileOfMicro,
  type TigerGraph,
  type TileChain,
  type TileReader,
} from "./format.ts";
import { streetTileCost } from "./graph-router.ts";
import type { Feature } from "./names.ts";
import { streetCm } from "./street-length.ts";
import { type NamesBucket, type StreetStore, type TileGeometry } from "./streets.ts";
import { promiseLru } from "./promise-lru.ts";
import { topoInput } from "./topology.ts";

/** Tiles whose `bytes` a `streetTileReader` remembers (a number each). */
const BYTES_MEMO = 262_144;

/** Home tiles whose routable chains `streetTileReader` keeps decoded, most recently used last. */
export const STREET_HOME_CACHE = 64;

/**
 * And at most this many of their bytes (`streetTileCost`),
 * as plan.ts's `TILE_CACHE_BYTES` bounds the (tx, ty) cache: 64 city tiles
 * held ~100 MB of decoded chains on the national disc (Task 18b).
 */
export const STREET_HOME_CACHE_BYTES = 1_500_000;

/** A home tile's routable chains, and each by its index in the tile. */
interface HomeChains {
  list: TileChain[];
  /** Per chain index in the tile: the chain, or undefined for a drawn-only one. */
  slot: (TileChain | undefined)[];
  /** Per chain index in the tile: its bbox in tiles, x0 y0 x1 y1 (zeros for a drawn-only one). */
  box: Int32Array;
}

type Naming = Pick<TileChain, "road" | "identities">;

/**
 * Per decoded names block: name set → its shared road and identities. It
 * lives exactly as long as the store keeps the block decoded (the names
 * cache, `NAMES_CACHE_BUCKETS`), so `topoInput` runs once per name set per
 * bucket while the block is held, and the memo is bounded with it.
 */
const namings = new WeakMap<NamesBucket, Map<string, Naming>>();

function bucketNamings(bucket: NamesBucket): Map<string, Naming> {
  let m = namings.get(bucket);
  if (!m) namings.set(bucket, (m = new Map<string, Naming>()));
  return m;
}

/**
 * A small number per feature object. A bucket's names block decodes each
 * name once and every chain carrying it shares that object, so within a
 * bucket equal ids are equal names: a name set's key needs no strings.
 */
const featureIds = new WeakMap<Feature, number>();
let nextFeatureId = 1;
function featureId(f: Feature): number {
  let id = featureIds.get(f);
  if (id === undefined) featureIds.set(f, (id = nextFeatureId++));
  return id;
}

/** Chain i's points as [lon, lat] µdeg pairs. */
function chainPoints(g: TileGeometry, i: number): [number, number][] {
  const from = atIndex(g.starts, i);
  const to = atIndex(g.starts, i + 1);
  const pts: [number, number][] = [];
  for (let k = from; k < to; k++)
    pts.push([atIndex(g.coords, 2 * k), atIndex(g.coords, 2 * k + 1)]);
  return pts;
}

/** The routable chains homed in tile `index`, with each one's tile bbox. */
async function homeChains(
  store: StreetStore,
  index: number,
  geometry: (index: number) => Promise<TileGeometry>,
): Promise<HomeChains> {
  const e = store.entry(index);
  const [g, names] = await Promise.all([geometry(index), store.names(index)]);
  const naming = bucketNamings(names.bucket);
  const list: TileChain[] = [];
  const slot: (TileChain | undefined)[] = [];
  const box = new Int32Array(4 * e.chains);
  for (let i = 0; i < e.chains; i++) {
    const row = store.classes[atIndex(g.classIdx, i)];
    const cls = row?.[1] ?? null;
    if (cls === null) {
      slot.push(undefined);
      continue;
    }
    const primary = atIndex(names.primary, i);
    const alts = atIndex(names.alts, i);
    const fips = atIndex(names.state, i);
    const pts = chainPoints(g, i);
    let key = `${cls}|${fips}|${primary ? String(featureId(primary)) : ""}`;
    for (const a of alts) key += `,${String(featureId(a))}`;
    let n = naming.get(key);
    if (!n) {
      const t = topoInput(
        { tlid: 0, cls, primary, alts, pts: [] },
        fips === "" ? undefined : STATE_FIPS[fips],
      );
      t.road.identity = t.road.identity || NO_IDENTITY;
      n = { road: t.road as TileChain["road"], identities: t.identities };
      naming.set(key, n);
    }
    const v = atIndex(g.ends, i);
    const c: TileChain = {
      tlid: chainId(index, i),
      cls,
      identities: n.identities,
      pts,
      ends: atIndex(SHARED_ENDS, (v & 1) * 2 + (v >> 1)),
      road: n.road,
      cm: streetCm(pts),
    };
    let w = Infinity;
    let s = Infinity;
    let x = -Infinity;
    let y = -Infinity;
    for (const [px, py] of pts) {
      if (px < w) w = px;
      if (px > x) x = px;
      if (py < s) s = py;
      if (py > y) y = py;
    }
    const [x0, y0] = tileOfMicro(w, s, TILE_DEG);
    const [x1, y1] = tileOfMicro(x, y, TILE_DEG);
    box.set([x0, y0, x1, y1], 4 * i);
    list.push(c);
    slot.push(c);
  }
  return { list, slot, box };
}

/** The routable chains homed in tile `index` (directory order), as `TileChain`s. */
export async function routingChains(store: StreetStore, index: number): Promise<TileChain[]> {
  return (await homeChains(store, index, (i) => store.geometry(i))).list;
}

/** A home tile's cost: `streetTileCost` of its block and chains (0 with no chain). */
function homeBytes(store: StreetStore, index: number): number {
  const e = store.entry(index);
  return streetTileCost(e.length, e.chains);
}

/** One average chain of a home tile, by the same measure. */
function chainBytes(store: StreetStore, index: number): number {
  const e = store.entry(index);
  return e.chains > 0 ? Math.round(streetTileCost(e.length, e.chains) / e.chains) : 0;
}

/**
 * A street tile's cost against the budget and the tile cache: its geometry
 * block and chain count (`streetTileCost`), so a tile costs what its chains weigh (a
 * rural chain's many points cost more, as in local.bin).
 */
export function streetTileBytes(store: StreetStore, tx: number, ty: number): number {
  const k = store.find(tx, ty);
  if (k >= 0 && store.entry(k).chains > 0) return homeBytes(store, k);
  // An absent or zero-chain tile still holds the chains that reach into it.
  // Only the directory is read, so this is an estimate: each visitor at its
  // home's average chain, and one average chain from each neighbour whose
  // reach covers the tile. W and S then hold at least that one; SW may hold
  // none (its reach east and north may be two chains', CT 1992's
  // -1468,841), and any may hold more.
  let b = 0;
  if (k >= 0) for (const id of store.visitors(k)) b += chainBytes(store, splitChainId(id)[0]);
  const w = store.find(tx - 1, ty);
  const s = store.find(tx, ty - 1);
  const sw = store.find(tx - 1, ty - 1);
  if (w >= 0 && store.entry(w).reachE >= 1) b += chainBytes(store, w);
  if (s >= 0 && store.entry(s).reachN >= 1) b += chainBytes(store, s);
  if (sw >= 0 && store.entry(sw).reachE >= 1 && store.entry(sw).reachN >= 1)
    b += chainBytes(store, sw);
  return b;
}

/**
 * A `TileReader` over the store: `tile(tx, ty)` is every routable chain
 * whose bbox touches the tile (its own, its W/S/SW neighbours' that reach
 * it, its visitors), each once; `bytes(tx, ty)` is its home chain count ×
 * `streetTileCost` of its block and chains, or, for a tile with none, an estimate of the chains
 * reaching in (`streetTileBytes`), never 0 when some neighbour reaches it.
 * Home tiles' decoded chains are kept in an LRU of `cacheTiles` tiles and
 * `cacheBytes` of their bytes, so the tiles around a corner share one decode.
 * Home geometry is read through `geometry`: pass the source's
 * `geometryCache` so the stitching of a route's edge lines finds the tiles
 * the search already decoded instead of inflating them again.
 */
export function streetTileReader(
  store: StreetStore,
  cacheTiles: number = STREET_HOME_CACHE,
  cacheBytes: number = STREET_HOME_CACHE_BYTES,
  geometry: (index: number) => Promise<TileGeometry> = (i) => store.geometry(i),
): TileReader {
  const cache = new Map<number, Promise<HomeChains>>();
  let held = 0;
  const cost = (index: number) => homeBytes(store, index);
  const drop = (index: number) => {
    if (cache.delete(index)) held -= cost(index);
  };
  const home = (index: number): Promise<HomeChains> => {
    const have = cache.get(index);
    if (have) {
      cache.delete(index);
      cache.set(index, have);
      return have;
    }
    const p = homeChains(store, index, geometry);
    cache.set(index, p);
    held += cost(index);
    // A failed read is forgotten, unless a newer read replaced it.
    p.catch(() => {
      if (cache.get(index) === p) drop(index);
    });
    // The newest tile always stays.
    while (cache.size > 1 && (cache.size > cacheTiles || held > cacheBytes))
      drop(must(cache.keys().next().value, "home cache key"));
    return p;
  };
  // `bytes` is asked for every tile of every ring and ellipse (empty desert
  // and sea included, each a few directory searches): it depends on the
  // directory alone, so it is kept, up to BYTES_MEMO tiles, then started over.
  const sized = new Map<number, number>();
  return {
    bytes(tx, ty) {
      const key = (tx + 32768) * 65536 + (ty + 32768);
      let b = sized.get(key);
      if (b === undefined) {
        b = streetTileBytes(store, tx, ty);
        if (sized.size >= BYTES_MEMO) sized.clear();
        sized.set(key, b);
      }
      return b;
    },
    async tile(tx, ty) {
      const k = store.find(tx, ty);
      const homes: number[] = [];
      // A directory tile with no chain of its own lists only visitors.
      if (k >= 0 && store.entry(k).chains > 0) homes.push(k);
      const w = store.find(tx - 1, ty);
      const s = store.find(tx, ty - 1);
      const sw = store.find(tx - 1, ty - 1);
      if (w >= 0 && store.entry(w).reachE >= 1) homes.push(w);
      if (s >= 0 && store.entry(s).reachN >= 1) homes.push(s);
      if (sw >= 0 && store.entry(sw).reachE >= 1 && store.entry(sw).reachN >= 1) homes.push(sw);
      // Visitors, grouped by home tile.
      const visiting = new Map<number, number[]>();
      if (k >= 0)
        for (const id of store.visitors(k)) {
          const [t, i] = splitChainId(id);
          const list = visiting.get(t);
          if (list) list.push(i);
          else visiting.set(t, [i]);
        }
      const [own, guests] = await Promise.all([
        Promise.all(homes.map(home)),
        Promise.all([...visiting].map(async ([t, is]) => [await home(t), is] as const)),
      ]);
      const out: TileChain[] = [];
      const seen = new Set<number>();
      const take = (h: HomeChains, i: number): void => {
        const c = h.slot[i];
        if (
          c &&
          !seen.has(c.tlid) &&
          atIndex(h.box, 4 * i) <= tx &&
          tx <= atIndex(h.box, 4 * i + 2) &&
          atIndex(h.box, 4 * i + 1) <= ty &&
          ty <= atIndex(h.box, 4 * i + 3)
        ) {
          seen.add(c.tlid);
          out.push(c);
        }
      };
      for (const h of own) for (let i = 0; i < h.slot.length; i++) take(h, i);
      for (const [h, is] of guests) for (const i of is) take(h, i);
      return out;
    },
  };
}

/** Home tiles' geometry `geometryCache` keeps, by count… */
export const GEOMETRY_CACHE_TILES = 256;
/**
 * …and by bytes of their typed arrays. CT 1992's densest tile decodes to
 * 49 KB (the mean is 8.9 KB; Wyoming's densest 43 KB, mean 2.1 KB), so 256
 * dense tiles are about 12.6 MB and fit; 16 MB bounds denser national
 * tiles. With the names cache's 40 MB (streets.ts) the two stay under ~56 MB.
 */
export const GEOMETRY_CACHE_BYTES = 16_000_000;

/**
 * Home tiles' geometry, most recently used last (`size` of them, at most `bytes`): what
 * `stitchEdge` reads, and what `streetTileReader` decodes its home tiles
 * from when given it, so stitching reuses the search's decodes. Separate
 * from the tile cache, which keeps (tx, ty) results of routable chains.
 */
export function geometryCache(
  store: StreetStore,
  size = GEOMETRY_CACHE_TILES,
  bytes = GEOMETRY_CACHE_BYTES,
): (index: number) => Promise<TileGeometry> {
  const cache = promiseLru<number, TileGeometry>({
    count: size,
    bytes,
    sizeOf: (g) =>
      256 + g.coords.byteLength + g.starts.byteLength + g.classIdx.byteLength + g.ends.byteLength,
  });
  return (index) => cache.get(index, () => store.geometry(index));
}

/**
 * Graph edge `edge`'s line, µdeg, A → B: its member chains' stored points
 * in order, each reversed where `memberReversed` says the walk ran against
 * it, each junction point once. Reads geometry only (no names). Throws when
 * two members do not meet or the line does not run from node A to node B.
 */
export async function stitchEdge(
  store: StreetStore,
  g: TigerGraph,
  edge: number,
  geometry: (index: number) => Promise<TileGeometry>,
): Promise<[number, number][]> {
  const what = `graph edge ${String(edge)}`;
  const from = g.tlidFirst[edge];
  const to = g.tlidFirst[edge + 1];
  if (from === undefined || to === undefined) throw new Error(`${what}: no such edge`);
  const rev = g.memberReversed;
  if (!rev) throw new Error(`${what}: the graph has no member directions (not graph.bin v3)`);
  const members: { id: number; tile: number; i: number; reversed: boolean }[] = [];
  for (let k = from; k < to; k++) {
    const id = atIndex(g.tlids, k);
    store.homeTile(id); // throws on an id the store does not hold
    const [tile, i] = splitChainId(id);
    members.push({ id, tile, i, reversed: atIndex(rev, k) === 1 });
  }
  const tiles = [...new Set(members.map((m) => m.tile))];
  const geoms = new Map(await Promise.all(tiles.map(async (t) => [t, await geometry(t)] as const)));
  const out: [number, number][] = [];
  for (const m of members) {
    const pts = chainPoints(must(geoms.get(m.tile), "member geometry"), m.i);
    if (m.reversed) pts.reverse();
    const last = out[out.length - 1];
    if (!last) {
      out.push(...pts);
      continue;
    }
    const first = atIndex(pts, 0);
    if (first[0] !== last[0] || first[1] !== last[1])
      throw new Error(
        `${what}: chain ${String(m.id)} starts at ${String(first)}, not where the member before it ends (${String(last)})`,
      );
    for (let k = 1; k < pts.length; k++) out.push(atIndex(pts, k));
  }
  const a = atIndex(g.edgeA, edge);
  const b = atIndex(g.edgeB, edge);
  const p = atIndex(out, 0);
  const q = atIndex(out, out.length - 1);
  if (p[0] !== atIndex(g.nodeLon, a) || p[1] !== atIndex(g.nodeLat, a))
    throw new Error(`${what}: the line starts at ${String(p)}, not node A`);
  if (q[0] !== atIndex(g.nodeLon, b) || q[1] !== atIndex(g.nodeLat, b))
    throw new Error(`${what}: the line ends at ${String(q)}, not node B`);
  return out;
}
