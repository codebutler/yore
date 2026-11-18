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
// Lifetime: map-canvas.ts disposes the source when it stops showing its
// dataset; nothing else does. DOM-free.

import type { LineBatch } from "./tiger/lines.ts";
import type { StreetClass } from "./tiger/streets.ts";
import { zoomFor } from "./street-draw.ts";
import type { ViewStats } from "./street-worker.ts";

/** The slice of Worker the source uses. */
export interface StreetWorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  set onmessage(fn: ((e: { data: unknown }) => void) | null);
  set onerror(fn: ((e: unknown) => void) | null);
}

export interface StreetSourceFiles {
  streets: Blob;
  lines: Blob;
  places: Blob;
  classes: StreetClass[];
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
      stats?: ViewStats;
    }
  | { type: "error"; seq: number; message: string };

interface View {
  seq: number;
  box: [number, number, number, number];
  z: number;
}

function spawnStreetWorker(): StreetWorkerLike {
  const w = new Worker(new URL("./street-worker.ts", import.meta.url), { type: "module" });
  return {
    postMessage: (m) => {
      w.postMessage(m);
    },
    terminate: () => {
      w.terminate();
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

export class StreetSource {
  onLoad?: () => void;
  signature: string;
  readonly roads: never[] = [];
  cities: StreetCity[] = [];
  batches: readonly LineBatch[] = [];
  readonly #files: StreetSourceFiles;
  readonly #edition: string;
  readonly #spawn: () => StreetWorkerLike;
  readonly #debug: boolean;
  readonly #warn: (...args: unknown[]) => void;
  #worker: StreetWorkerLike | null = null;
  #seq = 0;
  #answered = 0;
  #key = "";
  #last: View | null = null;
  #failures = 0;
  #stopped = false;
  #disposed = false;
  #ready: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(
    files: StreetSourceFiles,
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
    const { streets, lines, places, classes } = this.#files;
    w.postMessage({ type: "open", streets, lines, places, classes, debug: this.#debug });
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
    this.#answered = m.seq;
    this.batches = m.batches;
    this.cities = m.landmarks.map((l) => ({ lon: l.lon, lat: l.lat, name: l.name, pop: 0 }));
    this.signature = `${this.#edition}:${String(m.seq)}`;
    if (this.#debug && m.stats)
      console.debug(
        "[atlas-street]",
        `seq ${String(m.seq)} z ${String(this.#last?.z ?? "?")}`,
        JSON.stringify(m.stats),
      );
    this.onLoad?.();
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
    this.#warn("[atlas-street] street worker failed:", message);
    if (++this.#failures > MAX_RESPAWNS) {
      this.#stopped = true;
      return;
    }
    this.#open();
    if (this.#last) this.#post(this.#last.box, this.#last.z);
  }

  #post(box: [number, number, number, number], z: number): void {
    if (!this.#worker) return;
    const view: View = { seq: ++this.#seq, box, z };
    this.#last = view;
    this.#worker.postMessage({ type: "view", seq: view.seq, box, z });
  }

  /** Asks for the view: the screen grown by `margin` of its size on every side. */
  refresh(W: number, H: number, unproject: Unproject, margin = 0): void {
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
    const key = `${String(z)}|${String(w)}|${String(s)}|${String(e)}|${String(n)}`;
    if (key === this.#key) return;
    this.#key = key;
    if (this.#stopped) {
      // A changed view tries again.
      this.#stopped = false;
      this.#failures = 0;
      this.#open();
    }
    this.#post([w * g, s * g, e * g, n * g], z);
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
  files: StreetSourceFiles,
  editionId: string,
  spawn: () => StreetWorkerLike = spawnStreetWorker,
  options: StreetSourceOptions = {},
): Promise<StreetSource> {
  const src = new StreetSource(files, editionId, spawn, options);
  await src.start();
  return src;
}
