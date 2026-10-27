// Scene layout in a worker (#1974): the main thread's half.
//
// A window whose layout is expensive keeps a replica of its scene in a
// layout worker, fed by the same patch batches as the main scene, and asks
// it for layouts; the worker answers with what changed. Workers are pooled
// (at most `POOL_LIMIT`): each holds its own CanvasKit and fonts (~50 MB
// with a 5,500-widget scene mounted), and heavy windows are few.
//
// Design and measurements: docs/superpowers/specs/2026-10-26-layout-off-main-thread-design.md
import { createModuleWorker, hasModuleWorkerFactory, terminateWorker } from "../make-worker.ts";
import type { NativeFontAssets } from "../font-assets.ts";
import type { ThemePalette } from "../theme-palette.ts";
import type { LayoutMetrics } from "./yoga-layout.ts";
import type { LaidOutDelta } from "./layout-delta.ts";
import { packedLayoutBytes, type PackedLayoutDeltaMessage } from "./layout-result-packet.ts";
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
      readonly packed: boolean;
      readonly values: LayoutRequestValues;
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
}

export type LayoutFromWorker =
  /** Sent once the worker's message handler is installed. Its module graph
   *  has a top-level await (Yoga's wasm), and a module worker drops what is
   *  posted to it before that settles: nothing may be posted before this. */
  | { readonly type: "loaded" }
  | { readonly type: "ready"; readonly kitMs: number; readonly fontsMs: number }
  | LayoutDeltaMessage
  | PackedLayoutDeltaMessage
  | { readonly type: "error"; readonly window?: WidgetId; readonly error: string };

/** What a window's threaded layout hears back. */
export interface LayoutThreadClient {
  delta(message: LayoutDeltaMessage | PackedLayoutDeltaMessage): void;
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
  readonly #worker: Worker;
  readonly #queue: LayoutToWorker[] = [];
  #loaded = false;
  #dead: string | null = null;
  readonly windows = new Map<WidgetId, LayoutThreadClient>();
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
    this.#worker = createModuleWorker(new URL("./skia-layout-worker.ts", import.meta.url));
    this.#worker.onmessage = ({ data }: MessageEvent<LayoutFromWorker>) => this.#received(data);
    this.#worker.onerror = (event) => this.#die(event.message || "layout worker error");
    this.#worker.onmessageerror = () => this.#die("unreadable layout worker message");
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
    const receivedAt = performance.now();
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
          `worker ${this.index} ready: kit ${round(data.kitMs)} ms, fonts ${round(data.fontsMs)} ms`,
        );
        return;
      case "laid-out":
      case "laid-out-packed": {
        const packed = data.type === "laid-out-packed" ? data : null;
        const ordinary = packed ? null : (data as LayoutDeltaMessage);
        if (layoutThreadTracing())
          performance.mark(
            `yore-layout-result:${data.window}:${data.seq}:${data.full ? "full" : "delta"}:${packed ? "packed" : "object"}`,
          );
        this.inFlight = Math.max(0, this.inFlight - 1);
        this.windows.get(data.window)?.delta(data);
        if (layoutThreadTracing()) {
          const counted = packed
            ? { bytes: packedLayoutBytes(packed), objects: 17 }
            : countLayoutMessage(data);
          layoutThreadTrace(
            `result window #${data.window} seq ${data.seq} full=${data.full} changed=${packed ? packed.ids.length : ordinary!.changed.length} ` +
              `removed=${data.removed.length} bytes${packed ? "=" : "~"}${counted.bytes} objects${packed ? "~" : "="}${counted.objects} ` +
              `packed=${!!packed} ` +
              `${packed ? `encode=${round(packed.encodeMs)} ms ` : ""}` +
              `handler=${round(performance.now() - receivedAt)} ms`,
          );
        }
        return;
      }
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
    layoutThreadTrace(`worker ${this.index} died: ${reason}`);
    void terminateWorker(this.#worker);
    const clients = [...this.windows.values()];
    this.windows.clear();
    this.onEnded(this);
    for (const client of clients) client.failed(reason);
  }

  attach(window: WidgetId, client: LayoutThreadClient): void {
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
      void terminateWorker(this.#worker);
      this.onEnded(this);
    }, IDLE_MS);
  }
}

function countLayoutMessage(value: unknown): { bytes: number; objects: number } {
  const seen = new Set<object>();
  let objects = 0;
  const visit = (item: unknown): void => {
    if (!item || typeof item !== "object" || seen.has(item)) return;
    seen.add(item);
    objects++;
    if (Array.isArray(item)) for (const child of item) visit(child);
    else for (const child of Object.values(item)) visit(child);
  };
  visit(value);
  return { bytes: new TextEncoder().encode(JSON.stringify(value)).byteLength, objects };
}

const pool: LayoutWorker[] = [];
let nextIndex = 0;

/** Whether this host can lay out in a worker. The browser binds a module
 *  worker factory at boot; native and headless hosts do not, and keep
 *  synchronous layout (the design's § 11). */
export function layoutThreadsAvailable(): boolean {
  return hasModuleWorkerFactory();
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
    worker = new LayoutWorker(nextIndex++, fonts, fontRevision, (ended) => {
      const index = pool.indexOf(ended);
      if (index >= 0) pool.splice(index, 1);
    });
    pool.push(worker);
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
          packed:
            (globalThis as { __layoutPackedResults?: boolean }).__layoutPackedResults !== false,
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
