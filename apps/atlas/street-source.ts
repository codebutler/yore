// street-source.ts — a street disc's map source on the page: the client of
// street-worker.ts. It satisfies map-canvas.ts's tiled-source contract
// (`refresh`, `onLoad`, `signature`, `roads`, `cities`) and adds `batches`,
// the worker's last answer, which the engine projects and strokes.
//
// `refresh` asks for the screen box grown by the engine's build margin,
// snapped outward to 1/8 of the screen at the integer zoom, and posts only
// when that box or the zoom changed. An answer older than the last posted
// view is dropped, as is anything after `dispose()` (an edition switch: each
// edition has its own source and worker, so nothing is drawn into another
// edition) or from a worker that has been replaced. A worker that dies or
// reports an error is terminated, respawned, re-opened and asked the last
// view again; after MAX_RESPAWNS failures in a row with no answer it stops
// until the next changed view.
//
// An answer is not shown the moment it arrives when the answer already shown
// still covers the screen at the same zoom: it is held, so a pan does not
// rebuild the map once per granule. A held answer is shown (adopted) when
// the screen leaves the shown answer's box (`refresh`, inside the draw that
// rebuilds), or when the engine rebuilds for another reason and the held
// answer covers the screen (`adoptHeld`). `signature` changes only when an
// answer is adopted. A held answer is dropped on dispose, on a worker
// failure, and when a view at another zoom is posted.
//
// Lifetime: map-canvas.ts disposes the source when it stops showing its
// dataset; nothing else does. DOM-free.

import { createModuleWorker } from "../../sdk/lib/workers.ts";
import { US_LONGITUDE_SCALE } from "./projection.ts";
import type { LineBatch } from "./tiger/lines.ts";
import { zoomFor } from "./street-draw.ts";
import type { RoadLabel, StreetFiles, ViewStats } from "./street-worker.ts";

/** The slice of Worker the source uses. */
export interface StreetWorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  set onmessage(fn: ((e: { data: unknown }) => void) | null);
  set onerror(fn: ((e: unknown) => void) | null);
}

/** How a source is opened beyond its files: the debug log, and where warnings go (tests capture them). */
export interface StreetSourceOptions {
  debug?: boolean;
  warn?: (...args: unknown[]) => void;
}

/** Failures in a row (no answer between) before the source stops respawning. */
export const MAX_RESPAWNS = 3;
/** The box snaps to this fraction of the screen. */
const GRANULES = 8;

type Unproject = (sx: number, sy: number) => [number, number];
type Box = [number, number, number, number];

interface StreetCity {
  lon: number;
  lat: number;
  name: unknown;
  pop: number;
}

type OutMessage =
  | { type: "ready" }
  | {
      type: "roads";
      seq: number;
      batches: LineBatch[];
      landmarks: { lon: number; lat: number; name: string }[];
      roadLabels?: RoadLabel[];
      stats?: ViewStats;
    }
  | { type: "error"; seq: number; message: string };

interface View {
  factor: number;
  seq: number;
  box: Box;
  z: number;
}

type RoadsMessage = Extract<OutMessage, { type: "roads" }>;

/** Whether `box` holds all of `inner` ([w, s, e, n] in degrees). */
function contains(box: Box, inner: Box): boolean {
  return box[0] <= inner[0] && box[1] <= inner[1] && box[2] >= inner[2] && box[3] >= inner[3];
}

function spawnStreetWorker(): StreetWorkerLike {
  const w = createModuleWorker(new URL("./street-worker.ts", import.meta.url));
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

/** One answer, for the engine's pan trace (pan-trace.ts). */
export interface StreetAnswerInfo {
  /** Post to answer on the page's clock (ms). */
  roundTrip: number;
  /** The worker's own time for the view (ms). */
  workerMs: number;
  points: number;
  held: boolean;
}

export class StreetSource {
  onLoad?: () => void;
  /** Each answer that will be held or shown (the engine sets it while tracing). */
  onAnswer?: (info: StreetAnswerInfo) => void;
  signature: string;
  readonly roads: never[] = [];
  cities: StreetCity[] = [];
  roadLabels: RoadLabel[] = [];
  batches: readonly LineBatch[] = [];
  readonly #files: StreetFiles;
  readonly #edition: string;
  readonly #spawn: () => StreetWorkerLike;
  readonly #debug: boolean;
  readonly #warn: (...args: unknown[]) => void;
  #worker: StreetWorkerLike | null = null;
  #seq = 0;
  #answered = 0;
  #key = "";
  #last: View | null = null;
  // When the last view was posted (page clock), for onAnswer's round trip.
  #postedAt = 0;
  // The view of the answer shown, an answer held back, and the screen (no
  // margin) at the zoom of the last refresh.
  #shown: View | null = null;
  #held: { view: View; m: RoadsMessage } | null = null;
  #screen: { factor: number; box: Box; z: number } | null = null;
  #failures = 0;
  #stopped = false;
  #disposed = false;
  #ready: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(
    files: StreetFiles,
    editionId: string,
    spawn: () => StreetWorkerLike,
    options: StreetSourceOptions = {},
  ) {
    this.#files = files;
    this.#edition = editionId;
    this.#spawn = spawn;
    this.#debug = options.debug ?? false;
    this.#warn =
      options.warn ??
      ((...args) => {
        console.warn(...args);
      });
    this.signature = `${editionId}:0`;
  }

  /** Spawns and opens the worker; resolves on its first `ready`. */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#ready = { resolve, reject };
      this.#open();
    });
  }

  #open(): void {
    const w = this.#spawn();
    this.#worker = w;
    w.onmessage = (e) => {
      if (w === this.#worker && !this.#disposed) this.#receive(e.data as OutMessage);
    };
    w.onerror = (e) => {
      if (w === this.#worker && !this.#disposed) this.#fail(String(e));
    };
    w.postMessage({ type: "open", ...this.#files, debug: this.#debug });
  }

  #receive(m: OutMessage): void {
    if (m.type === "ready") {
      const r = this.#ready;
      this.#ready = null;
      r?.resolve();
      return;
    }
    if (m.type === "error") {
      // A stale view's error is no reason to throw the worker away.
      if (m.seq >= 0 && m.seq < this.#seq) return;
      this.#fail(m.message);
      return;
    }
    if (m.seq < this.#seq) return;
    this.#failures = 0;
    const view = this.#last;
    if (!view) return;
    if (this.#debug && m.stats)
      console.debug(
        "[atlas-street]",
        `seq ${String(m.seq)} z ${String(view.z)}`,
        JSON.stringify(m.stats),
      );
    const held = this.#covers(this.#shown);
    this.onAnswer?.({
      roundTrip: performance.now() - this.#postedAt,
      workerMs: m.stats?.ms ?? 0,
      points: m.stats?.points ?? 0,
      held,
    });
    if (held) {
      // The map already has what the screen shows: keep this for the next rebuild.
      this.#held = { view, m };
      if (this.#debug) console.debug("[atlas-street]", `hold seq ${String(m.seq)}`);
      return;
    }
    this.#adopt(view, m);
    this.onLoad?.();
  }

  /** Whether `view`'s answer covers the screen of the last refresh at its zoom. */
  #covers(view: View | null): boolean {
    const screen = this.#screen;
    return (
      !!view &&
      !!screen &&
      view.z === screen.z &&
      view.factor === screen.factor &&
      contains(view.box, screen.box)
    );
  }

  #adopt(view: View, m: RoadsMessage): void {
    this.#held = null;
    this.#shown = view;
    this.#answered = m.seq;
    this.batches = m.batches;
    this.roadLabels = m.roadLabels ?? [];
    this.cities = m.landmarks.map((l) => ({ lon: l.lon, lat: l.lat, name: l.name, pop: 0 }));
    this.signature = `${this.#edition}:${String(m.seq)}`;
    if (this.#debug) console.debug("[atlas-street]", `show seq ${String(m.seq)}`);
  }

  /** Shows the held answer when it covers the screen: the engine calls this
   *  when it rebuilds the map anyway. True when `signature` changed. */
  adoptHeld(): boolean {
    const held = this.#held;
    if (this.#disposed || !held || !this.#covers(held.view)) return false;
    this.#adopt(held.view, held.m);
    return true;
  }

  #fail(message: string): void {
    this.#worker?.terminate();
    this.#worker = null;
    const r = this.#ready;
    if (r) {
      // The first open failed: the disc cannot be drawn.
      this.#ready = null;
      this.#disposed = true;
      r.reject(new Error(`street worker: ${message}`));
      return;
    }
    this.#held = null;
    this.#warn("[atlas-street] street worker failed:", message);
    if (++this.#failures > MAX_RESPAWNS) {
      this.#stopped = true;
      return;
    }
    this.#open();
    if (this.#last) this.#post(this.#last.box, this.#last.z, this.#last.factor);
  }

  #post(box: Box, z: number, factor: number): void {
    if (!this.#worker) return;
    // An answer held for another zoom never shows: the new view's answer replaces it.
    if (this.#held && this.#held.view.z !== z) this.#held = null;
    const view: View = { factor, seq: ++this.#seq, box, z };
    this.#last = view;
    this.#postedAt = performance.now();
    this.#worker.postMessage({
      type: "view",
      seq: view.seq,
      box,
      z,
      ...(factor === US_LONGITUDE_SCALE ? {} : { factor }),
    });
  }

  /** Asks for the view: the screen grown by `margin` of its size on every side. */
  refresh(
    W: number,
    H: number,
    unproject: Unproject,
    margin = 0,
    factor = US_LONGITUDE_SCALE,
  ): void {
    if (this.#disposed) return;
    const z = zoomFor(W, unproject(W, 0)[0] - unproject(0, 0)[0]);
    const mx = W * margin;
    const my = H * margin;
    const corners = [
      unproject(-mx, -my),
      unproject(W + mx, -my),
      unproject(-mx, H + my),
      unproject(W + mx, H + my),
    ];
    const lons = corners.map((c) => c[0]);
    const lats = corners.map((c) => c[1]);
    // One granule: an eighth of the screen's width at the integer zoom.
    const g = (Math.max(1, W) / GRANULES) * (360 / (256 * 2 ** z));
    const w = Math.floor(Math.min(...lons) / g);
    const e = Math.ceil(Math.max(...lons) / g);
    const s = Math.floor(Math.min(...lats) / g);
    const n = Math.ceil(Math.max(...lats) / g);
    const sx = [unproject(0, 0), unproject(W, 0), unproject(0, H), unproject(W, H)];
    this.#screen = {
      factor,
      box: [
        Math.min(...sx.map((c) => c[0])),
        Math.min(...sx.map((c) => c[1])),
        Math.max(...sx.map((c) => c[0])),
        Math.max(...sx.map((c) => c[1])),
      ],
      z,
    };
    // The screen left the shown answer: show the held one in this draw.
    const held = this.#held;
    if (held && held.view.z === z && held.view.factor === factor && !this.#covers(this.#shown))
      this.#adopt(held.view, held.m);
    const key = `${String(factor)}|${String(z)}|${String(w)}|${String(s)}|${String(e)}|${String(n)}`;
    if (key === this.#key) return;
    this.#key = key;
    if (this.#stopped) {
      // A changed view tries again.
      this.#stopped = false;
      this.#failures = 0;
      this.#open();
    }
    this.#post([w * g, s * g, e * g, n * g], z, factor);
  }

  /** The last answered view's seq (tests, debug). */
  get answered(): number {
    return this.#answered;
  }

  /** Ends the worker; later calls do nothing. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.onLoad = undefined;
    this.#held = null;
    const w = this.#worker;
    this.#worker = null;
    if (w) {
      w.onmessage = null;
      w.onerror = null;
      w.terminate();
    }
    const r = this.#ready;
    this.#ready = null;
    r?.reject(new Error("street source disposed"));
  }
}

/** Opens a street disc's map source: spawns its worker and waits for it to open the files. */
export async function openStreetSource(
  files: StreetFiles,
  editionId: string,
  spawn: () => StreetWorkerLike = spawnStreetWorker,
  options: StreetSourceOptions = {},
): Promise<StreetSource> {
  const src = new StreetSource(files, editionId, spawn, options);
  await src.start();
  return src;
}
