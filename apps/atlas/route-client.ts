// The main-thread side of Atlas's routing worker (route-worker.ts): a thin
// async client with latest-wins plans. Pure and headless — the caller supplies
// the worker, so tests drive a fake one.
//
// Protocol: request { id, type: "plan" | "optimize" | "index" | "address" | "suggest" | "former", … } → response { id, result } | { id, error }.
// Before the first plan on an edition with roads of its own (Detailed, the
// TIGER editions), the client sends { type: "roads", edition, data } once per
// worker — an `EditionData`: Detailed's routing shard as a Blob (the worker
// gunzips and parses it), a TIGER disc's files as Blobs (the worker reads
// only the slices it needs), or null when the disc has none — and the worker
// routes that edition on them from then on.
// A plan is superseded the moment a newer plan is sent: its promise resolves
// SUPERSEDED at once (the worker also skips plans queued behind a running one).
// An address query is superseded the same way by a newer one in its `lane`
// (Find has one, each stop field its own), never by a plan; so are a street
// suggestion request (its own lanes: typing never supersedes a row's address
// lookup) and a former places query (Find's, a script's).
// A worker error rejects everything in flight, terminates it and respawns on
// the next call (.claude/rules/workers.md). `releaseEdition` posts
// { type: "release", edition } (unanswered) once the edition's data, if it is
// still being read, has been posted, so the worker never holds it again
// behind the release. The road-less map ("none") has no places or addresses
// of its own: its index and address queries ask the built-in edition.
import type { TigerFiles } from "./tiger-files.ts";
import {
  NO_AVOID,
  type AvoidOptions,
  type ChangesRequest,
  type PlanRequest,
  type PlanResult,
  type Superseded,
} from "./route-plan.ts";
import type { AddressAnswer } from "./address-answer.ts";
import type { SuggestAnswer } from "./address-suggest.ts";
import { NO_ROADS } from "./catalog.ts";
import { hasStreetFiles } from "./editions.ts";
import type { FormerAnswer, SearchIndex } from "./search-index.ts";
import type { RouteChanges } from "./route-changes.ts";

export type { ChangesRequest, PlanRequest, PlanResult, Superseded } from "./route-plan.ts";

/** The slice of Worker the client uses. */
export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  set onmessage(fn: ((e: { data: unknown }) => void) | null);
  set onerror(fn: ((e: unknown) => void) | null);
}

export const SUPERSEDED: Superseded = { superseded: true };

export function isSuperseded(r: object): r is Superseded {
  return "superseded" in r;
}

export interface RouteClient {
  /** Resolves Superseded when a newer plan in the same `lane` (default
   *  "plan", the window's own) was sent first: a script's plans go in lanes
   *  of their own, so neither cancels the other. */
  plan(
    req: PlanRequest,
    lane?: string,
    onPreview?: (coords: [number, number][]) => void,
  ): Promise<PlanResult | Superseded>;
  /** A visiting order for the stops (first and last stay), as indexes into
   *  `stops`, timed on the roads plans on `edition` use. */
  optimize(
    stops: { lon: number; lat: number }[],
    edition?: string,
    avoid?: AvoidOptions,
  ): Promise<number[]>;
  /** Find's search index over an edition's places and highways (Detailed's
   *  own once its roads are sent; the built-in map's otherwise; no pins),
   *  built in the worker and sent as plain data. */
  index(edition?: string): Promise<SearchIndex>;
  /** The bounded street-name matches on a large regional edition. */
  regionalStreets(
    edition: string,
    query: string,
    limit: number,
    lane?: string,
  ): Promise<FormerAnswer | Superseded>;
  /** The history disc's former places matching `query`, searched in the
   *  worker (search-index.ts `searchFormer`, the first `limit`): null when
   *  the worker holds none. Resolves Superseded when a newer query in the
   *  same `lane` (default "find") was sent first. */
  former(query: string, limit: number, lane?: string): Promise<FormerAnswer | null | Superseded>;
  /** A street address looked up on `edition` (address-search.ts), in the
   *  worker. Resolves Superseded when a newer query in the same `lane`
   *  (default "find") was sent first. */
  address(edition: string, query: string, lane?: string): Promise<AddressAnswer | Superseded>;
  /** Streets suggested for a street being typed (address-suggest.ts) on
   *  `edition`, ranked around `center` (the map's centre, degrees), in the
   *  worker. Resolves Superseded when a newer suggestion request in the same
   *  `lane` (default "find"; each stop field its own) was sent first: lanes
   *  of their own, so typing never supersedes a row's address lookup. */
  suggest(
    edition: string,
    query: string,
    center: { lon: number; lat: number },
    lane?: string,
  ): Promise<SuggestAnswer | Superseded>;
  /** What changed between two years' routes (Compare, Play): matched in the
   *  worker against each year's chains, once both editions' data is there.
   *  Resolves Superseded when a newer request in the same `lane` (default
   *  "changes") was sent first. */
  changes(req: ChangesRequest, lane?: string): Promise<RouteChanges | Superseded>;
  /** Drops `lane`'s plan and address query (a script's, whose program
   *  ended): each answers Superseded now, and the worker skips the plan if
   *  it has not run it yet. */
  cancel(lane: string): void;
  /** Reads an edition's roads again before its next plan (its disc changed). */
  forgetEdition(edition: string): void;
  /** Lets the worker drop everything it holds for a disc edition (its
   *  network, opened disc, index, address shards): the map no longer shows
   *  it (ruling 7: one disc edition at a time, plus the built-in). Work
   *  already sent on it — a script lane's plan included — finishes first;
   *  a later request on it sends its data again, and a later release lets
   *  that go too. Nothing is posted for an edition the worker was never
   *  sent. "base" is never released. True when a release went (or is
   *  queued behind the edition's data). */
  releaseEdition(edition: string): boolean;
  /** The history disc's former places (its `places.json.gz`), or null when
   *  the overlay is off. The worker indexes them once, apart from the
   *  editions, and every `former` query after this searches them: ask again
   *  to see a change. Re-sent to a respawned worker. */
  setHistoryPlaces(places: Blob | null): void;
  /** Tells the worker the discs of `editions` are not installed: the street
   *  index files it kept for them (street-store.ts) are removed. */
  forgetStreetIndexes(editions: readonly string[]): void;
  /** Ends the worker; a later call spawns a new one. */
  dispose(): void;
}

/** What an edition routes on: Detailed's routing roads (a gzipped JSON
 *  Blob), a street disc's files, or a transport disc's place index. */
export type EditionData =
  | { kind: "places"; places: Blob; bbox: [number, number, number, number] }
  | { kind: "ne"; roads: Blob }
  | { kind: "tiger"; files: TigerFiles }
  | null;

/** An edition's data for the worker; never asked for "base", whose roads
 *  the worker fetches. */
export type EditionRoads = (edition: string) => Promise<EditionData>;

interface Pending {
  resolve(v: never): void;
  reject(e: Error): void;
  /** What a newer request supersedes it by: "plan", "address:<lane>", "suggest:<lane>", "former:<lane>", or null. */
  lane: string | null;
  onPreview?: (coords: [number, number][]) => void;
}

/**
 * `debug` traces every handoff as `[atlas-route]` lines (the map passes
 * `localStorage["yore.atlas.routeDebug"]`): sends, replies with the worker's
 * own timing, supersessions, deaths. `addressDebug`
 * (`localStorage["yore.atlas.addressDebug"]`) logs each address query's
 * parse, states, candidates and filters, traced in the worker, as
 * `[atlas-address]` lines.
 */
export function createRouteClient(
  spawn: () => WorkerLike,
  debug = false,
  editionRoads?: EditionRoads,
  addressDebug = false,
): RouteClient {
  const dbg = (...a: unknown[]): void => {
    if (debug) console.debug("[atlas-route]", ...a);
  };
  const dbgAddress = (...a: unknown[]): void => {
    if (addressDebug) console.debug("[atlas-address]", ...a);
  };
  let worker: WorkerLike | null = null;
  let nextId = 1;
  const pending = new Map<number, Pending>();
  /** Editions whose roads this worker has been sent (or is being sent). */
  let posted = new Map<string, Promise<void>>();
  /** Editions whose data this worker was sent and not since released: a
   *  release is posted only for these (a respawned worker holds nothing). */
  let held = new Set<string>();

  function fail(err: Error): void {
    const all = [...pending.values()];
    pending.clear();
    worker?.terminate();
    worker = null;
    for (const p of all) p.reject(err);
  }

  /** The former places the worker holds (or will, once spawned). */
  let historyPlaces: Blob | null = null;

  function ensure(): WorkerLike {
    if (worker) return worker;
    const w = spawn();
    posted = new Map();
    held = new Set();
    w.onmessage = (e) => {
      const m = e.data as {
        id: number;
        result?: unknown;
        preview?: [number, number][];
        error?: string;
        ms?: number;
        buildMs?: number;
        trace?: string;
        addressTrace?: string[];
      };
      const p = pending.get(m.id);
      if (m.preview !== undefined) {
        p?.onPreview?.(m.preview);
        return;
      }
      dbg(
        "reply",
        m.id,
        m.error ?? `${String(m.ms?.toFixed(1))} ms`,
        m.buildMs ? `(network ${m.buildMs.toFixed(0)} ms)` : "",
        p ? "" : "(dropped: superseded)",
      );
      if (m.trace) dbg(m.trace);
      for (const line of m.addressTrace ?? []) dbgAddress(line);
      if (!p) return; // already superseded
      pending.delete(m.id);
      if (m.error !== undefined) p.reject(new Error(m.error));
      else p.resolve(m.result as never);
    };
    w.onerror = (e) => {
      const msg = (e as { message?: string } | null)?.message;
      dbg("worker died", msg);
      fail(new Error(`atlas route worker died${msg ? `: ${msg}` : ""}`));
    };
    worker = w;
    if (historyPlaces) w.postMessage({ type: "history", places: historyPlaces });
    return w;
  }

  /** Posts an edition's roads once per worker; null when none are needed. */
  function roadsFor(edition: string): Promise<void> | null {
    // The road-less map has no roads to send (and nothing plans on it).
    if (!editionRoads || edition === "base" || edition === NO_ROADS) return null;
    const w = ensure();
    let p = posted.get(edition);
    if (!p) {
      const t0 = performance.now();
      // A year's disc that cannot be read is said so (the worker refuses to
      // plan on it); Detailed's falls back to the built-in highways.
      let unreadable = false;
      held.add(edition);
      p = editionRoads(edition)
        .catch((err: unknown) => {
          unreadable = hasStreetFiles(edition);
          console.warn(
            unreadable
              ? `atlas: ${edition}'s roads could not be read; no directions on it`
              : `atlas: ${edition}'s roads could not be read; routing on the built-in highways`,
            err,
          );
          return null;
        })
        .then((data) => {
          dbg(
            "roads",
            edition,
            !data
              ? "none"
              : data.kind === "ne"
                ? `${String(data.roads.size)} B`
                : data.kind === "places"
                  ? "edition places"
                  : `TIGER ${String(data.files.year)}, streets.bin ${String(data.files.streets.size)} B`,
            `${(performance.now() - t0).toFixed(0)} ms`,
          );
          if (worker === w)
            w.postMessage({ type: "roads", edition, data, ...(unreadable ? { unreadable } : {}) });
        });
      posted.set(edition, p);
    }
    return p;
  }

  /** Answers every pending request in `lane` Superseded: a newer one replaces them. */
  function supersede(lane: string): void {
    for (const [id, p] of pending)
      if (p.lane === lane) {
        pending.delete(id);
        dbg("superseded", id);
        p.resolve(SUPERSEDED as never);
      }
  }

  function send<T>(
    message: object,
    lane: string | null,
    after?: Promise<void> | null,
    onPreview?: (coords: [number, number][]) => void,
  ): Promise<T> {
    const w = ensure();
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: never) => void, reject, lane, onPreview });
      dbg("send", id, (message as { type: string }).type, pending.size, "in flight");
      if (!after) {
        w.postMessage({ id, ...message });
        return;
      }
      // Sent once the roads are posted, unless replaced (or the worker died) meanwhile.
      void after.then(() => {
        if (pending.has(id) && worker === w) w.postMessage({ id, ...message });
      });
    });
  }

  return {
    plan(req, lane = "plan", onPreview) {
      // Older plans in the lane are no longer wanted: answer them now.
      supersede(lane);
      return send<PlanResult | Superseded>(
        { type: "plan", req, lane },
        lane,
        roadsFor(req.edition),
        onPreview,
      );
    },
    optimize(stops, edition = "base", avoid = NO_AVOID) {
      return send<number[]>({ type: "optimize", stops, edition, avoid }, null, roadsFor(edition));
    },
    index(edition = "base") {
      // Find on the road-less map searches the built-in places (ruling 2).
      const on = edition === NO_ROADS ? "base" : edition;
      return send<SearchIndex>({ type: "index", edition: on }, null, roadsFor(on));
    },
    address(edition, query, lane = "find") {
      const on = edition === NO_ROADS ? "base" : edition;
      supersede(`address:${lane}`);
      return send<AddressAnswer | Superseded>(
        { type: "address", edition: on, query, lane, debug: addressDebug },
        `address:${lane}`,
        // Only an edition with street files has addresses (the TIGER years and
        // the 1980 city maps): Detailed's roads are not read for one.
        hasStreetFiles(on) ? roadsFor(on) : null,
      );
    },
    suggest(edition, query, center, lane = "find") {
      supersede(`suggest:${lane}`);
      // No addresses off the street-file editions: nothing to ask.
      if (!hasStreetFiles(edition)) return Promise.resolve<SuggestAnswer>({ kind: "none", query });
      const t0 = performance.now();
      return send<SuggestAnswer | Superseded>(
        { type: "suggest", edition, query, center, lane, debug: addressDebug },
        `suggest:${lane}`,
        roadsFor(edition),
      ).then((r) => {
        // From the keystroke to the answer, waiting behind other work included.
        dbgAddress(
          `suggest ${JSON.stringify(query)} round trip ${(performance.now() - t0).toFixed(1)} ms` +
            (isSuperseded(r) ? " (superseded)" : ""),
        );
        return r;
      });
    },
    changes(req, lane = "changes") {
      supersede(`changes:${lane}`);
      const shown = roadsFor(req.shown.edition);
      const other = roadsFor(req.other.edition);
      return send<RouteChanges | Superseded>(
        { type: "changes", req, lane },
        `changes:${lane}`,
        Promise.all([shown, other]).then(() => undefined),
      );
    },
    regionalStreets(edition, query, limit, lane = "find") {
      const key = "regional:" + lane;
      supersede(key);
      return send<FormerAnswer | Superseded>(
        { type: "regional", edition, query, limit, lane },
        key,
        roadsFor(edition),
      );
    },
    former(query, limit, lane = "find") {
      supersede(`former:${lane}`);
      return send<FormerAnswer | null | Superseded>(
        { type: "former", query, limit, lane },
        `former:${lane}`,
      );
    },
    forgetStreetIndexes(editions) {
      if (editions.length) ensure().postMessage({ type: "streets-keep", gone: [...editions] });
    },
    cancel(lane) {
      supersede(lane);
      supersede(`address:${lane}`);
      supersede(`suggest:${lane}`);
      supersede(`former:${lane}`);
      supersede(`regional:${lane}`);
      worker?.postMessage({ type: "cancel", lane });
    },
    forgetEdition(edition) {
      posted.delete(edition);
    },
    releaseEdition(edition) {
      if (edition === "base" || edition === NO_ROADS) return false;
      const sent = posted.get(edition);
      posted.delete(edition);
      // Never sent to this worker (or already released): it holds nothing.
      const w = worker;
      if (!w || !held.delete(edition)) return false;
      const post = (): void => {
        // A later request on the edition sent its data again meanwhile: keep it.
        if (worker !== w || posted.has(edition)) {
          // Held again: the next release lets it go.
          if (worker === w) held.add(edition);
          dbg("release", edition, "skipped (sent again)");
          return;
        }
        dbg("release", edition);
        w.postMessage({ type: "release", edition });
      };
      // Behind its data still being read (and anything waiting on it), so the
      // release is never overtaken by the data it releases.
      if (sent) void sent.then(post);
      else post();
      return true;
    },
    setHistoryPlaces(places) {
      if (places === historyPlaces) return;
      historyPlaces = places;
      dbg("history places", places ? `${String(places.size)} bytes` : "off");
      // A worker not spawned yet gets them when it is.
      worker?.postMessage({ type: "history", places });
    },
    dispose() {
      fail(new Error("atlas route client disposed"));
    },
  };
}
