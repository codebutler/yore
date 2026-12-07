// Atlas's routing worker: loads us-routing.json and us.json itself, builds the
// network once per edition (Detailed's from its disc), and answers `plan`, `optimize`, `index`
// and `address` (route-client.ts
// is the main-thread side; route-plan.ts the logic). Network build, A* and
// the Find index build are tens of ms to seconds of CPU, so none of it may
// run on the page's thread (.claude/rules/workers.md).
//
// Protocol: { id, type: "plan", req, lane? } | { type: "cancel", lane } | { id, type: "optimize", stops } |
// { type: "history", places: Blob | null } (unanswered: the history disc's
// former places, indexed once apart from every edition) | { id, type:
// "former", query, limit, lane } (those places' answer for a Find query,
// search-index.ts `searchFormer`, or null without them: the page never holds
// the national disc's 129,648) | { id, type: "index" } | { id, type: "address", edition, query, lane, debug }
// → { id, result, ms, buildMs?, trace?, addressTrace? } | { id, error };
// and, unanswered, { type: "roads", edition, data }: an edition's
// `EditionData` — the Detailed disc's gzipped /roads/routing.json as a Blob,
// a TIGER disc's routing, place and address files as Blobs (tiger/plan.ts
// reads only the slices a route needs), or null when the disc has none. A
// plan routes on its edition's data once it is here, on the built-in
// highways otherwise, and says which (`editionUsed`). The index needs only
// the fetched files, never the network build. Plans queue up while the
// worker is busy, so only the newest is run when it frees: older ones
// answer Superseded (so do older former-place queries of a lane). `trace`
// is a TIGER plan's `[atlas-route]` line (graph load, windows, tiles read,
// search ms, nodes settled), which the client logs under
// `yore.atlas.routeDebug`. An address query (address-search.ts)
// reads the edition's address shards here; queued ones of the same `lane`
// are superseded by the newest like plans, and `addressTrace` carries its
// `[atlas-address]` lines when `debug` is set. { id, type: "suggest", edition,
// query, center, lane, debug } suggests streets as one is typed
// (address-suggest.ts), from street indexes built here per state on first
// use and let go with the edition's shards; queued ones of a lane are
// superseded by the newest. { type: "release", edition }
// (unanswered) drops everything held for a disc edition the map no longer
// shows (ruling 7); it runs in order on the request chain, so work sent on
// that edition before it — a script lane's plan included — finishes first.
// { id, type: "changes", req, lane } (design 2026-11-22-atlas-time) compares
// two years' routes (`ChangesRequest`: each side's edition, year, survey and
// runs) against each other's chains, read through a match reader per
// edition (match-store.ts: no graph, two at most), and answers
// `RouteChanges`; queued ones of a lane are superseded by the newest.
import { cityGeometries } from "./dataset-json.ts";
import { worldCities } from "./world-cities.ts";
import { buildNetwork, NE_BRIDGE_METERS, NE_JOIN_METERS, NE_LINK_METERS } from "./network.ts";
import type { Network } from "./network.ts";
import { routingRoads, type RoutingFile } from "./router.ts";
import {
  editionFor,
  NO_AVOID,
  planRoute,
  timeMatrix,
  type AvoidOptions,
  type PlanData,
  type PlanRequest,
} from "./route-plan.ts";
import { optimizeOrder } from "./stops.ts";
import {
  buildFormerIndex,
  buildSearchIndex,
  searchFormer,
  type FormerIndex,
  type SearchIndex,
} from "./search-index.ts";
import type { FormerPlace } from "./history/format.ts";
import type { EditionData } from "./route-client.ts";
import { searchAddress } from "./address-search.ts";
import {
  buildStateStreets,
  memoryStreetIndex,
  streetIndexRows,
  suggestStreets,
  warmStreets,
  type StreetIndex,
  type SuggestAnswer,
  type SuggestSource,
  type SuggestTrace,
} from "./address-suggest.ts";
import { addressEditionYear, editionRoutes, editionById } from "./editions.ts";
import { changesBetween, openMatchReader } from "./match-store.ts";
import type { ChangesRequest } from "./route-plan.ts";
import type { TileReader } from "./tiger/format.ts";
import { inflate, type AddressShard } from "./tiger/format.ts";
import { openAddressShard } from "./tiger/address3.ts";
import { BlockCache, encodeStreetIndex, openStreetIndex } from "./tiger/street-index.ts";
import { opfsStreetStore, streetDir, type StreetStore } from "./street-store.ts";

/** Decoded street-index blocks kept, by their size on file (a few MB). */
const STREET_BLOCK_CACHE = 3_000_000;
/** In-memory street indexes kept when there is no file store, in all. */
const MEMORY_INDEX_BYTES = 16_000_000;
import {
  openTigerSource,
  planTiger,
  tigerTimeMatrix,
  tigerTowns,
  traceLine,
  type TigerSource,
  type TigerTrace,
} from "./tiger/plan.ts";

type Request =
  | { id: number; type: "plan"; req: PlanRequest; lane?: string }
  | {
      id: number;
      type: "optimize";
      stops: { lon: number; lat: number }[];
      edition?: string;
      avoid?: AvoidOptions;
    }
  | { id: number; type: "index"; edition?: string }
  | { id: number; type: "address"; edition: string; query: string; lane: string; debug?: boolean }
  | {
      id: number;
      type: "suggest";
      edition: string;
      query: string;
      center: { lon: number; lat: number };
      lane: string;
      debug?: boolean;
    }
  | { id: number; type: "regional"; edition: string; query: string; limit: number; lane: string }
  | { id: number; type: "former"; query: string; limit: number; lane: string }
  | { id: number; type: "changes"; req: ChangesRequest; lane: string }
  | { type: "roads"; edition: string; data: EditionData; unreadable?: boolean }
  | { type: "release"; edition: string }
  | { type: "streets-keep"; gone: string[] }
  | { type: "history"; places: Blob | null };

/** What arrives: a request, or a script lane's cancel (its program ended). */
type Message = Request | { type: "cancel"; lane: string };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Request>) => void) | null;
  postMessage(message: unknown): void;
};

interface UsFile extends PlanData {
  towns?: (PlanData["cities"][number] & { pop?: number })[];
}
interface Files {
  routing: RoutingFile;
  us: UsFile;
}
interface Loaded {
  net: Network;
  data: PlanData;
}
let files: Promise<Files> | null = null;
/** One network per edition, built on first use. */
const loaded = new Map<string, Promise<Loaded>>();
/** Editions' data as sent ("roads"); base's roads are fetched. */
const editionData = new Map<string, NonNullable<EditionData>>();
/** The TIGER editions' opened discs. */
const tigerSources = new Map<string, Promise<TigerSource>>();
const indexes = new Map<string, Promise<SearchIndex>>();
/** The history disc's former places, indexed once and kept apart from every
 *  edition's index (they belong to no edition): null while the disc is off. */
let former: FormerIndex | null = null;
/** Address shard readers by edition, then state FIPS (each reads its directory once). */
const shardReaders = new Map<string, Map<string, Promise<AddressShard>>>();
/** `<edition>:<state>` of the shards opened (suggestions open at most one more an answer). */
const openShards = new Set<string>();
/** Street indexes for suggestions (address-suggest.ts) by edition, then state
 *  FIPS: built on first use, let go with the edition's shards. */
const streetIndexes = new Map<string, Map<string, Promise<StreetIndex>>>();
/** How long each edition's network build took, reported with its answers. */
const buildMs = new Map<string, number>();
/**
 * Editions' chains for Compare and Play's Changes (match-store.ts): streets
 * or local tiles only, no graph, at most `MATCH_READERS` (design
 * 2026-11-22-atlas-time ruling 12), the least recently used dropped first.
 */
const matchReaders = new Map<string, Promise<TileReader>>();
const MATCH_READERS = 2;

function matchReader(edition: string): Promise<TileReader> {
  let p = matchReaders.get(edition);
  if (p) {
    matchReaders.delete(edition);
    matchReaders.set(edition, p);
    return p;
  }
  const d = editionData.get(edition);
  if (d?.kind !== "tiger") return Promise.reject(new Error(`${edition}: no TIGER files`));
  p = openMatchReader(d.files).catch((err: unknown) => {
    matchReaders.delete(edition);
    throw err;
  });
  matchReaders.set(edition, p);
  while (matchReaders.size > MATCH_READERS) {
    const oldest = matchReaders.keys().next().value;
    if (oldest === undefined) break;
    matchReaders.delete(oldest);
  }
  return p;
}

/** Year editions whose disc could not be read (here, or by the page): a plan
 *  or Optimize on one is refused, never routed on the built-in highways. */
const unreadable = new Set<string>();

/** The error a plan on an unreadable year's disc answers with. */
function unreadableError(edition: string): Error {
  return new Error(`the ${edition.replace(/^atlas-/, "")} disc's roads could not be read`);
}

function loadFiles(): Promise<Files> {
  return (files ||= (async () => {
    const [routing, us] = await Promise.all([
      fetch(new URL("./us-routing.json", import.meta.url)).then((r) => {
        if (!r.ok) throw new Error(`us-routing.json: HTTP ${String(r.status)}`);
        return r.json() as Promise<RoutingFile>;
      }),
      fetch(new URL("./us.json", import.meta.url)).then((r) => {
        if (!r.ok) throw new Error(`us.json: HTTP ${String(r.status)}`);
        return r.json() as Promise<UsFile>;
      }),
    ]);
    return { routing, us };
  })().catch((err: unknown) => {
    files = null;
    throw err;
  }));
}

/** A routing shard Blob as a RoutingFile (gzip detected by its magic bytes). */
async function parseRoads(blob: Blob): Promise<RoutingFile> {
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  const gz = head[0] === 0x1f && head[1] === 0x8b;
  const stream = gz ? blob.stream().pipeThrough(new DecompressionStream("gzip")) : blob.stream();
  return JSON.parse(await new Response(stream).text()) as RoutingFile;
}

/** What an edition routes and searches on: its roads, states and towns
 *  (Detailed's own reach Alaska and Hawaii; the built-in map's otherwise). */
interface EditionFile {
  bbox?: [number, number, number, number];
  roads: ReturnType<typeof routingRoads>;
  data: PlanData;
}
const editionFiles = new Map<string, Promise<EditionFile>>();

function editionFile(edition: string): Promise<EditionFile> {
  let p = editionFiles.get(edition);
  if (!p) {
    p = (async () => {
      const d = editionData.get(edition);
      if (d?.kind === "places") {
        const json: unknown = JSON.parse(await inflate(d.places));
        return {
          roads: [],
          bbox: d.bbox,
          data: {
            states: [],
            cities: cityGeometries(json).map((c) => ({ ...c, state: c.state ?? "" })),
          },
        };
      }
      const { routing, us } = await loadFiles();
      if (d?.kind === "tiger") throw new Error(`${edition} is a TIGER edition`);
      const file = d ? await parseRoads(d.roads) : routing;
      return {
        roads: routingRoads(file),
        data: { states: file.states ?? us.states, cities: file.towns ?? us.towns ?? us.cities },
      };
    })().catch((err: unknown) => {
      editionFiles.delete(edition);
      throw err;
    });
    editionFiles.set(edition, p);
  }
  return p;
}

/** The network for `edition` ("base" or one whose roads were sent). */
function load(edition: string): Promise<Loaded> {
  let p = loaded.get(edition);
  if (!p) {
    p = (async () => {
      const { roads, data } = await editionFile(edition);
      const t0 = performance.now();
      const net = buildNetwork(roads, {
        joinMeters: NE_JOIN_METERS,
        bridgeMeters: NE_BRIDGE_METERS,
        linkMeters: NE_LINK_METERS,
      });
      buildMs.set(edition, performance.now() - t0);
      return { net, data };
    })().catch((err: unknown) => {
      loaded.delete(edition);
      throw err;
    });
    loaded.set(edition, p);
  }
  return p;
}

/** A TIGER edition's opened disc (its files were sent). */
function tigerSource(edition: string): Promise<TigerSource> {
  let p = tigerSources.get(edition);
  if (!p) {
    const d = editionData.get(edition);
    if (d?.kind !== "tiger") return Promise.reject(new Error(`${edition}: no TIGER files`));
    // Keep one TIGER disc open: a graph, a tile cache and its places are
    // resident for as long as the source is, so switching editions lets the
    // previous one go.
    for (const other of tigerSources.keys()) {
      tigerSources.delete(other);
      indexes.delete(other);
      shardReaders.delete(other);
      streetIndexes.delete(other);
    }
    p = openTigerSource(d.files).catch((err: unknown) => {
      tigerSources.delete(edition);
      throw err;
    });
    tigerSources.set(edition, p);
  }
  return p;
}

const isTiger = (edition: string): boolean => editionData.get(edition)?.kind === "tiger";

/** A TIGER edition's address shard for one state (rejects when the disc has none). */
function addressShard(edition: string, state: string): Promise<AddressShard> {
  let byState = shardReaders.get(edition);
  if (!byState) shardReaders.set(edition, (byState = new Map<string, Promise<AddressShard>>()));
  let p = byState.get(state);
  if (!p) {
    const d = editionData.get(edition);
    const blob = d?.kind === "tiger" ? d.files.address[state] : undefined;
    if (!blob) return Promise.reject(new Error(`${edition}: no address shard for state ${state}`));
    // The v3 shard names chains by id; the store says each one's home tile.
    p = tigerSource(edition)
      .then((src) => openAddressShard(blob, (id) => src.homeTile(id)))
      .then((shard) => {
        openShards.add(`${edition}:${state}`);
        return shard;
      })
      .catch((err: unknown) => {
        byState.delete(state);
        throw err;
      });
    byState.set(state, p);
  }
  return p;
}

/** Street indexes built since the last suggestion answer (most are built
 *  ahead, while a number is typed): the next answer's trace reports them. */
let builtSince: SuggestTrace["built"] = [];

/** What the suggester reads on a TIGER edition: its shards and street indexes. */
function suggestSource(edition: string, src: TigerSource): SuggestSource {
  const d = editionData.get(edition);
  const states = d?.kind === "tiger" ? Object.keys(d.files.address) : [];
  return {
    src,
    states,
    shard: (state) => addressShard(edition, state),
    isOpen: (state) =>
      openShards.has(`${edition}:${state}`) && shardReaders.get(edition)?.has(state) === true,
    streets(state) {
      let byState = streetIndexes.get(edition);
      if (!byState) streetIndexes.set(edition, (byState = new Map<string, Promise<StreetIndex>>()));
      let p = byState.get(state);
      if (!p) {
        const map = byState;
        p = streetIndexFor(edition, state, src).catch((err: unknown) => {
          map.delete(state);
          throw err;
        });
        map.set(state, p);
      }
      return p;
    },
  };
}

/** Decoded street-index blocks, shared by every open index file. */
const blockCache = new BlockCache(STREET_BLOCK_CACHE);
/** The file store, null where there is none or after it failed. */
let streetStore: StreetStore | null | undefined;
function store(): StreetStore | null {
  if (streetStore === undefined) streetStore = opfsStreetStore();
  return streetStore;
}
/** In-memory indexes (no file store): `<edition>:<state>` → bytes, oldest first. */
const memoryIndexes = new Map<string, number>();

function dropMemoryIndexes(edition: string): void {
  for (const k of memoryIndexes.keys()) if (k.startsWith(`${edition}:`)) memoryIndexes.delete(k);
}

/**
 * A state's street index: its file when one is kept for this disc, else
 * built from the state's shard (address-suggest.ts) and written there, then
 * read back; the shard's core strings, read only to build it, are let go.
 * With no file system, or a write that fails (the quota), the index stays in
 * memory, and the oldest whole states are let go past `MEMORY_INDEX_BYTES`.
 */
async function streetIndexFor(
  edition: string,
  state: string,
  src: TigerSource,
): Promise<StreetIndex> {
  const d = editionData.get(edition);
  const identity = d?.kind === "tiger" ? d.files.identity : undefined;
  const dir = identity !== undefined ? streetDir(edition, identity) : null;
  const t0 = performance.now();
  const files = store();
  if (files && dir) {
    try {
      const f = await files.open(dir, state);
      if (f) {
        const idx = await openStreetIndex(f, blockCache);
        builtSince.push({
          state,
          ms: performance.now() - t0,
          rows: idx.rows,
          bytes: f.bytes,
          where: "opened",
        });
        return idx;
      }
    } catch (err) {
      console.warn(`atlas: street index ${dir}/${state} unreadable; building it again`, err);
    }
  }
  const shard = await addressShard(edition, state);
  const built = await buildStateStreets(src, shard, state);
  if (files && dir) {
    try {
      const bytes = encodeStreetIndex(streetIndexRows(built));
      await files.write(dir, state, bytes);
      const f = await files.open(dir, state);
      if (!f) throw new Error("the file written is not there");
      const idx = await openStreetIndex(f, blockCache);
      shard.releaseCores?.();
      builtSince.push({
        state,
        ms: performance.now() - t0,
        rows: idx.rows,
        bytes: f.bytes,
        where: "file",
      });
      return idx;
    } catch (err) {
      console.warn(
        `atlas: the street index for ${edition} ${state} could not be kept in the file system; held in memory`,
        err,
      );
      streetStore = null;
    }
  } else if (!files) {
    console.warn(`atlas: no file system for street indexes; ${edition} ${state} held in memory`);
  }
  const key = `${edition}:${state}`;
  memoryIndexes.delete(key);
  memoryIndexes.set(key, built.bytes);
  let held = [...memoryIndexes.values()].reduce((a, b) => a + b, 0);
  for (const [k, bytes] of memoryIndexes) {
    if (held <= MEMORY_INDEX_BYTES || k === key) break;
    memoryIndexes.delete(k);
    held -= bytes;
    const [e, st] = k.split(":");
    if (e !== undefined && st !== undefined) streetIndexes.get(e)?.delete(st);
    console.debug(`[atlas-address] street index ${k} let go (memory cap)`);
  }
  builtSince.push({
    state,
    ms: performance.now() - t0,
    rows: built.rows,
    bytes: built.bytes,
    where: "memory",
  });
  return memoryStreetIndex(built);
}

/** Find's index over an edition's towns and highways (no pins): a TIGER
 *  edition's from its disc's places and prebuilt highway rows. A disc with
 *  no display towns of its own (e.g. an NHPN edition) searches the
 *  built-in towns with its highway rows (ruling 2's precedent). */
function searchIndex(edition: string): Promise<SearchIndex> {
  let p = indexes.get(edition);
  if (!p) {
    p = (
      isTiger(edition)
        ? tigerSource(edition).then(async (src) => {
            const towns = tigerTowns(src.places);
            return {
              ...(src.regionalStreets ? { regionalEdition: edition } : {}),
              ...buildSearchIndex({
                streets: src.streets,
                cities:
                  editionById(edition)?.region === "france"
                    ? towns
                    : src.streets || src.regionalStreets
                      ? [...towns, ...(await worldCities())]
                      : towns.length
                        ? towns
                        : await loadFiles().then(({ us }) => us.towns ?? us.cities),
                roads: [],
                pins: [],
                highways: src.highways,
              }),
            };
          })
        : editionFile(edition).then(async ({ roads, data, bbox }) => {
            const cities =
              edition === "base" ? [...data.cities, ...(await worldCities())] : data.cities;
            return buildSearchIndex({ cities, roads, pins: [], states: data.states, bbox });
          })
    ).catch((err: unknown) => {
      indexes.delete(edition);
      throw err;
    });
    indexes.set(edition, p);
  }
  return p;
}

/** The edition a request runs on: its own roads once they are here, else
 *  base. Find's index runs on any edition whose street files are here (the
 *  1980 city maps too, which never route). */
function editionOf(m: Request): string {
  if (m.type === "plan") return editionFor(m.req.edition, (e) => editionData.has(e));
  if (m.type === "index" && m.edition !== undefined && editionData.has(m.edition)) return m.edition;
  if (m.type === "optimize" || m.type === "index")
    return editionFor(m.edition ?? "base", (e) => editionData.has(e));
  return "base";
}

/** Runs `fn` on the request's edition, on base if its roads cannot be read. */
async function onEdition<T>(
  edition: string,
  fn: (edition: string) => Promise<T>,
): Promise<[T, string]> {
  try {
    return [await fn(edition), edition];
  } catch (err) {
    if (edition === "base") throw err;
    console.warn(`atlas route worker: ${edition} roads could not be read`, err);
    editionData.delete(edition);
    editionFiles.delete(edition);
    tigerSources.delete(edition);
    return [await fn("base"), "base"];
  }
}

/** Drops everything held for an edition ("base" is never released). */
function release(edition: string): void {
  if (edition === "base") return;
  unreadable.delete(edition);
  loaded.delete(edition);
  editionData.delete(edition);
  tigerSources.delete(edition);
  indexes.delete(edition);
  shardReaders.delete(edition);
  streetIndexes.delete(edition);
  dropMemoryIndexes(edition);
  buildMs.delete(edition);
  editionFiles.delete(edition);
  matchReaders.delete(edition);
}

async function answer(m: Request): Promise<void> {
  try {
    if (m.type === "history") {
      if (m.places === null) {
        former = null;
        return;
      }
      const parsed: unknown = JSON.parse(await inflate(m.places));
      if (!Array.isArray(parsed)) throw new Error("history places: not a list");
      former = buildFormerIndex(parsed as FormerPlace[]);
      return;
    }
    if (m.type === "regional") {
      const src = await tigerSource(m.edition);
      const index = await src.regionalStreets?.();
      scope.postMessage({
        id: m.id,
        result: index?.search(m.query, m.limit) ?? { hits: [], total: 0 },
      });
      return;
    }
    if (m.type === "former") {
      const t0 = performance.now();
      const result = former ? searchFormer(former, m.query, m.limit) : null;
      scope.postMessage({ id: m.id, result, ms: performance.now() - t0 });
      return;
    }
    if (m.type === "release") {
      release(m.edition);
      return;
    }
    if (m.type === "roads") {
      // New roads for an edition replace its old ones (an updated disc).
      loaded.delete(m.edition);
      editionFiles.delete(m.edition);
      indexes.delete(m.edition);
      tigerSources.delete(m.edition);
      shardReaders.delete(m.edition);
      streetIndexes.delete(m.edition);
      matchReaders.delete(m.edition);
      if (m.unreadable) unreadable.add(m.edition);
      else unreadable.delete(m.edition);
      if (m.data) editionData.set(m.edition, m.data);
      else editionData.delete(m.edition);
      dropMemoryIndexes(m.edition);
      // A disc replaced by another build: its old street index files go.
      const identity = m.data?.kind === "tiger" ? m.data.files.identity : undefined;
      if (identity !== undefined)
        void store()
          ?.prune([m.edition], streetDir(m.edition, identity))
          .catch((err: unknown) => {
            console.warn(`atlas: old street indexes of ${m.edition} could not be removed`, err);
          });
      return;
    }
    if (m.type === "streets-keep") {
      // Sweep indexes whose discs disappeared outside package removal.
      await store()
        ?.prune(m.gone)
        .catch((err: unknown) => {
          console.warn("atlas: street indexes from missing discs could not be removed", err);
        });
      return;
    }
    if (m.type === "address") {
      // Never on the built-in highways: an edition without address data says so.
      const t0 = performance.now();
      const lines: string[] = [];
      const trace = m.debug ? (line: string) => lines.push(line) : undefined;
      let src: TigerSource | null = null;
      if (isTiger(m.edition)) {
        try {
          src = await tigerSource(m.edition);
        } catch (err) {
          trace?.(
            `${m.edition} could not be read: ${String(err instanceof Error ? err.message : err)}`,
          );
        }
      }
      const result = await searchAddress(
        src,
        (state) => addressShard(m.edition, state),
        m.edition,
        m.query,
        trace,
      );
      scope.postMessage({
        id: m.id,
        result,
        ms: performance.now() - t0,
        ...(m.debug ? { addressTrace: lines } : {}),
      });
      return;
    }
    if (m.type === "suggest") {
      const t0 = performance.now();
      let result: SuggestAnswer = { kind: "none", query: m.query };
      const trace: SuggestTrace = { states: [], built: [], scanned: 0, lookups: 0 };
      if (isTiger(m.edition) && addressEditionYear(m.edition) !== null) {
        const s = suggestSource(m.edition, await tigerSource(m.edition));
        // The states around the centre are indexed while the number and the
        // street's first letters are typed, not on the keystroke that needs them.
        warmStreets(s, m.center);
        result = await suggestStreets(s, m.query, m.center, undefined, trace);
      }
      const ms = performance.now() - t0;
      trace.built = builtSince;
      builtSince = [];
      scope.postMessage({
        id: m.id,
        result,
        ms,
        ...(m.debug
          ? {
              addressTrace: [
                `suggest ${JSON.stringify(m.query)}: ${result.kind === "suggestions" ? String(result.items.length) : "none"} in ${ms.toFixed(1)} ms;` +
                  ` states ${trace.states.join(",") || "-"}, rows ${String(trace.scanned)}, lookups ${String(trace.lookups)}` +
                  (trace.phases
                    ? ` (index ${trace.phases.index.toFixed(0)}, rest ${trace.phases.rest.toFixed(0)}, settle ${trace.phases.settle.toFixed(0)} ms)`
                    : "") +
                  trace.built
                    .map(
                      (b) =>
                        `; ${b.where} ${b.state} (${String(b.rows)} streets, ${(b.bytes / 1e6).toFixed(2)} MB, ${b.ms.toFixed(0)} ms)`,
                    )
                    .join(""),
              ],
            }
          : {}),
      });
      return;
    }
    if (m.type === "changes") {
      const t0 = performance.now();
      const { shown, other } = m.req;
      const result = await changesBetween(
        { ...shown, reader: () => matchReader(shown.edition) },
        { ...other, reader: () => matchReader(other.edition) },
      );
      scope.postMessage({ id: m.id, result, ms: performance.now() - t0 });
      return;
    }
    if (m.type === "index") {
      const t0 = performance.now();
      // Historical place names are an edition layer. A damaged disc must
      // surface an error instead of quietly searching the modern gazetteer.
      const edition = m.edition ?? "base";
      const historical = editionById(edition)?.kind === "vmap0";
      if (historical && editionData.get(edition)?.kind !== "places")
        throw new Error("The historical place index could not be read.");
      const result = historical
        ? await searchIndex(edition)
        : (await onEdition(editionOf(m), searchIndex))[0];
      scope.postMessage({ id: m.id, result, ms: performance.now() - t0 });
      return;
    }
    // A year's disc that cannot be read plans nothing: never the built-in
    // highways under a year (the panel's data-limits line says why).
    const requested = m.type === "plan" ? m.req.edition : (m.edition ?? "base");
    if (unreadable.has(requested)) throw unreadableError(requested);
    // An edition that never routes (the 1980 city maps) plans nothing either.
    if (!editionRoutes(requested))
      throw new Error(`the ${requested.replace(/^atlas-/, "")} map has no directions`);
    const edition = editionOf(m);
    if (isTiger(edition)) {
      const t0 = performance.now();
      let src: TigerSource;
      try {
        src = await tigerSource(edition);
      } catch (err) {
        console.warn(`atlas route worker: ${edition} could not be read`, err);
        editionData.delete(edition);
        tigerSources.delete(edition);
        unreadable.add(edition);
        throw unreadableError(edition);
      }
      const { us } = await loadFiles();
      const buildMs = performance.now() - t0;
      const t1 = performance.now();
      if (m.type === "plan") {
        const trace: TigerTrace = {
          windows: 0,
          tilesRead: 0,
          bytesRead: 0,
          searchMs: 0,
          settled: 0,
          legs: 0,
          approximate: 0,
          ellipseBytes: 0,
        };
        const result = await planTiger(src, { states: us.states, cities: [] }, m.req, {
          trace,
          onPreview: (coords) => {
            scope.postMessage({ id: m.id, preview: coords });
          },
        });
        scope.postMessage({
          id: m.id,
          result,
          ms: performance.now() - t1,
          buildMs,
          trace: traceLine(src, trace),
        });
      } else {
        const order = optimizeOrder(
          await tigerTimeMatrix(src, m.stops, m.avoid ?? NO_AVOID),
          m.stops.length,
        );
        scope.postMessage({ id: m.id, result: order, ms: performance.now() - t1, buildMs });
      }
      return;
    }
    // Detailed's roads that cannot be read: route on the built-in highways, and say so.
    const [{ net, data }, used] = await onEdition(editionOf(m), load);
    const t0 = performance.now();
    const ms = buildMs.get(used);
    if (m.type === "plan") {
      const result = planRoute(net, data, m.req, used);
      scope.postMessage({ id: m.id, result, ms: performance.now() - t0, buildMs: ms });
    } else {
      const order = optimizeOrder(timeMatrix(net, m.stops, m.avoid ?? NO_AVOID), m.stops.length);
      scope.postMessage({ id: m.id, result: order, ms: performance.now() - t0, buildMs: ms });
    }
  } catch (err) {
    if (m.type === "history") {
      former = null;
      console.warn("atlas route worker: the former places could not be read", err);
      return;
    }
    if (m.type === "roads" || m.type === "release" || m.type === "streets-keep") return;
    scope.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) });
  }
}

// Messages that arrive while a request runs wait in the queue; drain it on a
// macrotask so every plan queued behind the one that ran is seen together.
let queue: Message[] = [];
let draining = false;
let chain: Promise<void> = Promise.resolve();
/** Script lanes with a plan waiting in `chain`, and those of them cancelled
 *  (their program ended): a cancelled plan answers Superseded unrun. */
const chainedLanes = new Set<string>();
const cancelledLanes = new Set<string>();

function drain(): void {
  draining = false;
  const all = queue;
  queue = [];
  // A cancel drops its lane's plan, whether it is in this batch or waiting.
  const cancels = new Set(all.flatMap((m) => (m.type === "cancel" ? [m.lane] : [])));
  for (const lane of cancels) if (chainedLanes.has(lane)) cancelledLanes.add(lane);
  const batch = all.filter((m): m is Request => m.type !== "cancel");
  // The newest plan of each lane (the window's, a script's) and the newest
  // address and former-place query of each lane run; older ones answer Superseded.
  const lastPlan = new Map<string, number>();
  const lastAddress = new Map<string, number>();
  const lastRegional = new Map<string, number>();
  const lastFormer = new Map<string, number>();
  const lastSuggest = new Map<string, number>();
  const lastChanges = new Map<string, number>();
  batch.forEach((m, i) => {
    if (m.type === "changes") lastChanges.set(m.lane, i);
    if (m.type === "plan") lastPlan.set(m.lane ?? "plan", i);
    if (m.type === "address") lastAddress.set(m.lane, i);
    if (m.type === "regional") lastRegional.set(m.lane, i);
    if (m.type === "former") lastFormer.set(m.lane, i);
    if (m.type === "suggest") lastSuggest.set(m.lane, i);
  });
  batch.forEach((m, i) => {
    if (
      (m.type === "plan" &&
        (lastPlan.get(m.lane ?? "plan") !== i || (m.lane && cancels.has(m.lane)))) ||
      (m.type === "address" && lastAddress.get(m.lane) !== i) ||
      (m.type === "regional" && lastRegional.get(m.lane) !== i) ||
      (m.type === "former" && lastFormer.get(m.lane) !== i) ||
      (m.type === "suggest" && lastSuggest.get(m.lane) !== i) ||
      (m.type === "changes" && lastChanges.get(m.lane) !== i)
    ) {
      scope.postMessage({ id: m.id, result: { superseded: true } });
    } else if (m.type === "plan" && m.lane && m.lane !== "plan") {
      const lane = m.lane;
      chainedLanes.add(lane);
      chain = chain.then(() => {
        chainedLanes.delete(lane);
        if (cancelledLanes.delete(lane)) {
          scope.postMessage({ id: m.id, result: { superseded: true } });
          return;
        }
        return answer(m);
      });
    } else {
      chain = chain.then(() => answer(m));
    }
  });
}

scope.onmessage = (e) => {
  queue.push(e.data);
  if (!draining) {
    draining = true;
    setTimeout(drain, 0);
  }
};
