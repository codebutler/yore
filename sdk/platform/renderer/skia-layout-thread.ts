// Scene layout in a worker (#1974): the main thread's half.
//
// A window whose layout is expensive keeps a replica of its scene in a
// layout worker, fed by the same patch batches as the main scene, and asks
// it for layouts; the worker answers with what changed. Workers are pooled
// (at most `POOL_LIMIT`): each holds its own CanvasKit and fonts (~50 MB
// with a 5,500-widget scene mounted), and heavy windows are few.
//
// Design and measurements: docs/superpowers/specs/2026-10-26-layout-off-main-thread-design.md
import { layoutWorkerService } from "./renderer-workers.ts";
import type { HostWorker, OwnedHostWorker } from "../host-worker.ts";
import type { NativeFontAssets } from "../font-assets.ts";
import type { ThemePalette } from "../theme-palette.ts";
import { addLayoutVerifyCounts, layoutVerifyMode } from "./skia-layout-verify.ts";
import type { LayoutMetrics } from "./yoga-layout.ts";
import type { LaidOutDelta } from "./layout-delta.ts";
import type { SceneLayoutEnvironment } from "./scene-layout.ts";
import type { WidgetPaintContext } from "./widget-defaults.ts";
import type { RenderPatch, RenderSnapshot, TypographyState, WidgetId } from "./types.ts";

export type LayoutFonts = NativeFontAssets<NonNullable<TypographyState["family"]>>;

/** Everything one threaded layout of a window reads, as values. Scroll
 *  offsets are absent on purpose: see layout-delta.ts. */
export interface LayoutRequestValues {
  readonly metrics: LayoutMetrics;
  readonly typography: TypographyState;
  readonly frame: Pick<
    SceneLayoutEnvironment,
    | "frameActive"
    | "frameClientDecorated"
    | "frameOptions"
    | "frameCollapsed"
    | "frameUnsaved"
    | "frameMaximized"
    | "frameGeometry"
    | "windowPresentation"
  >;
  /** Only widgets whose interaction is not all-false (hover path, focus
   *  chain, pressed): tens, not thousands. */
  readonly interaction: readonly (readonly [WidgetId, WidgetPaintContext])[];
  readonly scrollExtents: readonly (readonly [WidgetId, { width: number; height: number }])[];
  readonly imageSizes: readonly (readonly [WidgetId, { width: number; height: number }])[];
  /** Widget motion runs in the worker (SkiaWidgetMotion is pure); `now` is
   *  the main thread's animation clock at the request. */
  readonly motion: LayoutMotionValues;
}

export interface LayoutMotionValues {
  readonly now: number;
  readonly reduced: boolean;
  readonly palette: ThemePalette;
  readonly mode: "light" | "dark";
}

export type LayoutToWorker =
  | {
      readonly type: "init";
      readonly root: string;
      readonly fonts: LayoutFonts;
      readonly fontRevision: number;
      readonly kitModule?: WebAssembly.Module;
    }
  | { readonly type: "fonts"; readonly fonts: LayoutFonts; readonly fontRevision: number }
  | { readonly type: "mount"; readonly window: WidgetId; readonly snapshot: RenderSnapshot }
  | { readonly type: "patches"; readonly window: WidgetId; readonly batch: readonly RenderPatch[] }
  | {
      readonly type: "layout";
      readonly window: WidgetId;
      readonly seq: number;
      /** The generation of the layout main holds (0: none). The worker diffs
       *  against its previous answer only when that answer was `base`. */
      readonly base: number;
      readonly values: LayoutRequestValues;
      /** The page's layout oracle is on (skia-layout-verify.ts): the worker,
       *  which has no storage to read the switch from, checks this flush. */
      readonly verify: boolean;
    }
  | { readonly type: "dispose"; readonly window: WidgetId };

export interface LayoutDeltaMessage extends LaidOutDelta {
  readonly type: "laid-out";
  readonly window: WidgetId;
  /** The request it answers; also the generation it produces. */
  readonly seq: number;
  /** The generation it applies to. */
  readonly base: number;
  /** Every node: applies whatever main holds. */
  readonly full: boolean;
  readonly passes: number;
  readonly motionActive: boolean;
  /** The worker's time for this layout: the flush, and the diff. */
  readonly layoutMs: number;
  readonly diffMs: number;
  /** What the layout oracle found in this flush, when it was asked to check
   *  it: one line a difference from a full layout. */
  readonly verified?: readonly string[];
}

export type LayoutFromWorker =
  /** Sent once the worker's message handler is installed. Its module graph
   *  has a top-level await (Yoga's wasm), and a module worker drops what is
   *  posted to it before that settles: nothing may be posted before this. */
  | { readonly type: "loaded" }
  | { readonly type: "ready"; readonly kitMs: number; readonly fontsMs: number }
  | LayoutDeltaMessage
  | { readonly type: "error"; readonly window?: WidgetId; readonly error: string };

/** What a window's threaded layout hears back. */
export interface LayoutThreadClient {
  delta(message: LayoutDeltaMessage): void;
  /** The worker died or refused this window: lay out on the main thread. */
  failed(reason: string): void;
}

/** One window's channel to its worker. */
export interface LayoutThreadWindow {
  readonly window: WidgetId;
  /** The worker this window lives on, for the debug dump. */
  readonly thread: number;
  /** The font revision the worker last measured with. */
  readonly fontRevision: number;
  fonts(fonts: LayoutFonts, revision: number): void;
  patches(batch: readonly RenderPatch[]): void;
  layout(seq: number, base: number, values: LayoutRequestValues): void;
  dispose(): void;
}

/** At most this many layout workers; beyond it windows share the least loaded. */
export const POOL_LIMIT = 2;
/** An idle worker (no windows) is ended after this long. */
const IDLE_MS = 30_000;

class LayoutWorker {
  readonly #worker: HostWorker<LayoutToWorker, LayoutFromWorker>;
  readonly #owned: OwnedHostWorker<LayoutToWorker, LayoutFromWorker>;
  readonly #queue: LayoutToWorker[] = [];
  #loaded = false;
  #dead: string | null = null;
  readonly windows = new Map<WidgetId, LayoutThreadClient>();
  /** An unused preload belongs to its host; after first attach it belongs
   *  to the pool and follows the ordinary idle timeout. */
  hasAttached = false;
  fontRevision: number;
  #idle: ReturnType<typeof setTimeout> | null = null;
  /** Layouts posted and not yet answered, for picking the least loaded. */
  inFlight = 0;

  constructor(
    readonly index: number,
    fonts: LayoutFonts,
    fontRevision: number,
    readonly onEnded: (worker: LayoutWorker) => void,
  ) {
    this.fontRevision = fontRevision;
    this.#owned = layoutWorkerService.create();
    this.#worker = this.#owned.worker;
    this.#owned.signal.addEventListener(
      "abort",
      () => {
        this.#die("layout worker stopped");
      },
      {
        once: true,
      },
    );
    this.#worker.onMessage((data) => {
      this.#received(data);
    });
    this.#worker.onError((error) => {
      this.#die(error instanceof Error ? error.message : String(error));
    });
    this.#worker.onExit(() => {
      this.#die("layout worker exited");
    });
    // The worker compiles CanvasKit itself (48 ms to ready, measured, vs 31 ms
    // with the page's compiled module): `drawing/kit-module.ts` reads
    // localStorage, which the renderer's import graph may not reach.
    this.post({
      type: "init",
      root: new URL("../../../", import.meta.url).href,
      fonts,
      fontRevision,
    });
  }

  get dead(): boolean {
    return this.#dead !== null;
  }

  post(message: LayoutToWorker): void {
    if (this.#dead) return;
    if (message.type === "layout") this.inFlight++;
    if (!this.#loaded) {
      this.#queue.push(message);
      return;
    }
    try {
      this.#worker.postMessage(message);
    } catch (error) {
      this.#die(`layout worker post failed: ${String(error)}`);
    }
  }

  #received(data: LayoutFromWorker): void {
    if (this.#dead) return;
    switch (data.type) {
      case "loaded": {
        this.#loaded = true;
        const queued = this.#queue.splice(0);
        for (const message of queued) {
          if (message.type === "layout") this.inFlight--;
          this.post(message);
        }
        return;
      }
      case "ready":
        layoutThreadTrace(
          `worker ${String(this.index)} ready: kit ${String(round(data.kitMs))} ms, fonts ${String(round(data.fontsMs))} ms`,
        );
        return;
      case "laid-out":
        if (data.verified)
          addLayoutVerifyCounts({ flushes: 1, mismatches: data.verified, worker: true });
        this.inFlight = Math.max(0, this.inFlight - 1);
        this.windows.get(data.window)?.delta(data);
        return;
      case "error":
        if (data.window !== undefined) {
          const client = this.windows.get(data.window);
          this.windows.delete(data.window);
          client?.failed(data.error);
          this.#maybeIdle();
        } else this.#die(data.error);
        return;
    }
  }

  /** End this worker: its windows fall back to the main thread. */
  end(reason: string): void {
    this.#die(reason);
  }

  #die(reason: string): void {
    if (this.#dead) return;
    this.#dead = reason;
    if (this.#idle) clearTimeout(this.#idle);
    this.#idle = null;
    layoutThreadTrace(`worker ${String(this.index)} died: ${reason}`);
    this.#owned.dispose().catch((error: unknown) => {
      console.error("[layout-worker] termination failed", error);
    });
    const clients = [...this.windows.values()];
    this.windows.clear();
    this.onEnded(this);
    for (const client of clients) client.failed(reason);
  }

  attach(window: WidgetId, client: LayoutThreadClient): void {
    this.hasAttached = true;
    if (this.#idle) clearTimeout(this.#idle);
    this.#idle = null;
    this.windows.set(window, client);
  }

  detach(window: WidgetId): void {
    if (!this.windows.delete(window)) return;
    this.post({ type: "dispose", window });
    this.#maybeIdle();
  }

  #maybeIdle(): void {
    if (this.windows.size || this.#dead) return;
    this.#idle = setTimeout(() => {
      if (this.windows.size || this.#dead) return;
      this.#dead = "idle";
      void this.#owned.dispose();
      this.onEnded(this);
    }, IDLE_MS);
  }
}

const pool: LayoutWorker[] = [];
let nextIndex = 0;

/** Whether this host can lay out in a worker. The browser binds a module
 *  worker factory at boot; native and headless hosts do not, and keep
 *  synchronous layout (the design's § 11). */
export function layoutThreadsAvailable(): boolean {
  return layoutWorkerService.bound();
}

function createPooledWorker(fonts: LayoutFonts, fontRevision: number): LayoutWorker {
  const worker = new LayoutWorker(nextIndex++, fonts, fontRevision, (ended) => {
    const index = pool.indexOf(ended);
    if (index >= 0) pool.splice(index, 1);
  });
  pool.push(worker);
  return worker;
}

/** Initialize one worker during browser desktop idle, before a large scene
 *  needs it. No scene is mounted. Keep it until first use rather than reaping
 *  it after 30 seconds; the host releases an unused preload on teardown.
 *  Once attached, the normal pool owns its lifetime and font revisions. */
export function preloadLayoutThread(fonts: LayoutFonts, fontRevision: number): () => void {
  if (!layoutThreadsAvailable()) throw new Error("Layout preload requires a worker factory");
  if (pool.some((worker) => !worker.dead)) return () => {};
  const worker = createPooledWorker(fonts, fontRevision);
  layoutThreadTrace(`worker ${String(worker.index)} preloaded`);
  return () => {
    if (!worker.hasAttached) worker.end("unused layout preload released");
  };
}

/** Put a window on a layout worker: a new one while the pool has room,
 *  else the one with the fewest windows. */
export function attachLayoutThread(
  window: WidgetId,
  snapshot: RenderSnapshot,
  fonts: LayoutFonts,
  fontRevision: number,
  client: LayoutThreadClient,
): LayoutThreadWindow {
  let worker: LayoutWorker;
  const live = pool.filter((candidate) => !candidate.dead);
  if (live.length < POOL_LIMIT && live.every((candidate) => candidate.windows.size > 0)) {
    worker = createPooledWorker(fonts, fontRevision);
  } else {
    worker = live.reduce((best, candidate) =>
      candidate.windows.size + candidate.inFlight < best.windows.size + best.inFlight
        ? candidate
        : best,
    );
  }
  worker.attach(window, client);
  worker.post({ type: "mount", window, snapshot });
  let disposed = false;
  return {
    window,
    thread: worker.index,
    get fontRevision() {
      return worker.fontRevision;
    },
    fonts(nextFonts, revision) {
      if (disposed || worker.fontRevision === revision) return;
      worker.fontRevision = revision;
      worker.post({ type: "fonts", fonts: nextFonts, fontRevision: revision });
    },
    patches(batch) {
      if (!disposed) worker.post({ type: "patches", window, batch });
    },
    layout(seq, base, values) {
      if (!disposed)
        worker.post({
          type: "layout",
          window,
          seq,
          base,
          values,
          verify: layoutVerifyMode() !== "off",
        });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      worker.detach(window);
    },
  };
}

/** End every layout worker now; their windows lay out on the main thread
 *  from their next flush. A desktop's teardown, and a test's isolation
 *  (the pool outlives any one caller). */
export function endLayoutThreads(reason = "layout threads ended"): void {
  // A copy: each worker leaves the pool as it ends.
  for (const worker of pool.slice()) worker.end(reason);
}

/** How many layout workers are alive (the debug dump). */
export function layoutThreadCount(): number {
  return pool.filter((worker) => !worker.dead).length;
}

const round = (ms: number) => Math.round(ms * 10) / 10;

let traceListener: ((line: string) => void) | null = null;
/** The debug module installs this (`yore.skia.layoutThreadDebug`). Its lines
 *  are rare: a worker starting, dying or going idle. */
export function setLayoutThreadTrace(listener: ((line: string) => void) | null): void {
  traceListener = listener;
}
export function layoutThreadTrace(line: string): void {
  traceListener?.(line);
}
/** Whether trace lines are wanted (worth building a caller's stack for). */
export function layoutThreadTracing(): boolean {
  return traceListener !== null;
}
