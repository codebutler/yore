// topo-source.ts — the Historical Topo disc's client of topo-worker.ts,
// satisfying map-canvas.ts's overlay-source contract so raster topo quads
// load off the main thread for the active viewport and year. DOM-free.

import { createModuleWorker } from "../../sdk/lib/workers.ts";
import { MAX_RESPAWNS, type StreetWorkerLike } from "./street-source.ts";
import type { TopoRequest, TopoTileFrame } from "./topo-worker.ts";

/** Topo backdrop draws once the viewport is at most this many degrees wide. */
export const TOPO_MAX_SPAN = 40;
/** Snapping step (degrees) so small pans reuse fetched quads. */
const TOPO_SNAP = 0.5;

type Unproject = (sx: number, sy: number) => [number, number];

export interface TopoFiles {
  readonly tiles: Blob;
}

function spawnTopoWorker(): StreetWorkerLike {
  const w = createModuleWorker(new URL("./topo-worker.ts", import.meta.url));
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

function snapBox(
  screen: readonly [number, number, number, number],
): [number, number, number, number] {
  const snap = (v: number, up: boolean) =>
    (up ? Math.ceil(v / TOPO_SNAP) : Math.floor(v / TOPO_SNAP)) * TOPO_SNAP;
  const gx = (screen[2] - screen[0]) / 2;
  const gy = (screen[3] - screen[1]) / 2;
  return [
    snap(screen[0] - gx, false),
    snap(screen[1] - gy, false),
    snap(screen[2] + gx, true),
    snap(screen[3] + gy, true),
  ];
}

export class TopoSource {
  onLoad?: () => void;
  signature = "topo:0";
  rasters: readonly TopoTileFrame[] = [];
  readonly land: never[] = [];
  readonly water: never[] = [];
  readonly rivers: never[] = [];

  get alive(): boolean {
    return !this.#disposed && !this.#stopped;
  }

  readonly #files: TopoFiles;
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
  #year: number | null = null;
  #asked = "";
  #askedBox: { box: [number, number, number, number]; with: string } | null = null;
  #seq = 0;
  #last: { W: number; H: number; unproject: Unproject } | null = null;

  constructor(files: TopoFiles, spawn: () => StreetWorkerLike = spawnTopoWorker, debug = false) {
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
      tiles: this.#files.tiles,
      debug: this.#debug,
    });
    return this.#opened;
  }

  #fail(err: unknown): void {
    console.warn("atlas: the topo worker failed", err);
    this.#worker?.terminate();
    this.#worker = null;
    this.#opened = null;
    for (const p of this.#pending.values()) p.reject(new Error("atlas: the topo worker failed"));
    this.#pending.clear();
    if (++this.#failures > MAX_RESPAWNS) {
      this.#stopped = true;
      this.rasters = [];
      console.warn("atlas: the topo worker keeps failing; Historical topo is off until restart");
    }
  }

  #post(m: TopoRequest): Promise<unknown> {
    const w = this.#worker;
    if (!w) return Promise.reject(new Error("atlas: no topo worker"));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      w.postMessage({ id, req: m });
    });
  }

  async #ask<T>(m: TopoRequest): Promise<T> {
    if (this.#disposed || this.#stopped) throw new Error("atlas: Historical topo is off");
    await this.#open();
    return (await this.#post(m)) as T;
  }

  /** Sets the map's historical year (null = latest sheets) and refreshes the active view. */
  setTopoYear(year: number | null): void {
    if (this.#year === year && this.#asked !== "") return;
    this.#year = year;
    this.#asked = "";
    this.#askedBox = null;
    if (this.#last) this.refresh(this.#last.W, this.#last.H, this.#last.unproject);
  }

  refresh(W: number, H: number, unproject: Unproject): void {
    this.#last = { W, H, unproject };
    if (this.#disposed || this.#stopped) return;
    const [w0, n0] = unproject(0, 0);
    const [e0, s0] = unproject(W, H);
    const span = Math.abs(e0 - w0);
    if (span > TOPO_MAX_SPAN) {
      this.#asked = "";
      this.#askedBox = null;
      this.#seq++;
      if (this.rasters.length > 0) {
        this.rasters = [];
        this.signature = `topo:${String(this.#seq)}`;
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
    const zoomBucket = Math.round(Math.log2(Math.max(1e-4, span)) * 2);
    const asking = `${String(zoomBucket)}|${String(this.#year)}`;
    const had = this.#askedBox;
    if (
      had &&
      this.#asked !== "" &&
      had.with === asking &&
      had.box[0] <= screen[0] &&
      had.box[1] <= screen[1] &&
      had.box[2] >= screen[2] &&
      had.box[3] >= screen[3]
    ) {
      return;
    }

    const box = snapBox(screen);
    const key = `${box.join(",")}|${asking}`;
    if (key === this.#asked) return;
    this.#asked = key;
    this.#askedBox = { box, with: asking };
    const seq = ++this.#seq;
    this.#ask<TopoTileFrame[]>({ type: "view", box, span, year: this.#year }).then(
      (frames) => {
        if (seq !== this.#seq || this.#disposed) return;
        this.rasters = frames;
        this.signature = `topo:${String(seq)}`;
        this.onLoad?.();
      },
      (err: unknown) => {
        if (seq === this.#seq) this.#asked = "";
        if (!this.#disposed) console.warn("atlas: topo sheets could not be read", err);
      },
    );
  }

  dispose(): void {
    this.#disposed = true;
    this.#worker?.terminate();
    this.#worker = null;
    for (const p of this.#pending.values())
      p.reject(new Error("atlas: Historical topo was closed"));
    this.#pending.clear();
    this.rasters = [];
  }
}

/** Opens a Historical Topo disc's `topo/tiles.bin` Blob as an overlay source. */
export function openTopoSource(files: TopoFiles, debug = false): TopoSource {
  return new TopoSource(files, spawnTopoWorker, debug);
}
