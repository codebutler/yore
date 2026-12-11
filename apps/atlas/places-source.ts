// places-source.ts — the Places disc on the page: the client of
// places-worker.ts (spec ruling 7), attached to the map as an overlay
// (data-source.ts `openOverlaySource`) and handed to the view for Find, the
// place card and the ribbon's profile (map-canvas.ts `onPlaces`).
//
// As an overlay it keeps `pois`, the points of interest of the screen's box:
// `refresh` asks for the screen box grown by half a screen on each side and
// snapped outward to POI_SNAP degrees once the view is narrower than
// POI_MAX_SPAN (a pan inside that box asks nothing), with the switches and year
// `setPois` last gave; an answer older than the last asked is dropped.
//
// A worker that dies or reports an error is terminated and respawned (the
// disc re-opened before the next request); after MAX_RESPAWNS failures with
// no answer between, the source stops: requests reject and `pois` empties.
//
// Lifetime: map-canvas.ts disposes the source when no map shows it. DOM-free.

import { createModuleWorker } from "../../sdk/lib/workers.ts";
import { MAX_RESPAWNS, type StreetWorkerLike } from "./street-source.ts";
import type {
  ParkOutlines,
  PlaceSearch,
  PlaceAnswer,
  PlaceCard,
  Poi,
  Profile,
} from "./places/model.ts";
import type { PoiKind } from "./places/format.ts";
import type { PlacesRequest } from "./places-worker.ts";

/** POIs draw once the view is at most this many degrees wide. */
export const POI_MAX_SPAN = 2.5;
/** The POI box snaps outward to this many degrees. */
const POI_SNAP = 0.25;
/** Park polygon outlines draw once the view is at most this many degrees wide. */
export const PARKS_MAX_SPAN = 15;
/** The parks box snaps outward to this many degrees. */
const PARKS_SNAP = 0.5;

export interface PlacesFiles {
  features: Blob;
  elevation: Blob;
  parks?: Blob;
}

function coversBox(
  asked: { box: [number, number, number, number]; with: string } | null,
  lastKey: string,
  asking: string,
  screen: readonly [number, number, number, number],
): boolean {
  return (
    asked !== null &&
    lastKey !== "" &&
    asked.with === asking &&
    asked.box[0] <= screen[0] &&
    asked.box[1] <= screen[1] &&
    asked.box[2] >= screen[2] &&
    asked.box[3] >= screen[3]
  );
}

function snapBox(
  screen: readonly [number, number, number, number],
  step: number,
): [number, number, number, number] {
  const snap = (v: number, up: boolean) => (up ? Math.ceil(v / step) : Math.floor(v / step)) * step;
  const gx = (screen[2] - screen[0]) / 2;
  const gy = (screen[3] - screen[1]) / 2;
  return [
    snap(screen[0] - gx, false),
    snap(screen[1] - gy, false),
    snap(screen[2] + gx, true),
    snap(screen[3] + gy, true),
  ];
}

/** What a card lookup answers: the feature (or none) and the grid's metres there. */
export interface CardAnswer {
  card: PlaceCard | null;
  ground: number | null;
}

/** The Places disc's queries, as the view uses them. */
export interface PlacesClient {
  search(s: Omit<PlaceSearch, "along">, coalesce?: boolean): Promise<PlaceAnswer>;
  /** The route the along-route filter and the profile measure against (null forgets it). */
  setRoute(line: [number, number][] | null): Promise<void>;
  card(q: {
    lon: number;
    lat: number;
    id?: string;
    name?: string;
    year: number | null;
  }): Promise<CardAnswer>;
  /** The elevation profile of a route's line (null for fewer than two points). */
  profile(line: [number, number][]): Promise<Profile | null>;
}

type Unproject = (sx: number, sy: number) => [number, number];

function spawnPlacesWorker(): StreetWorkerLike {
  const w = createModuleWorker(new URL("./places-worker.ts", import.meta.url));
  return {
    postMessage: (m) => {
      w.postMessage(m);
    },
    terminate: () => {
      void w.terminate();
    },
    set onmessage(fn: ((e: { data: unknown }) => void) | null) {
      w.onmessage =
        fn &&
        ((e) => {
          fn({ data: e.data });
        });
    },
    set onerror(fn: ((e: unknown) => void) | null) {
      w.onerror =
        fn &&
        ((e) => {
          e.preventDefault();
          fn(e.message);
        });
    },
  };
}

export class PlacesSource implements PlacesClient {
  onLoad?: () => void;
  signature = "places:0";
  pois: readonly Poi[] = [];
  parks: ParkOutlines | null = null;
  readonly land: never[] = [];
  readonly water: never[] = [];
  readonly rivers: never[] = [];
  /** The client the view asks (map-canvas.ts reads it off the overlay). */
  get places(): PlacesClient {
    return this;
  }
  get alive(): boolean {
    return !this.#disposed && !this.#stopped;
  }
  readonly #files: PlacesFiles;
  readonly #spawn: () => StreetWorkerLike;
  readonly #debug: boolean;
  #worker: StreetWorkerLike | null = null;
  #opened: Promise<unknown> | null = null;
  #next = 1;
  readonly #pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  #failures = 0;
  /** A worker died since the last open: the next one is given the route again. */
  #lost = false;
  #stopped = false;
  #disposed = false;
  #kinds: PoiKind[] = [];
  #year: number | null = null;
  #route: [number, number][] | null = null;
  /** The last setRoute's post: a search waits for it, so it is measured
   *  against the route the page set in the same turn. */
  #routeDone: Promise<unknown> = Promise.resolve();
  #asked = "";
  #searchSeq = 0;
  /** The box the last POI answer was asked for, and what it was asked with. */
  #askedBox: { box: [number, number, number, number]; with: string } | null = null;
  #poiSeq = 0;
  #askedParks = "";
  #askedParksBox: { box: [number, number, number, number]; with: string } | null = null;
  #parkSeq = 0;
  #last: { W: number; H: number; unproject: Unproject } | null = null;

  constructor(
    files: PlacesFiles,
    spawn: () => StreetWorkerLike = spawnPlacesWorker,
    debug = false,
  ) {
    this.#files = files;
    this.#spawn = spawn;
    this.#debug = debug;
  }

  #open(): Promise<unknown> {
    if (this.#opened) return this.#opened;
    const w = this.#spawn();
    this.#worker = w;
    w.onmessage = (e) => {
      if (this.#worker !== w) return;
      const d = e.data as { id: number; result?: unknown; error?: string };
      const p = this.#pending.get(d.id);
      if (!p) return;
      this.#pending.delete(d.id);
      if (d.error !== undefined) p.reject(new Error(d.error));
      else {
        this.#failures = 0;
        p.resolve(d.result);
      }
    };
    w.onerror = (err) => {
      if (this.#worker === w) this.#fail(err);
    };
    this.#opened = this.#post({
      type: "open",
      features: this.#files.features,
      elevation: this.#files.elevation,
      ...(this.#files.parks ? { parks: this.#files.parks } : {}),
      debug: this.#debug,
    }).then(async (v) => {
      // A respawned worker gets back the route its predecessor held.
      if (this.#lost && this.#route) await this.#post({ type: "route", line: this.#route });
      this.#lost = false;
      return v;
    });
    return this.#opened;
  }

  #fail(err: unknown): void {
    console.warn("atlas: the places worker failed", err);
    this.#worker?.terminate();
    this.#worker = null;
    this.#opened = null;
    this.#lost = true;
    for (const p of this.#pending.values()) p.reject(new Error("atlas: the places worker failed"));
    this.#pending.clear();
    if (++this.#failures > MAX_RESPAWNS) {
      this.#stopped = true;
      this.pois = [];
      this.parks = null;
      console.warn("atlas: the places worker keeps failing; Places is off until Atlas restarts");
    }
  }

  #post(m: PlacesRequest): Promise<unknown> {
    const w = this.#worker;
    if (!w) return Promise.reject(new Error("atlas: no places worker"));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      // The request rides under `req`: a card's own `id` (a Find hit's) must
      // not overwrite the message's.
      w.postMessage({ id, req: m });
    });
  }

  async #ask<T>(m: PlacesRequest): Promise<T> {
    if (this.#disposed || this.#stopped) throw new Error("atlas: Places is off");
    await this.#open();
    return (await this.#post(m)) as T;
  }

  async search(s: Omit<PlaceSearch, "along">, coalesce = true): Promise<PlaceAnswer> {
    const seq = coalesce ? ++this.#searchSeq : null;
    // A route set in this same turn (another effect of the same change) goes first.
    await Promise.resolve();
    await this.#routeDone.catch(() => undefined);
    // A newer search asked meanwhile: this one is never posted (a full scan
    // per keystroke would queue in the worker). Its asker drops it as stale.
    if (seq !== null && seq !== this.#searchSeq) return { hits: [], total: 0, category: null };
    return this.#ask<PlaceAnswer>({ type: "search", search: s });
  }
  async setRoute(line: [number, number][] | null): Promise<void> {
    this.#route = line;
    const done = this.#ask<null>({ type: "route", line });
    this.#routeDone = done;
    await done;
  }
  card(q: {
    lon: number;
    lat: number;
    id?: string;
    name?: string;
    year: number | null;
  }): Promise<CardAnswer> {
    return this.#ask<CardAnswer>({ type: "card", ...q });
  }
  profile(line: [number, number][]): Promise<Profile | null> {
    return this.#ask<Profile | null>({ type: "profile", line });
  }

  #bumpSignature(): void {
    this.signature = this.#parkSeq
      ? `places:${String(this.#poiSeq)}:${String(this.#parkSeq)}`
      : `places:${String(this.#poiSeq)}`;
  }

  /** Which POI switches are on and the map's year (null: a modern map); asks again. */
  setPois(kinds: ReadonlySet<PoiKind>, year: number | null): void {
    this.#kinds = [...kinds].sort();
    this.#year = year;
    this.#asked = "";
    this.#askedParks = "";
    if (this.#last) this.refresh(this.#last.W, this.#last.H, this.#last.unproject);
  }

  refresh(W: number, H: number, unproject: Unproject): void {
    this.#last = { W, H, unproject };
    if (this.#disposed || this.#stopped) return;
    const [w0, n0] = unproject(0, 0);
    const [e0, s0] = unproject(W, H);
    const span = Math.abs(e0 - w0);
    const screen: [number, number, number, number] = [
      Math.min(w0, e0),
      Math.min(s0, n0),
      Math.max(w0, e0),
      Math.max(s0, n0),
    ];
    this.#refreshPois(screen, span);
    this.#refreshParks(screen, span);
  }

  #refreshPois(screen: readonly [number, number, number, number], span: number): void {
    if (span > POI_MAX_SPAN || this.#kinds.length === 0) {
      this.#asked = "";
      this.#poiSeq++;
      if (this.pois.length) {
        this.pois = [];
        this.#bumpSignature();
        this.onLoad?.();
      }
      return;
    }
    const asking = `${this.#kinds.join(",")}|${String(this.#year)}`;
    // A pan inside the box last asked for asks nothing: that answer covers
    // the screen, so the map shifts instead of rebuilding.
    if (coversBox(this.#askedBox, this.#asked, asking, screen)) return;
    const box = snapBox(screen, POI_SNAP);
    const key = `${box.join(",")}|${asking}`;
    if (key === this.#asked) return;
    this.#asked = key;
    this.#askedBox = { box, with: asking };
    const seq = ++this.#poiSeq;
    this.#ask<Poi[]>({ type: "pois", box, kinds: this.#kinds, year: this.#year }).then(
      (pois) => {
        if (seq !== this.#poiSeq || this.#disposed) return;
        this.pois = pois;
        this.#bumpSignature();
        this.onLoad?.();
      },
      (err: unknown) => {
        if (seq === this.#poiSeq) this.#asked = "";
        if (!this.#disposed) console.warn("atlas: points of interest could not be read", err);
      },
    );
  }

  #refreshParks(screen: readonly [number, number, number, number], span: number): void {
    if (!this.#files.parks) return;
    if (span > PARKS_MAX_SPAN || !this.#kinds.includes("parks")) {
      this.#askedParks = "";
      this.#parkSeq++;
      if (this.parks !== null) {
        this.parks = null;
        this.#bumpSignature();
        this.onLoad?.();
      }
      return;
    }
    const includeLocal = span <= POI_MAX_SPAN;
    const asking = `${String(this.#year)}|${includeLocal ? "1" : "0"}`;
    if (coversBox(this.#askedParksBox, this.#askedParks, asking, screen)) return;
    const box = snapBox(screen, PARKS_SNAP);
    const key = `${box.join(",")}|${asking}`;
    if (key === this.#askedParks) return;
    this.#askedParks = key;
    this.#askedParksBox = { box, with: asking };
    const seq = ++this.#parkSeq;
    this.#ask<ParkOutlines>({ type: "parks", box, year: this.#year, includeLocal }).then(
      (parks) => {
        if (seq !== this.#parkSeq || this.#disposed) return;
        this.parks = parks;
        this.#bumpSignature();
        this.onLoad?.();
      },
      (err: unknown) => {
        if (seq === this.#parkSeq) this.#askedParks = "";
        if (!this.#disposed) console.warn("atlas: park outlines could not be read", err);
      },
    );
  }

  dispose(): void {
    this.#disposed = true;
    this.#worker?.terminate();
    this.#worker = null;
    for (const p of this.#pending.values()) p.reject(new Error("atlas: Places was closed"));
    this.#pending.clear();
    this.pois = [];
    this.parks = null;
  }
}

/** Opens the Places disc's files as a source (the worker spawns on first use). */
export function openPlacesSource(files: PlacesFiles, debug = false): PlacesSource {
  return new PlacesSource(files, spawnPlacesWorker, debug);
}
