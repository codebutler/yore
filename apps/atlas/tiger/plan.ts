// apps/atlas/tiger/plan.ts
// What the routing worker does with a request on a TIGER edition: the disc's
// files opened once (`openTigerSource`), then each leg routed over the
// graph and the local tiles around its stops (graph-router.ts), and the trip
// described on the chains it drove (`buildItinerary` at `TIGER_SCALE`).
// Headless: the worker hands it Blobs, bun tests hand it the fixture ISO's.
//
// Per leg: the stops' windows (cached per stop), `routeLeg` (composite, then
// exact over the ellipse when it fits the budget, else `approximate`), and
// `trimLeg` so the ellipse's network is let go before the next leg. Over all
// legs: the graph edges' lines are read, `materialize` makes one network,
// and the itinerary is built on it with the stops' snaps.
//
// The disc's tiles come from streets.bin (street-routing.ts
// `streetTileReader`), and each graph edge's line is stitched from its
// member chains.
//
// The budget is compressed bytes (`ROUTE_BYTE_BUDGET`; a street tile counts
// `streetTileCost` of its geometry block and chains): a leg
// whose ellipse would read more is routed by main roads and listed in
// `approximateLegs`; a leg the rings could not join within it fails with
// `failure.reason` "budget" and the miles searched, while a stop whose piece
// of the map reaches nothing else fails "unroutable".

import { atIndex, must } from "../must.ts";
import type { TigerFiles } from "../tiger-files.ts";
import { buildItinerary, TIGER_SCALE, type City, type ItineraryContext } from "../itinerary.ts";
import {
  EMPTY_ITINERARY,
  NO_AVOID,
  type AvoidOptions,
  type PlanData,
  type PlanRequest,
  type PlanResult,
} from "../route-plan.ts";
import type { RouteOptions } from "../router.ts";
import { openRegionalStreetIndex } from "../regional-street-index.ts";
import { readStreetNames } from "../dataset-json.ts";
import type { SearchTown, StreetName } from "../search-index.ts";
import { routeRuns, type RouteRun } from "../route-runs.ts";
import { STATE_FIPS } from "../states.ts";
import type { ResolvedStop } from "../trip.ts";
import type { AddressQuery } from "./address.ts";
import {
  emptyGraph,
  inflate,
  TILE_DEG,
  tileKey,
  type AddressEntry,
  type AddressShard,
  type HighwayRow,
  type PlacesFile,
  type TigerGraph,
  type TileChain,
  type TileReader,
} from "./format.ts";
import {
  isRoute,
  materialize,
  byteBudget,
  routeLeg,
  stopWindow,
  trimLeg,
  type LegRoute,
  type RouteBudget,
  type SearchStats,
  type StopWindow,
} from "./graph-router.ts";
import { decodeGraph3Blob } from "./graph3.ts";
import { geometryCache, stitchEdge, streetTileReader } from "./street-routing.ts";
import { openStreetStore } from "./streets.ts";
import { openDeltaStreetStore } from "./streets-delta.ts";
import { splitChainId } from "./codec.ts";

/** Local tiles kept decoded, most recently used last. */
export const TILE_CACHE = 64;

/**
 * And at most this many compressed bytes of them: a decoded tile (its
 * chains, then their roads) is ~30× its compressed size in the heap, and 64
 * city tiles were ~100 MB kept after a plan on the national disc (Task 18b).
 */
export const TILE_CACHE_BYTES = 1_500_000;

const METERS_PER_MILE = 1609.344;

/** Counters a TIGER source keeps, for the worker's `[atlas-route]` lines. */
export interface SourceCounters {
  /** Tiles read and decoded (cache misses). */
  tilesRead: number;
  /** Their compressed bytes. */
  bytesRead: number;
}

export interface TigerSource {
  regionalStreets?: () => ReturnType<typeof openRegionalStreetIndex>;
  streets?: StreetName[];
  year: number;
  graph: TigerGraph;
  /** The local tiles (the street store), behind an LRU cache of `TILE_CACHE` decoded tiles. */
  tiles: TileReader;
  /** A graph edge's line, µdeg, A → B, stitched from the street store. */
  line(edge: number): Promise<[number, number][]>;
  /** A chain id's home tile. */
  homeTile(id: number): [number, number];
  /**
   * A chain's points by id (µdeg), routable or not: what an address is
   * placed on (on the 1980 DIME disc every chain is drawn-only).
   */
  chainPoints(id: number): Promise<[number, number][]>;
  places: PlacesFile;
  highways: HighwayRow[];
  counters: SourceCounters;
  /** How long opening took (reading the graph and the small files, decoding), ms. */
  openMs: number;
  /** Of which decoding graph.bin, ms. */
  decodeMs: number;
}

/**
 * A tile reader that keeps the last `size` tiles decoded, and no more than
 * `maxBytes` of their compressed bytes (the newest tile always), counting
 * misses. A tile dropped from the cache but still held elsewhere (a stop's
 * window, a leg's network) is found again through a weak reference instead
 * of being read and decoded a second time: two overlapping city windows held
 * two copies of their shared tiles, and an ellipse a third (Task 18b).
 */
function cachedTiles(
  reader: TileReader,
  size: number,
  counters: SourceCounters,
  maxBytes: number = TILE_CACHE_BYTES,
): TileReader {
  const cache = new Map<string, { p: Promise<TileChain[]>; bytes: number }>();
  const held = new Map<string, WeakRef<TileChain[]>>();
  const gone = new FinalizationRegistry<string>((k) => {
    if (held.get(k)?.deref() === undefined) held.delete(k);
  });
  let bytesHeld = 0;
  const drop = (k: string) => {
    const e = cache.get(k);
    if (!e) return;
    cache.delete(k);
    bytesHeld -= e.bytes;
  };
  const keep = (k: string, entry: { p: Promise<TileChain[]>; bytes: number }) => {
    cache.set(k, entry);
    bytesHeld += entry.bytes;
    while (cache.size > 1 && (cache.size > size || bytesHeld > maxBytes))
      drop(must(cache.keys().next().value, "cache.keys().next().value"));
  };
  return {
    bytes: (tx, ty) => reader.bytes(tx, ty),
    tile(tx, ty) {
      const k = tileKey(tx, ty);
      const have = cache.get(k);
      if (have) {
        cache.delete(k);
        cache.set(k, have);
        return have.p;
      }
      const bytes = reader.bytes(tx, ty);
      const live = held.get(k)?.deref();
      if (live) {
        const entry = { p: Promise.resolve(live), bytes };
        keep(k, entry);
        return entry.p;
      }
      counters.tilesRead++;
      counters.bytesRead += bytes;
      const p = reader.tile(tx, ty);
      const entry = { p, bytes };
      p.then(
        (list) => {
          held.set(k, new WeakRef(list));
          gone.register(list, k);
        },
        // A failed read is forgotten, unless a newer read of the tile replaced it.
        () => {
          if (cache.get(k) === entry) drop(k);
        },
      );
      keep(k, entry);
      return p;
    },
  };
}

/** Opens a TIGER disc's files: the graph decoded, the rest read on demand. */
/** streets.bin's directory read, graph.bin v3 decoded. */
export async function openTigerSource(files: TigerFiles): Promise<TigerSource> {
  const t0 = performance.now();
  let decodeMs = 0;
  const decodeGraph = async (blob: Blob | null): Promise<TigerGraph> => {
    if (blob === null) return emptyGraph();
    const start = performance.now();
    const g = await decodeGraph3Blob(blob);
    decodeMs = performance.now() - start;
    return g;
  };
  const [graph, store, placesText, highwaysText] = await Promise.all([
    decodeGraph(files.graph),
    files.streetsDelta
      ? openDeltaStreetStore(files.streets, files.streetsDelta, files.classes)
      : openStreetStore(files.streets, files.classes),
    inflate(files.places),
    inflate(files.highways),
  ]);
  const counters: SourceCounters = { tilesRead: 0, bytesRead: 0 };
  const geometry = geometryCache(store);
  const nameFile = files.streetNames;
  // Small fixtures can share plain rows with synchronous stop lookups.
  // Read a single-member gzip's ISIZE trailer before allocating its text.
  const largeNames =
    nameFile &&
    (nameFile.size > 8 * 1024 * 1024 ||
      new DataView(await nameFile.slice(-4).arrayBuffer()).getUint32(0, true) > 32 * 1024 * 1024);
  let regional: ReturnType<typeof openRegionalStreetIndex> | undefined;
  return {
    year: files.year,
    graph,
    // One geometry cache: the search decodes home tiles through it, and
    // stitching a route's lines then finds them there.
    tiles: cachedTiles(
      streetTileReader(store, undefined, undefined, geometry),
      TILE_CACHE,
      counters,
    ),
    line: (edge) => stitchEdge(store, graph, edge, geometry),
    homeTile: (id) => store.homeTile(id),
    chainPoints: async (id) => {
      const [index, i] = splitChainId(id);
      const g = await geometry(index);
      const from = g.starts[i];
      const to = g.starts[i + 1];
      if (from === undefined || to === undefined)
        throw new Error(`streets.bin: tile ${String(index)} has no chain ${String(i)}`);
      const pts: [number, number][] = [];
      for (let k = from; k < to; k++)
        pts.push([atIndex(g.coords, 2 * k), atIndex(g.coords, 2 * k + 1)]);
      return pts;
    },
    ...(nameFile && largeNames
      ? {
          regionalStreets: () =>
            (regional ??= openRegionalStreetIndex(nameFile).catch((error: unknown) => {
              regional = undefined;
              throw error;
            })),
        }
      : nameFile
        ? { streets: readStreetNames(JSON.parse(await inflate(nameFile))) }
        : {}),
    places: JSON.parse(placesText) as PlacesFile,
    highways: JSON.parse(highwaysText) as HighwayRow[],
    counters,
    openMs: performance.now() - t0,
    decodeMs,
  };
}

/** What one plan did, for `[atlas-route]`. */
export interface TigerTrace {
  windows: number;
  tilesRead: number;
  bytesRead: number;
  searchMs: number;
  settled: number;
  legs: number;
  approximate: number;
  /** The largest exact leg's ellipse cost against the budget (compressed bytes). */
  ellipseBytes: number;
}

/** A trace as one `[atlas-route]` line. */
export function traceLine(src: TigerSource, t: TigerTrace): string {
  return (
    `TIGER ${String(src.year)}: graph load ${src.openMs.toFixed(0)} ms` +
    ` (decode ${src.decodeMs.toFixed(1)} ms, ${String(src.graph.edgeA.length)} edges), ${String(t.legs)} legs` +
    ` (${String(t.approximate)} by main roads), windows ${String(t.windows)}, tiles read ${String(t.tilesRead)}` +
    ` (${(t.bytesRead / 1e6).toFixed(2)} MB), search ${t.searchMs.toFixed(0)} ms,` +
    ` nodes settled ${String(t.settled)}, largest ellipse ${(t.ellipseBytes / 1e6).toFixed(2)} MB`
  );
}

export interface TigerPlanOptions {
  /** Default: `byteBudget` over the disc's tiles (`ROUTE_BYTE_BUDGET`). */
  budget?: RouteBudget;
  trace?: TigerTrace;
  /**
   * Describe each leg on the windows' chains plus the chains it drives
   * (`trimLeg`, the default) rather than its whole search network. The
   * itinerary reads only the path's own edges, so both give the same rows;
   * false is for the test that says so.
   */
  trim?: boolean;
  /** Called with a coarse degree polyline right after path search finishes and
   *  before contracted graph edges are stitched from tile geometry. */
  onPreview?: (coords: [number, number][]) => void;
}

/**
 * Coarse polyline `[lon, lat][]` directly from solved graph-edge endpoints
 * and window-local edges, for previewing while contracted geometry stitches.
 */
export function previewCoords(graph: TigerGraph, legs: readonly LegRoute[]): [number, number][] {
  const out: [number, number][] = [];
  const pushPt = (lon: number, lat: number): void => {
    const prev = out.at(-1);
    if (prev && prev[0] === lon && prev[1] === lat) return;
    out.push([lon, lat]);
  };
  for (const leg of legs) {
    for (const s of leg.path.steps) {
      if (s.graph) {
        const u = s.forward ? atIndex(graph.edgeA, s.edge) : atIndex(graph.edgeB, s.edge);
        const v = s.forward ? atIndex(graph.edgeB, s.edge) : atIndex(graph.edgeA, s.edge);
        pushPt(atIndex(graph.nodeLon, u) / 1e6, atIndex(graph.nodeLat, u) / 1e6);
        pushPt(atIndex(graph.nodeLon, v) / 1e6, atIndex(graph.nodeLat, v) / 1e6);
      } else {
        const edge = atIndex(leg.local.net.edges, s.edge);
        const pts = atIndex(leg.local.net.roads, edge.road).pts;
        const [i0, i1] = edge.seg;
        const dir = i1 >= i0 ? 1 : -1;
        for (let i = i0; ; i += dir) {
          const pt = atIndex(pts, i);
          pushPt(pt[0], pt[1]);
          if (i === i1) break;
        }
      }
    }
  }
  return out;
}

const citiesOf = new WeakMap<PlacesFile, City[]>();

function isDisplayTown(l: PlacesFile["localities"][number]): boolean {
  return !l.zips || l.postalTown === true;
}

/** Towns eligible for itinerary labels, with full state names. */
export function localityCities(places: PlacesFile): City[] {
  let c = citiesOf.get(places);
  if (!c) {
    c = places.localities.filter(isDisplayTown).map((l) => ({
      name: l.name,
      state: STATE_FIPS[l.state] ?? l.state,
      lon: l.lon,
      lat: l.lat,
    }));
    citiesOf.set(places, c);
  }
  return c;
}

/** Stops' windows, one per place (a round trip's last stop is its first). */
function windowCache(src: TigerSource): (s: { lon: number; lat: number }) => Promise<StopWindow> {
  const windows = new Map<string, Promise<StopWindow>>();
  const load = (tx: number, ty: number) => src.tiles.tile(tx, ty);
  return (s) => {
    const k = `${String(s.lon)},${String(s.lat)}`;
    let w = windows.get(k);
    if (!w) {
      w = stopWindow(src.graph, s.lon, s.lat, load, TILE_DEG);
      windows.set(k, w);
    }
    return w;
  };
}

/** A route over a TIGER edition (see the file header). `data` gives the
 *  state outlines; the towns are the disc's. */
export async function planTiger(
  src: TigerSource,
  data: PlanData,
  req: PlanRequest,
  opts: TigerPlanOptions = {},
): Promise<PlanResult> {
  const editionUsed = req.edition;
  const stops: ResolvedStop[] = req.stops.map((s, i) => ({
    lon: s.lon,
    lat: s.lat,
    label: s.label ?? `Stop ${String(i + 1)}`,
  }));
  if (req.roundTrip && stops.length >= 2) stops.push(atIndex(stops, 0));
  const budget = opts.budget ?? byteBudget((tx, ty) => src.tiles.bytes(tx, ty));
  const load = (tx: number, ty: number) => src.tiles.tile(tx, ty);
  const windowOf = windowCache(src);
  const before = { ...src.counters };
  const stats: SearchStats = { settled: 0 };
  const t0 = performance.now();
  const legs: LegRoute[] = [];
  const approximateLegs: number[] = [];
  let failedLeg: number | undefined;
  let failure: PlanResult["failure"];
  const windows = new Set<string>();
  for (let i = 0; i + 1 < stops.length; i++) {
    const wa = await windowOf(atIndex(stops, i));
    const wb = await windowOf(atIndex(stops, i + 1));
    windows
      .add(`${String(atIndex(stops, i).lon)},${String(atIndex(stops, i).lat)}`)
      .add(`${String(atIndex(stops, i + 1).lon)},${String(atIndex(stops, i + 1).lat)}`);
    const leg = await routeLeg(src.graph, wa, wb, req.options, load, budget, TILE_DEG, stats);
    if (!isRoute(leg)) {
      failedLeg = i;
      failure =
        leg.noRoute === "budget"
          ? { reason: "budget", miles: Math.round(leg.searchedMeters / METERS_PER_MILE) }
          : { reason: "unroutable" };
      break;
    }
    if (leg.approximate) approximateLegs.push(i);
    if (opts.trace) opts.trace.ellipseBytes = Math.max(opts.trace.ellipseBytes, leg.cost);
    legs.push(opts.trim === false ? leg : trimLeg(leg, [wa.chains, wb.chains]));
  }
  const searchMs = performance.now() - t0;

  if (opts.onPreview && legs.length && legs.some((l) => l.path.steps.some((s) => s.graph))) {
    const coords = previewCoords(src.graph, legs);
    if (coords.length > 1) opts.onPreview(coords);
  }

  const lines = new Map<number, [number, number][]>();
  for (const leg of legs)
    for (const s of leg.path.steps)
      if (s.graph && !lines.has(s.edge)) lines.set(s.edge, await src.line(s.edge));

  let itinerary = EMPTY_ITINERARY;
  let runs: RouteRun[] = [];
  if (legs.length) {
    const m = materialize(
      src.graph,
      lines,
      legs.map((l) => l.local),
      legs.map((l, i) => ({ path: l.path, a: l.a, b: l.b, local: i })),
    );
    const ctx: ItineraryContext = {
      states: data.states,
      cities: localityCities(src.places),
      trip: req.trip,
      departDate: req.departDate,
      scale: TIGER_SCALE,
      stateSource: "roads",
    };
    itinerary = buildItinerary(m.net, m.legs, stops.slice(0, legs.length + 1), ctx, m.snaps);
    runs = routeRuns(m.net, m.legs, m.snaps);
  }
  if (opts.trace) {
    const t = opts.trace;
    t.windows += windows.size;
    t.tilesRead += src.counters.tilesRead - before.tilesRead;
    t.bytesRead += src.counters.bytesRead - before.bytesRead;
    t.searchMs += searchMs;
    t.settled += stats.settled;
    t.legs += legs.length;
    t.approximate += approximateLegs.length;
  }
  const out: PlanResult =
    failedLeg === undefined
      ? {
          itinerary:
            req.roundTrip && legs.length >= 2 ? { ...itinerary, roundTrip: true } : itinerary,
          editionUsed,
        }
      : { itinerary, failedLeg, editionUsed, ...(failure ? { failure } : {}) };
  if (approximateLegs.length) out.approximateLegs = approximateLegs;
  if (runs.length) out.runs = runs;
  return out;
}

/**
 * Quickest seconds between every ordered pair of stops (`m[i * n + j]`,
 * Infinity when none), for Optimize. By main roads only: each pair is the
 * composite route over the stops' windows and the graph (no ellipse search),
 * since n² exact searches could take minutes; Optimize only orders the
 * stops, and the plan that follows routes them exactly.
 */
export async function tigerTimeMatrix(
  src: TigerSource,
  stops: { lon: number; lat: number }[],
  avoid: AvoidOptions = NO_AVOID,
): Promise<Float64Array> {
  const n = stops.length;
  const m = new Float64Array(n * n);
  const windowOf = windowCache(src);
  const load = (tx: number, ty: number) => src.tiles.tile(tx, ty);
  const none: RouteBudget = { limit: 0, cost: () => 1 };
  const o: RouteOptions = { objective: "quickest", ...avoid };
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const leg = await routeLeg(
        src.graph,
        await windowOf(atIndex(stops, i)),
        await windowOf(atIndex(stops, j)),
        o,
        load,
        none,
        TILE_DEG,
      );
      m[i * n + j] = isRoute(leg) ? leg.path.seconds : Infinity;
    }
  return m;
}

/** A county's name as Find shows it: "Middlesex County", "Orleans Parish". */
export function countyLabel(stateFips: string, name: string): string {
  if (/\b(County|Parish|Borough|Census Area|Municipality|Municipio|city)$/.test(name)) return name;
  return `${name} ${stateFips === "22" ? "Parish" : "County"}`;
}

/**
 * Find's towns on a TIGER edition: one per (name, county), a place
 * preferred over a county subdivision of the same name (a New England town
 * is a cousub; a city filed as both is one row), in the file's order. A
 * town's `weight` is the larger of the two filings' road counts (a New
 * England city's cousub and place cover one area; a township's place may be
 * a small village inside it). Postal aliases require the disc's display flag.
 * For a shared postal name in one state, Find uses the office with more roads.
 */
export function tigerTowns(places: PlacesFile): SearchTown[] {
  const best = new Map<string, PlacesFile["localities"][number]>();
  const weight = new Map<string, number>();
  for (const l of places.localities) {
    if (!isDisplayTown(l)) continue;
    const k = `${l.name}|${l.state}${l.county}`;
    const have = best.get(k);
    const largerOffice = have?.postalTown && l.postalTown && (l.roads ?? 0) > (have.roads ?? 0);
    if (!have || largerOffice || (have.kind === "cousub" && l.kind === "place")) best.set(k, l);
    if (l.roads !== undefined) weight.set(k, Math.max(weight.get(k) ?? 0, l.roads));
  }
  return [...best].map(([k, l]) => {
    const county = places.counties[`${l.state}${l.county}`];
    const w = weight.get(k);
    return {
      name: l.name,
      state: STATE_FIPS[l.state] ?? l.state,
      lon: l.lon,
      lat: l.lat,
      ...(county
        ? { county: countyLabel(l.state, county) }
        : l.county && !STATE_FIPS[l.state]
          ? { county: l.county }
          : {}),
      ...(w !== undefined ? { weight: w } : {}),
    };
  });
}

/**
 * Address entries for an address parse's queries from one state's shard:
 * every distinct street core among `queries` (a typed parse and its untyped
 * alternate may differ, "COW HILL" and "COW HILL RD") is looked up once, and
 * the entries are concatenated in query order, ready for `matchEntries`.
 * Task 14's address search runs this in the worker.
 */
export async function addressCandidates(
  shard: AddressShard,
  queries: readonly AddressQuery[],
): Promise<AddressEntry[]> {
  const cores = [...new Set(queries.map((q) => q.core))];
  const lists = await Promise.all(cores.map((c) => shard.lookup(c)));
  return lists.flat();
}
