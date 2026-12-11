// businesses-source.ts — the Businesses disc on the page: the client of
// businesses-worker.ts (spec ruling 8), attached to the map as an overlay
// (data-source.ts `openOverlaySource`) and handed to the view for Find and
// the place card (map-canvas.ts `onBusinesses`).
//
// As an overlay it keeps `bizMarks`, the businesses the map's year shows in
// the screen's box: `refresh` asks for the screen box grown by half a screen
// each way, snapped outward to MARK_SNAP degrees, once the view is narrower
// than BIZ_MAX_SPAN (a pan inside that box asks nothing); an answer older
// than the last asked is dropped. Off a year's map (a modern map) it shows
// none (spec ruling 7).
//
// A worker that dies or reports an error is terminated and respawned; after
// MAX_RESPAWNS failures with no answer between, the source stops. DOM-free.

import { createModuleWorker } from "../../sdk/lib/workers.ts";
import { MAX_RESPAWNS, type StreetWorkerLike } from "./street-source.ts";
import type { BizMark, BusinessAnswer, BusinessCard, BusinessSearch } from "./businesses/model.ts";
import type { BusinessesMeta } from "./businesses/format.ts";
import type { BusinessesRequest } from "./businesses-worker.ts";

/** Businesses draw once the view is at most this many degrees wide (about zoom 13). */
export const BIZ_MAX_SPAN = 0.16;
/** The asked box snaps outward to this many degrees. */
const MARK_SNAP = 0.02;

/** A card lookup's answer: the business and its id, or null when none is there. */
export type BusinessCardAnswer = { card: BusinessCard; id: string } | null;

/** The Businesses disc's queries, as the view uses them. */
export interface BusinessesClient {
  search(s: BusinessSearch, coalesce?: boolean): Promise<BusinessAnswer>;
  card(q: {
    id?: string;
    lon: number;
    lat: number;
    year: number | null;
  }): Promise<BusinessCardAnswer>;
  /** Whether the map draws businesses now (the switch on, a year's map, zoomed in): What's Here? asks only then. */
  readonly showing: boolean;
}

type Unproject = (sx: number, sy: number) => [number, number];

function spawnBusinessesWorker(): StreetWorkerLike {
  const w = createModuleWorker(new URL("./businesses-worker.ts", import.meta.url));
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

export class BusinessesSource implements BusinessesClient {
  onLoad?: () => void;
  signature = "businesses:0";
  bizMarks: readonly BizMark[] = [];
  readonly land: never[] = [];
  readonly water: never[] = [];
  readonly rivers: never[] = [];
  /** The client the view asks (map-canvas.ts reads it off the overlay). */
  get businesses(): BusinessesClient {
    return this;
  }
  get alive(): boolean {
    return !this.#disposed && !this.#stopped;
  }
  readonly #tiles: Blob;
  readonly #meta: BusinessesMeta;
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
  #stopped = false;
  #disposed = false;
  #on = false;
  #year: number | null = null;
  #asked = "";
  #askedBox: { box: [number, number, number, number]; with: string } | null = null;
  #seq = 0;
  #searchSeq = 0;
  #last: { W: number; H: number; unproject: Unproject } | null = null;
  #showing = false;
  get showing(): boolean {
    return this.#showing;
  }

  constructor(
    tiles: Blob,
    meta: BusinessesMeta,
    spawn: () => StreetWorkerLike = spawnBusinessesWorker,
    debug = false,
  ) {
    this.#tiles = tiles;
    this.#meta = meta;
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
      tiles: this.#tiles,
      meta: this.#meta,
      debug: this.#debug,
    });
    return this.#opened;
  }

  #fail(err: unknown): void {
    console.warn("atlas: the businesses worker failed", err);
    this.#worker?.terminate();
    this.#worker = null;
    this.#opened = null;
    for (const p of this.#pending.values())
      p.reject(new Error("atlas: the businesses worker failed"));
    this.#pending.clear();
    if (++this.#failures > MAX_RESPAWNS) {
      this.#stopped = true;
      this.bizMarks = [];
      console.warn(
        "atlas: the businesses worker keeps failing; Businesses is off until Atlas restarts",
      );
    }
  }

  #post(m: BusinessesRequest): Promise<unknown> {
    const w = this.#worker;
    if (!w) return Promise.reject(new Error("atlas: no businesses worker"));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      w.postMessage({ id, req: m });
    });
  }

  async #ask<T>(m: BusinessesRequest): Promise<T> {
    if (this.#disposed || this.#stopped) throw new Error("atlas: Businesses is off");
    await this.#open();
    return (await this.#post(m)) as T;
  }

  async search(s: BusinessSearch, coalesce = true): Promise<BusinessAnswer> {
    const seq = coalesce ? ++this.#searchSeq : null;
    await Promise.resolve();
    // A newer search asked meanwhile: this one is never posted.
    if (seq !== null && seq !== this.#searchSeq) return { hits: [], total: 0, category: null };
    return this.#ask({ type: "search", search: s, interactive: coalesce });
  }

  card(q: {
    id?: string;
    lon: number;
    lat: number;
    year: number | null;
  }): Promise<BusinessCardAnswer> {
    return this.#ask({ type: "card", ...q });
  }

  /** Whether the Businesses switch is on, and the map's year (null: a modern map); asks again. */
  setBusinesses(on: boolean, year: number | null): void {
    this.#on = on;
    this.#year = year;
    this.#asked = "";
    if (this.#last) this.refresh(this.#last.W, this.#last.H, this.#last.unproject);
  }

  refresh(W: number, H: number, unproject: Unproject): void {
    this.#last = { W, H, unproject };
    if (this.#disposed || this.#stopped) return;
    const [w0, n0] = unproject(0, 0);
    const [e0, s0] = unproject(W, H);
    const wide = Math.abs(e0 - w0) > BIZ_MAX_SPAN;
    this.#showing = !wide && this.#on && this.#year !== null;
    if (!this.#showing) {
      this.#asked = "";
      this.#seq++;
      if (this.bizMarks.length) {
        this.bizMarks = [];
        this.signature = `businesses:${String(this.#seq)}`;
        this.onLoad?.();
      }
      return;
    }
    const screen: [number, number, number, number] = [
      Math.min(w0, e0),
      Math.min(s0, n0),
      Math.max(w0, e0),
      Math.max(s0, n0),
    ];
    const asking = String(this.#year);
    const had = this.#askedBox;
    if (
      had &&
      this.#asked !== "" &&
      had.with === asking &&
      had.box[0] <= screen[0] &&
      had.box[1] <= screen[1] &&
      had.box[2] >= screen[2] &&
      had.box[3] >= screen[3]
    )
      return;
    const snap = (v: number, up: boolean) =>
      (up ? Math.ceil(v / MARK_SNAP) : Math.floor(v / MARK_SNAP)) * MARK_SNAP;
    const gx = (screen[2] - screen[0]) / 2;
    const gy = (screen[3] - screen[1]) / 2;
    const box: [number, number, number, number] = [
      snap(screen[0] - gx, false),
      snap(screen[1] - gy, false),
      snap(screen[2] + gx, true),
      snap(screen[3] + gy, true),
    ];
    const key = `${box.join(",")}|${asking}`;
    if (key === this.#asked) return;
    this.#asked = key;
    this.#askedBox = { box, with: asking };
    const seq = ++this.#seq;
    this.#ask<BizMark[]>({ type: "marks", box, year: this.#year }).then(
      (marks) => {
        if (seq !== this.#seq || this.#disposed) return;
        this.bizMarks = marks;
        this.signature = `businesses:${String(seq)}`;
        this.onLoad?.();
      },
      (err: unknown) => {
        if (seq === this.#seq) this.#asked = "";
        if (!this.#disposed) console.warn("atlas: businesses could not be read", err);
      },
    );
  }

  dispose(): void {
    this.#disposed = true;
    this.#worker?.terminate();
    this.#worker = null;
    for (const p of this.#pending.values()) p.reject(new Error("atlas: Businesses was closed"));
    this.#pending.clear();
    this.bizMarks = [];
  }
}

/** Opens the Businesses disc's tile file as a source (the worker spawns on first use). */
export function openBusinessesSource(
  tiles: Blob,
  meta: BusinessesMeta,
  debug = false,
): BusinessesSource {
  return new BusinessesSource(tiles, meta, spawnBusinessesWorker, debug);
}
