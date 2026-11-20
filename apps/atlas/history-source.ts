// history-source.ts — the history disc on the page: the client of
// history-worker.ts, attached to the map as a streamed overlay
// (data-source.ts `openOverlaySource`). `view` is the worker's last answer:
// lines with their years, and former places. The year is not the worker's:
// history-frame.ts filters the view for a year as it projects it, so
// scrubbing the timeline posts nothing. `linesForYear` is that filter as
// copied batches, the form its tests and history-frame.test.ts check against.
//
// `refresh` asks for the screen box grown by the engine's build margin,
// snapped outward to 1/8 of the screen at the integer zoom, with the layers
// that zoom draws (history/format.ts `historyPlan`); it posts only when that
// box, the zoom or the layers changed. `setLayers` asks again for the last
// screen. An answer older than the last posted view is dropped, as is
// anything after `dispose()` or from a worker that has been replaced.
//
// An answer is held, not shown, while the answer shown still covers the
// screen at the same zoom with the same layers (so a pan does not rebuild the
// map once per granule); it is shown when the screen leaves the shown box
// (`refresh`) or the engine rebuilds for another reason (`adoptHeld`).
//
// A worker that dies or reports an error is terminated, respawned, re-opened
// and asked the last view again. After MAX_RESPAWNS respawns with no answer
// between, the source stops for good: `view` is emptied (the map draws
// without history), one warning is logged, and nothing is posted again.
//
// Lifetime: map-canvas.ts disposes the source when no map shows it. DOM-free.

import { atIndex } from "./must.ts";
import { MAX_RESPAWNS, type StreetSourceOptions, type StreetWorkerLike } from "./street-source.ts";
import { zoomFor } from "./street-draw.ts";
import {
  HISTORY_LAYERS,
  historyPlan,
  historyState,
  type HistoryLayer,
  type HistoryLines,
} from "./history/format.ts";
import type { HistoryFiles, HistoryViewStats, PlacePoint } from "./history-worker.ts";

export interface HistoryView {
  lines: readonly HistoryLines[];
  places: readonly { lon: number; lat: number; name: string }[];
}

/** One layer's lines in one state for a year: line i is points starts[i] .. starts[i + 1]. */
export interface YearLines {
  layer: HistoryLayer;
  state: "open" | "building";
  coords: Int32Array;
  starts: Uint32Array;
}

const EMPTY: HistoryView = Object.freeze({ lines: [], places: [] });
const GRANULES = 8;

type Unproject = (sx: number, sy: number) => [number, number];
type Box = [number, number, number, number];
type On = ReadonlySet<HistoryLayer | "places">;

type OutMessage =
  | { type: "ready" }
  | {
      type: "lines";
      seq: number;
      lines: HistoryLines[];
      places: PlacePoint[];
      stats?: HistoryViewStats;
    }
  | { type: "error"; seq: number; message: string };
type LinesMessage = Extract<OutMessage, { type: "lines" }>;

interface View {
  seq: number;
  box: Box;
  z: number;
  /** The layers and places flag asked for: an answer for others never covers. */
  ask: string;
}

function contains(box: Box, inner: Box): boolean {
  return box[0] <= inner[0] && box[1] <= inner[1] && box[2] >= inner[2] && box[3] >= inner[3];
}

function spawnHistoryWorker(): StreetWorkerLike {
  const w = new Worker(new URL("./history-worker.ts", import.meta.url), { type: "module" });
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

export class HistorySource {
  onLoad?: () => void;
  signature = "history:0";
  view: HistoryView = EMPTY;
  // An overlay's polygon and river layers (map-canvas.ts OverlaySrc): none here.
  readonly land: never[] = [];
  readonly water: never[] = [];
  readonly rivers: never[] = [];
  /** The view, as the map engine reads an overlay's history (map-canvas.ts OverlaySrc). */
  get history(): HistoryView {
    return this.view;
  }
  readonly #files: HistoryFiles;
  /** The disc's former places file (places.json.gz), for Find's index. */
  get placesFile(): Blob {
    return this.#files.places;
  }
  readonly #spawn: () => StreetWorkerLike;
  readonly #debug: boolean;
  readonly #warn: (...args: unknown[]) => void;
  #worker: StreetWorkerLike | null = null;
  #on: On = new Set<HistoryLayer | "places">([...HISTORY_LAYERS, "places"]);
  #seq = 0;
  #key = "";
  #last: (View & { layers: HistoryLayer[]; places: boolean }) | null = null;
  #shown: View | null = null;
  #held: { view: View; m: LinesMessage } | null = null;
  #screen: { box: Box; z: number; ask: string } | null = null;
  #refreshArgs: { W: number; H: number; unproject: Unproject; margin: number } | null = null;
  #failures = 0;
  #idle = false;
  #stopped = false;
  #disposed = false;
  #ready: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(
    files: HistoryFiles,
    spawn: () => StreetWorkerLike,
    options: StreetSourceOptions = {},
  ) {
    this.#files = files;
    this.#spawn = spawn;
    this.#debug = options.debug ?? false;
    this.#warn =
      options.warn ??
      ((...args) => {
        console.warn(...args);
      });
  }

  #log(...a: unknown[]): void {
    if (this.#debug) console.debug("[atlas-history]", ...a);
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
    const { history, places } = this.#files;
    w.postMessage({ type: "open", history, places, debug: this.#debug });
    this.#log("worker open");
  }

  #receive(m: OutMessage): void {
    if (m.type === "ready") {
      const r = this.#ready;
      this.#ready = null;
      r?.resolve();
      return;
    }
    if (m.type === "error") {
      if (m.seq >= 0 && m.seq < this.#seq) return;
      this.#fail(m.message);
      return;
    }
    if (m.seq < this.#seq) return;
    this.#failures = 0;
    const view = this.#last;
    if (!view) return;
    if (this.#debug) {
      const s = m.stats;
      this.#log(
        `view seq ${String(m.seq)} box ${view.box.map((v) => v.toFixed(3)).join(",")} z ${String(view.z)}`,
        `level ${String(s?.level ?? "?")} layers ${view.layers.join(",") || "none"}`,
        `lines ${JSON.stringify(s?.lines ?? {})} places ${String(m.places.length)}`,
        `cells ${String(s?.cells ?? "?")} ${s ? s.ms.toFixed(1) : "?"}ms`,
      );
    }
    if (this.#covers(this.#shown)) {
      this.#held = { view, m };
      this.#log(`hold seq ${String(m.seq)}`);
      return;
    }
    this.#adopt(view, m);
    this.onLoad?.();
  }

  #covers(view: View | null): boolean {
    const screen = this.#screen;
    return (
      !!view &&
      !!screen &&
      view.z === screen.z &&
      view.ask === screen.ask &&
      contains(view.box, screen.box)
    );
  }

  #adopt(view: View, m: LinesMessage): void {
    this.#held = null;
    this.#shown = view;
    this.view = { lines: m.lines, places: m.places };
    this.signature = `history:${String(m.seq)}`;
  }

  /** False once disposed or stopped after MAX_RESPAWNS: a map must not reuse it. */
  get alive(): boolean {
    return !this.#disposed && !this.#stopped;
  }

  /** Shows the held answer when it covers the screen (the engine is
   *  rebuilding anyway). True when `signature` changed. */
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
      this.#ready = null;
      this.#disposed = true;
      r.reject(new Error(`history worker: ${message}`));
      return;
    }
    this.#held = null;
    if (++this.#failures > MAX_RESPAWNS) {
      // Stopped for good: the map draws without history.
      this.#stopped = true;
      this.#shown = null;
      this.view = EMPTY;
      this.signature = `history:stopped`;
      this.#warn(
        `[atlas-history] history worker failed ${String(this.#failures)} times; history is off:`,
        message,
      );
      this.onLoad?.();
      return;
    }
    this.#log(`worker failed (${message}); respawn ${String(this.#failures)}`);
    this.#open();
    const last = this.#last;
    if (last) this.#post(last.box, last.z, last.layers, last.places);
  }

  #post(box: Box, z: number, layers: HistoryLayer[], places: boolean): void {
    if (!this.#worker) return;
    const ask = `${layers.join(",")}|${String(places)}`;
    if (this.#held && (this.#held.view.z !== z || this.#held.view.ask !== ask)) this.#held = null;
    const view = { seq: ++this.#seq, box, z, ask, layers, places };
    this.#last = view;
    this.#worker.postMessage({ type: "view", seq: view.seq, box, z, layers, places });
  }

  /** Asks for the view: the screen grown by `margin` of its size on every side. */
  refresh(W: number, H: number, unproject: Unproject, margin = 0): void {
    if (this.#disposed || this.#stopped) return;
    this.#refreshArgs = { W, H, unproject, margin };
    const z = zoomFor(W, unproject(W, 0)[0] - unproject(0, 0)[0]);
    const plan = historyPlan(z, this.#on);
    const ask = `${plan.layers.join(",")}|${String(plan.placeDots)}`;
    const mx = W * margin;
    const my = H * margin;
    const corners = [
      unproject(-mx, -my),
      unproject(W + mx, -my),
      unproject(-mx, H + my),
      unproject(W + mx, H + my),
    ];
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let n = -Infinity;
    for (const [lon, lat] of corners) {
      w = Math.min(w, lon);
      e = Math.max(e, lon);
      s = Math.min(s, lat);
      n = Math.max(n, lat);
    }
    const g = (Math.max(1, W) / GRANULES) * (360 / (256 * 2 ** z));
    const gw = Math.floor(w / g);
    const ge = Math.ceil(e / g);
    const gs = Math.floor(s / g);
    const gn = Math.ceil(n / g);
    const sw = unproject(0, H);
    const ne = unproject(W, 0);
    this.#screen = { box: [sw[0], sw[1], ne[0], ne[1]], z, ask };
    const held = this.#held;
    if (held && this.#covers(held.view) && !this.#covers(this.#shown))
      this.#adopt(held.view, held.m);
    const key = `${String(z)}|${String(gw)}|${String(gs)}|${String(ge)}|${String(gn)}|${ask}`;
    if (key === this.#key) return;
    this.#key = key;
    // Nothing asked (not a year's map, every switch off, or below every
    // layer's zoom): the source goes idle. The map shows no history at once
    // (one signature change, only when something was shown), the worker is
    // told once (so a view in flight is abandoned) and its answer is not
    // adopted; pans while idle change nothing and post nothing.
    if (plan.layers.length === 0 && !plan.placeDots) {
      if (this.#idle) return;
      this.#idle = true;
      this.#held = null;
      this.#shown = null;
      this.#post([gw * g, gs * g, ge * g, gn * g], z, [], false);
      this.#last = null;
      if (this.view !== EMPTY) {
        this.view = EMPTY;
        this.signature = `history:${String(this.#seq)}:idle`;
      }
      this.#log("idle");
      return;
    }
    this.#idle = false;
    this.#post([gw * g, gs * g, ge * g, gn * g], z, plan.layers, plan.placeDots);
  }

  /** Which layers (and former places) the source asks for; asks again for the last screen. */
  setLayers(on: On): void {
    this.#on = new Set(on);
    const a = this.#refreshArgs;
    if (a) this.refresh(a.W, a.H, a.unproject, a.margin);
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
    this.#log("disposed");
    const r = this.#ready;
    this.#ready = null;
    r?.reject(new Error("history source disposed"));
  }
}

/** Opens a history disc's source: spawns its worker and waits for it to open the files. */
export async function openHistorySource(
  files: { history: Blob; places: Blob },
  spawn: () => StreetWorkerLike = spawnHistoryWorker,
  options: StreetSourceOptions = {},
): Promise<HistorySource> {
  const src = new HistorySource(files, spawn, options);
  await src.start();
  return src;
}

/** The year filter: the lines of `v` drawn in `year`, by layer and state, as copied batches. Pure. */
export function linesForYear(v: HistoryView, year: number): YearLines[] {
  const out: YearLines[] = [];
  for (const b of v.lines) {
    const n = b.starts.length - 1;
    // Pass 1: each line's state, and the open/building totals.
    const states = new Uint8Array(n);
    let openLines = 0;
    let openPts = 0;
    let buildLines = 0;
    let buildPts = 0;
    for (let i = 0; i < n; i++) {
      const st = historyState(
        atIndex(b.from, i),
        atIndex(b.until, i),
        atIndex(b.building, i),
        year,
      );
      const pts = atIndex(b.starts, i + 1) - atIndex(b.starts, i);
      if (st === "open") {
        states[i] = 1;
        openLines++;
        openPts += pts;
      } else if (st === "building") {
        states[i] = 2;
        buildLines++;
        buildPts += pts;
      }
    }
    if (openLines === n) {
      // Every line open: the batch as it is.
      if (n > 0) out.push({ layer: b.layer, state: "open", coords: b.coords, starts: b.starts });
      continue;
    }
    // Pass 2: copy each state's lines.
    for (const [code, state, lines, pts] of [
      [1, "open", openLines, openPts],
      [2, "building", buildLines, buildPts],
    ] as const) {
      if (lines === 0) continue;
      const coords = new Int32Array(2 * pts);
      const starts = new Uint32Array(lines + 1);
      let j = 0;
      let at = 0;
      for (let i = 0; i < n; i++) {
        if (states[i] !== code) continue;
        const a = atIndex(b.starts, i);
        const z = atIndex(b.starts, i + 1);
        starts[j++] = at / 2;
        coords.set(b.coords.subarray(2 * a, 2 * z), at);
        at += 2 * (z - a);
      }
      starts[j] = at / 2;
      out.push({ layer: b.layer, state, coords, starts });
    }
  }
  return out;
}
