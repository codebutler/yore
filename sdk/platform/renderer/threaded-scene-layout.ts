// A window's scene layout done by a layout worker (#1974), as the main
// thread sees it: the last completed layout, read like a SceneLayout.
//
// - `flush` turns the environment into a request and posts it (one in
//   flight per window; a newer request waits, latest wins). It never lays
//   out, unless an exact read is open or the worker failed.
// - The store holds the worker's scroll-free output; `get` places a node
//   under its scrolled ancestors as it is read (layout-delta.ts), so a
//   scroll costs no request and cannot race one.
// - Every delta names the generation it applies to; one main does not hold
//   is dropped, and the next request is answered in full.
// - Exact reads (a program's measure, set-body-size) and reads of a node
//   with no layout yet lay out synchronously with a main-thread SceneLayout
//   when the shown layout is not current: today's cost, only then.
//
// Design: docs/superpowers/specs/2026-10-26-layout-off-main-thread-design.md
import { themePalette } from "../theme-palette.ts";
import type { LayoutYogaEngine } from "./yoga-engine.ts";
import { plainEqual } from "./plain-equal.ts";
import { ScrollPlacement } from "./layout-delta.ts";
import { RetainedScene } from "./retained-scene.ts";
import {
  EngineSceneLayout,
  type LaidOutNode,
  type LaidOutScene,
  type SceneLayoutEnvironment,
} from "./scene-layout-core.ts";
import {
  attachLayoutThread,
  layoutThreadsAvailable,
  layoutThreadTrace,
  layoutThreadTracing,
  type LayoutDeltaMessage,
  type LayoutRequestValues,
  type LayoutThreadWindow,
} from "./skia-layout-thread.ts";
import type { SkiaText } from "./skia-text.ts";
import type { WidgetPaintContext } from "./widget-defaults.ts";
import type { Rect, RenderSnapshot, WidgetId } from "./types.ts";
import { storageHost } from "../storage-host.ts";

const REDUCED_MOTION: LayoutRequestValues["motion"] = {
  now: 0,
  reduced: true,
  palette: themePalette("light"),
  mode: "light",
};

export type LayoutThreadMode = "auto" | "always" | "off";

/** `localStorage["yore.skia.layoutThread"]`: "auto" moves expensive windows
 *  to a layout worker, "always" every window, "off" none. */
export const LAYOUT_THREAD_SETTING = "yore.skia.layoutThread";
/** The default where the setting is absent (decided by #1974's A/B). */
export const DEFAULT_LAYOUT_THREAD_MODE: LayoutThreadMode = "auto";
/** A scene this large escalates before its first layout (~37 µs a node a pass). */
export const ESCALATE_NODES = 1500;
/** A synchronous flush this slow (two frames) escalates its window. One frame
 *  would escalate ordinary windows on a loaded machine (Help's cold layout is
 *  15.5 ms at a load average of 25) and give them a layout's lag for nothing. */
export const ESCALATE_FLUSH_MS = 33;

export function layoutThreadMode(): LayoutThreadMode {
  if (!layoutThreadsAvailable()) return "off";
  let value: string | null = null;
  try {
    value = storageHost().local.get(LAYOUT_THREAD_SETTING);
  } catch {
    return "off"; // no storage bound: a headless test
  }
  return value === "auto" || value === "always" || value === "off"
    ? value
    : DEFAULT_LAYOUT_THREAD_MODE;
}

const NO_INTERACTION = (context: WidgetPaintContext | undefined) =>
  !context ||
  !(
    context.hovered ||
    context.parentHovered ||
    context.pressed ||
    context.focused ||
    context.focusVisible ||
    context.focusWithin ||
    context.focusWithinVisible ||
    context.focusMarkVisible
  );

/** What the debug dump reads of one threaded window. */
export interface ThreadedLayoutStats {
  readonly window: WidgetId;
  readonly thread: number;
  readonly nodes: number;
  requests: number;
  waited: number;
  deltas: number;
  dropped: number;
  full: number;
  changedNodes: number;
  settles: number;
  readonly settleReasons: Map<string, number>;
  readonly workerMs: number[];
  readonly roundTripMs: number[];
  mainMs: number;
  verified: number;
  mismatches: number;
  failed: string | null;
}

export interface ThreadedLayoutHost {
  /** A delta (or a synchronous fallback outside a flush) changed the
   *  shown layout: observe sizes and visibility, repaint. */
  laidOut(): void;
  /** The shown layout can no longer be brought current by a delta (the
   *  worker died): flush again, whatever the host last flushed with. */
  relayout(): void;
}

let observeStats: ((layout: ThreadedSceneLayout, stats: ThreadedLayoutStats) => void) | null = null;
let verifyLayouts = false;
/** The debug module (`yore.skia.layoutThreadDebug`) registers here. */
export function setThreadedLayoutDebug(
  observe: ((layout: ThreadedSceneLayout, stats: ThreadedLayoutStats) => void) | null,
  verify = false,
): void {
  observeStats = observe;
  verifyLayouts = verify;
}

export class ThreadedSceneLayout implements LaidOutScene {
  readonly #scene: RetainedScene;
  readonly #text: SkiaText;
  readonly #host: ThreadedLayoutHost;
  readonly #fallback: EngineSceneLayout;
  #thread: LayoutThreadWindow | null;
  readonly #stopObserving: () => void;
  /** The worker's (or the fallback's) scroll-free output. */
  #store = new Map<WidgetId, LaidOutNode>();
  #viewports = new Map<WidgetId, Rect>();
  /** Reads of the store under the scroll offsets of the last flush. */
  readonly #placement = new ScrollPlacement((id) =>
    this.#scene.has(id) ? this.#scene.get(id).parent : null,
  );
  #environment: SceneLayoutEnvironment | null = null;
  /** The generation of the shown layout (0: none). */
  #generation = 0;
  #nextSeq = 1;
  #inFlight: { seq: number; posted: number; request: LayoutRequest } | null = null;
  #waiting: LayoutRequest | null = null;
  /** The latest flush's inputs, replaced (a new object) only when they change. */
  #lastRequest: LayoutRequest | null = null;
  /** The request the shown layout answers. */
  #shown: LayoutRequest | null = null;
  /** The shown layout is the main thread's own (a fallback), measured with
   *  the main thread's text — which may answer with estimates (#1984). */
  #shownFromFallback = false;
  #passes = 0;
  #geometryRevision = 0;
  #boxRevision = 0;
  #nodeRevision = 0;
  #hitRevision = 0;
  #scrollEpoch = 0;
  #scrollRevision = 0;
  readonly #subtreeScrollRevisions = new Map<WidgetId, number>();
  #lastDelta: ReadonlySet<WidgetId> | null = null;
  #fullDamageRevision = 0;
  #motionActive = false;
  #exact = 0;
  #disposed = false;
  readonly stats: ThreadedLayoutStats;

  /**
   * @param seed a synchronous layout of this scene to show until the first
   *   delta (escalating a window that was already laid out), read at its
   *   own scroll offsets; or null (nothing shown until then).
   */
  constructor(
    readonly engine: LayoutYogaEngine,
    scene: RetainedScene,
    text: SkiaText,
    host: ThreadedLayoutHost,
    seed: EngineSceneLayout | null,
  ) {
    this.#fallback = new EngineSceneLayout(engine);
    this.#scene = scene;
    this.#text = text;
    this.#host = host;
    if (seed) {
      this.#adopt(seed);
      this.#placement.scrollTo(seed.scrollOffsets);
    }
    const snapshot = sceneSnapshot(scene);
    this.#thread = attachLayoutThread(scene.rootId, snapshot, text.fontAssets, text.fontRevision, {
      delta: (message) => {
        this.#delta(message);
      },
      failed: (reason) => {
        this.#failed(reason);
      },
    });
    this.#stopObserving = scene.onApplied((patches) => this.#thread?.patches(patches));
    this.stats = {
      window: scene.rootId,
      thread: this.#thread.thread,
      get nodes() {
        return scene.size;
      },
      requests: 0,
      waited: 0,
      deltas: 0,
      dropped: 0,
      full: 0,
      changedNodes: 0,
      settles: 0,
      settleReasons: new Map(),
      workerMs: [],
      roundTripMs: [],
      mainMs: 0,
      verified: 0,
      mismatches: 0,
      failed: null,
    };
    observeStats?.(this, this.stats);
  }

  get size(): number {
    return this.#store.size;
  }
  get lastFlushPasses(): number {
    return this.#passes;
  }
  /** As SceneLayout's: advances when the shown layout moves, resizes,
   *  transforms, adds or removes a box — a delta, a fallback, or a scroll,
   *  which places the stored nodes somewhere else (#1991). */
  get geometryRevision(): number {
    return this.#geometryRevision;
  }
  /** Advances when the stored, scroll-free layout moves, resizes,
   *  transforms, adds or removes a box: not on a scroll. */
  get boxRevision(): number {
    return this.#boxRevision;
  }
  /** Advances when the stored, scroll-free layout changes any node, painted
   *  state included. Not on a scroll. */
  get nodeRevision(): number {
    return this.#nodeRevision;
  }
  /** The non-zero scroll offsets reads shift by (the last flush's). */
  get scrollOffsets(): ReadonlyMap<WidgetId, { readonly left: number; readonly top: number }> {
    return this.#placement.offsets;
  }
  /** Advances when a shown delta can change point-hit eligibility or bounds. */
  get hitRevision(): number {
    return this.#hitRevision;
  }
  /** Geometry/overflow changes within a subtree that can change its scroll range. */
  scrollRevisionFor(id: WidgetId): string {
    return `${String(this.#scrollEpoch)}:${String(this.#subtreeScrollRevisions.get(id) ?? 0)}`;
  }

  #markScrollChange(id: WidgetId, revision: number): void {
    for (let at: WidgetId | null = this.#scene.has(id) ? id : null; at !== null; ) {
      this.#subtreeScrollRevisions.set(at, revision);
      at = this.#scene.get(at).parent;
    }
  }
  /** IDs changed by the last shown layout; null means a full replacement. */
  get lastDelta(): ReadonlySet<WidgetId> | null {
    return this.#lastDelta;
  }
  /** A full replacement or scroll invalidates sparse paint-extent updates. */
  get fullDamageRevision(): number {
    return this.#fullDamageRevision;
  }
  /** The worker's widget motion is running: request a layout each frame. */
  get motionActive(): boolean {
    return this.#motionActive;
  }
  /** Whether the shown layout answers the latest flush's inputs: every
   *  layout input, not the scene revision alone (a host resize or a font
   *  registration changes layout at an unchanged revision). */
  get current(): boolean {
    return this.#shown !== null && this.#shown === this.#lastRequest;
  }
  #completedReplies = 0;
  /** Work that can still answer the latest inputs. Replies accepted for an
   *  older scene count too: they make progress without making `current` true.
   *  This counter is independent of resettable diagnostic statistics. */
  get pendingRequest(): Readonly<{ posted: number; completedReplies: number }> | null {
    if (
      this.#disposed ||
      !this.#thread ||
      !this.#inFlight ||
      (this.#inFlight.request !== this.#lastRequest && this.#waiting !== this.#lastRequest)
    )
      return null;
    return { posted: this.#inFlight.posted, completedReplies: this.#completedReplies };
  }
  /** Inside an exact read with a stale shown layout: the host must flush
   *  even if its own inputs look unchanged, so this layout can settle. */
  get wantsSettle(): boolean {
    return !this.#disposed && this.#exact > 0 && !this.current;
  }

  has(id: WidgetId): boolean {
    return this.#store.has(id);
  }

  get(id: WidgetId): LaidOutNode {
    return this.#placement.node(id, this.scrollFree(id));
  }

  /** `id` laid out as if nothing were scrolled. */
  scrollFree(id: WidgetId): LaidOutNode {
    this.#live();
    let node = this.#store.get(id);
    if (!node && this.#attached(id)) {
      // A read the caller cannot do without: lay out now rather than fail.
      this.#settle(
        `read of #${String(id)} (${this.#scene.get(id).kind}) before its first layout`,
        caller(),
      );
      queueMicrotask(() => {
        if (!this.#disposed) this.#host.laidOut();
      });
      node = this.#store.get(id);
    }
    if (!node) throw new Error(`Node ${String(id)} is not laid out`);
    return node;
  }

  /** How far `id`'s boxes move for its scrolled ancestors. */
  scrollShift(id: WidgetId): { dx: number; dy: number } {
    return this.#placement.shift(id);
  }

  windowBodyViewport(id: WidgetId): Rect {
    return this.#placement.rect(id, this.scrollFreeViewport(id));
  }

  /** The viewport around Window body `id` as if nothing were scrolled. */
  scrollFreeViewport(id: WidgetId): Rect {
    this.#live();
    let rect = this.#viewports.get(id);
    if (!rect && this.#attached(id)) {
      this.#settle(`viewport of #${String(id)} before its first layout`, caller());
      rect = this.#viewports.get(id);
    }
    if (!rect) throw new Error(`Node ${String(id)} has no Window body viewport`);
    return rect;
  }

  /** Post this environment's layout; lay out here only inside an exact read
   *  that finds the shown layout stale, or after the worker failed. */
  flush(scene: RetainedScene, environment: SceneLayoutEnvironment): void {
    this.#live();
    if (scene !== this.#scene) throw new Error("A threaded layout belongs to one scene");
    const started = performance.now();
    this.#environment = environment;
    const values = this.#values(environment);
    if (this.#thread === null) {
      this.#settle(`worker failed: ${String(this.stats.failed)}`);
      return;
    }
    const fontRevision = this.#text.fontRevision;
    const fontsChanged = this.#thread.fontRevision !== fontRevision;
    this.#thread.fonts(this.#text.fontAssets, fontRevision);
    const last = this.#lastRequest;
    const same =
      last !== null &&
      !fontsChanged &&
      last.revision === scene.revision &&
      last.fontRevision === fontRevision &&
      sameValues(last.values, values) &&
      !this.#motionActive;
    if (!same) {
      const request: LayoutRequest = { revision: scene.revision, fontRevision, values };
      this.#lastRequest = request;
      if (this.#inFlight) {
        if (this.#waiting) this.stats.waited++;
        this.#waiting = request;
      } else this.#post(request);
    }
    if (this.#exact > 0 && !this.current) this.#settle("exact read", caller());
    this.stats.mainMs += performance.now() - started;
  }

  /** Run `read` against a layout that answers every current input: inside
   *  it, a flush that finds the shown layout stale lays out synchronously. */
  exact<T>(read: () => T): T {
    this.#exact++;
    try {
      return read();
    } finally {
      this.#exact--;
    }
  }

  invalidateTextMeasurements(): void {
    this.#fallback.invalidateTextMeasurements();
    // A fallback measured with the main thread's text, which can answer a
    // long paragraph with an estimate and the exact size later: what it
    // showed is stale now, and the next flush asks the worker (exact) again.
    if (this.#shownFromFallback) {
      this.#shown = null;
      this.#lastRequest = null;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stopObserving();
    this.#thread?.dispose();
    this.#thread = null;
    this.#fallback.dispose();
    this.#store.clear();
    this.#placement.forgetAll();
  }

  #live(): void {
    if (this.#disposed) throw new Error("Scene layout is disposed");
  }

  #attached(id: WidgetId): boolean {
    for (let current: WidgetId | null = this.#scene.has(id) ? id : null; current !== null; ) {
      if (current === this.#scene.rootId) return true;
      current = this.#scene.get(current).parent;
    }
    return false;
  }

  /** The request values, and the scroll offsets the reads shift by. */
  #values(environment: SceneLayoutEnvironment): LayoutRequestValues {
    const interaction: [WidgetId, WidgetPaintContext][] = [];
    const scrollExtents: [WidgetId, { width: number; height: number }][] = [];
    const imageSizes: [WidgetId, { width: number; height: number }][] = [];
    const scroll = new Map<WidgetId, { left: number; top: number }>();
    const ask = (id: WidgetId, interacts: boolean, measured: boolean) => {
      if (interacts) {
        const context = environment.interaction?.(id);
        if (context && !NO_INTERACTION(context)) interaction.push([id, context]);
      }
      if (!measured) return;
      const extent = environment.scrollExtent?.(id);
      if (extent) scrollExtents.push([id, extent]);
      const image = environment.imageSize?.(id);
      if (image) imageSizes.push([id, image]);
      const offset = environment.scrollOffset?.(id);
      if (offset && (offset.left !== 0 || offset.top !== 0))
        scroll.set(id, { left: offset.left, top: offset.top });
    };
    const changes = environment.changes;
    if (changes) {
      // Only the nodes the environment says may answer: no walk of the scene
      // per flush (#2014). Sorted, so one set of answers is one request.
      const attached = (id: WidgetId) => this.#attached(id);
      const byId = (a: WidgetId, b: WidgetId) => a - b;
      for (const id of [...changes.unrested].filter(attached).sort(byId)) ask(id, true, false);
      for (const id of [...changes.measuredOutside].filter(attached).sort(byId))
        ask(id, false, true);
    } else
      this.#scene.walk((node) => {
        ask(node.id, true, true);
      });
    if (this.#placement.scrollTo(scroll)) {
      this.#geometryRevision++;
      this.#hitRevision++;
      this.#fullDamageRevision++;
    }
    const presentation = environment.presentationValues?.();
    return {
      metrics: environment.metrics,
      typography: environment.typography,
      frame: {
        frameActive: environment.frameActive,
        frameClientDecorated: environment.frameClientDecorated,
        frameOptions: environment.frameOptions,
        frameCollapsed: environment.frameCollapsed,
        frameUnsaved: environment.frameUnsaved,
        frameMaximized: environment.frameMaximized,
        frameGeometry: environment.frameGeometry,
        windowPresentation: environment.windowPresentation,
      },
      interaction,
      scrollExtents,
      imageSizes,
      motion: presentation ?? REDUCED_MOTION,
    };
  }

  #post(request: LayoutRequest): void {
    const seq = this.#nextSeq++;
    this.#inFlight = { seq, posted: performance.now(), request };
    this.stats.requests++;
    const thread = this.#thread;
    if (!thread) throw new Error("Scene layout worker is not initialized");
    thread.layout(seq, this.#generation, request.values);
  }

  #delta(message: LayoutDeltaMessage): void {
    if (this.#disposed) return;
    this.#completedReplies++;
    const started = performance.now();
    let answered: LayoutRequest | null = null;
    if (this.#inFlight?.seq === message.seq) {
      push(this.stats.roundTripMs, started - this.#inFlight.posted);
      answered = this.#inFlight.request;
      this.#inFlight = null;
    }
    push(this.stats.workerMs, message.layoutMs);
    // A delta applies to the layout it was diffed against, and never
    // replaces a newer one (a synchronous fallback's generation is newer
    // than every request made before it).
    const applies =
      message.seq > this.#generation && (message.full || message.base === this.#generation);
    if (applies) {
      if (message.full) {
        this.#store = new Map();
        this.#viewports = new Map();
        this.#placement.forgetAll();
        this.#subtreeScrollRevisions.clear();
        this.stats.full++;
        this.#fullDamageRevision++;
        this.#scrollEpoch++;
      }
      let moved =
        message.full ||
        message.removed.length > 0 ||
        message.viewports.length > 0 ||
        message.removedViewports.length > 0;
      let hitChanged = moved;
      const scrollChanged: WidgetId[] = [...message.removed];
      for (const id of message.removed) {
        this.#store.delete(id);
        this.#placement.forget(id);
        if (!this.#scene.has(id)) this.#subtreeScrollRevisions.delete(id);
      }
      for (const node of message.changed) {
        const before = this.#store.get(node.id);
        const geometryChanged = before ? geometryDiffers(before, node) : true;
        if (!before || scrollMetricDiffers(before, node, geometryChanged))
          scrollChanged.push(node.id);
        moved ||= geometryChanged;
        if (!hitChanged) hitChanged = before ? hitDiffers(before, node, geometryChanged) : true;
        this.#store.set(node.id, node);
        this.#placement.forget(node.id);
      }
      if (moved) {
        this.#geometryRevision++;
        this.#boxRevision++;
      }
      if (moved || message.changed.length) this.#nodeRevision++;
      if (hitChanged) this.#hitRevision++;
      if (scrollChanged.length) {
        const revision = ++this.#scrollRevision;
        for (const id of scrollChanged) this.#markScrollChange(id, revision);
      }
      if (message.viewports.length || message.removedViewports.length) this.#scrollEpoch++;
      for (const id of message.removedViewports) this.#viewports.delete(id);
      for (const [id, rect] of message.viewports) this.#viewports.set(id, rect);
      this.#generation = message.seq;
      this.#shown = answered;
      this.#shownFromFallback = false;
      this.#passes = message.passes;
      this.#motionActive = message.motionActive;
      this.stats.deltas++;
      this.stats.changedNodes += message.changed.length;
      this.#lastDelta = message.full
        ? null
        : new Set([...message.removed, ...message.changed.map((node) => node.id)]);
    } else this.stats.dropped++;
    if (this.#waiting && !this.#inFlight) {
      const waiting = this.#waiting;
      this.#waiting = null;
      this.#post(waiting);
    }
    if (applies && verifyLayouts && this.current) this.#verify();
    this.stats.mainMs += performance.now() - started;
    if (applies) this.#host.laidOut();
  }

  #failed(reason: string): void {
    if (this.#disposed) return;
    layoutThreadTrace(`window #${String(this.#scene.rootId)} back on the main thread: ${reason}`);
    this.stats.failed = reason;
    this.#thread = null;
    this.#inFlight = null;
    this.#waiting = null;
    this.#shown = null;
    // No answer will come: the host flushes again, and that flush lays out
    // synchronously (`flush` → `#settle`), whatever it last flushed with.
    this.#host.relayout();
  }

  /** Lay out here, now, scroll-free, and show it under a generation the
   *  worker never produced: the in-flight answer is dropped and the next
   *  request is answered in full. */
  #settle(reason: string, from = ""): void {
    const environment = this.#environment;
    if (!environment) throw new Error("A threaded layout read before its first flush");
    const started = performance.now();
    this.#fallback.flush(this.#scene, { ...environment, scrollOffset: undefined });
    this.#adopt(this.#fallback);
    this.#generation = this.#nextSeq++;
    // It answers the latest inputs: what was waiting is covered, and the
    // in-flight answer is older than it.
    this.#shown = this.#lastRequest;
    this.#shownFromFallback = true;
    this.#waiting = null;
    this.#passes = this.#fallback.lastFlushPasses;
    this.stats.settles++;
    const key = reason.replace(/#\d+/g, "#n");
    this.stats.settleReasons.set(key, (this.stats.settleReasons.get(key) ?? 0) + 1);
    this.stats.mainMs += performance.now() - started;
    layoutThreadTrace(
      `window #${String(this.#scene.rootId)} laid out on the main thread (${reason}): ` +
        `${String(Math.round(performance.now() - started))} ms${from}`,
    );
  }

  /** Show `layout`'s scroll-free output (a synchronous layout is
   *  scroll-free too, read through its own offsets). */
  #adopt(layout: EngineSceneLayout): void {
    this.#lastDelta = null;
    this.#fullDamageRevision++;
    const store = new Map<WidgetId, LaidOutNode>();
    const viewports = new Map<WidgetId, Rect>();
    this.#scene.walk((node) => {
      if (!layout.has(node.id)) return;
      store.set(node.id, layout.scrollFree(node.id));
      if (node.kind !== "window-body") return;
      try {
        viewports.set(node.id, layout.scrollFreeViewport(node.id));
      } catch {
        // Not its window's frame body: no viewport.
      }
    });
    this.#store = store;
    this.#viewports = viewports;
    this.#placement.forgetAll();
    this.#subtreeScrollRevisions.clear();
    this.#geometryRevision++;
    this.#boxRevision++;
    this.#nodeRevision++;
    this.#hitRevision++;
    this.#scrollEpoch++;
  }

  /** Verify mode: lay the same inputs out here and count nodes that differ. */
  #verify(): void {
    const environment = this.#environment;
    if (!environment) return;
    const check = new EngineSceneLayout(this.engine);
    try {
      check.flush(this.#scene, { ...environment, scrollOffset: undefined });
      let mismatches = 0;
      let first: string | null = null;
      this.#scene.walk((node) => {
        const ours = this.#store.get(node.id);
        const theirs = check.has(node.id) ? check.get(node.id) : undefined;
        if (ours === theirs || (ours && theirs && plainEqual(ours, theirs))) return;
        mismatches++;
        first ??= `#${String(node.id)} ${node.kind}`;
      });
      this.stats.verified++;
      this.stats.mismatches += mismatches;
      if (mismatches)
        layoutThreadTrace(
          `verify: window #${String(this.#scene.rootId)} ${String(mismatches)} node(s) differ from a main-thread layout, first ${String(first)}`,
        );
    } finally {
      check.dispose();
    }
  }
}

/** What resize and visibility observers read of a node. */
function geometryDiffers(a: LaidOutNode, b: LaidOutNode): boolean {
  return (
    !plainEqual(a.rect, b.rect) ||
    !plainEqual(a.contentRect, b.contentRect) ||
    !plainEqual(a.transform, b.transform) ||
    !plainEqual(a.scrollbarGutter, b.scrollbarGutter) ||
    a.layout.hidden !== b.layout.hidden
  );
}

/** Only the laid-out values read by SkiaTree's scroll extent walk. */
function scrollMetricDiffers(
  a: LaidOutNode,
  b: LaidOutNode,
  geometryChanged = geometryDiffers(a, b),
): boolean {
  return (
    geometryChanged ||
    a.layout.overflowX !== b.layout.overflowX ||
    a.layout.overflowY !== b.layout.overflowY ||
    a.layout.position !== b.layout.position ||
    a.layout.paddingRight !== b.layout.paddingRight ||
    a.layout.paddingBottom !== b.layout.paddingBottom ||
    !plainEqual(a.layout.padding, b.layout.padding)
  );
}

/** Layout changes that can alter the retained hit walk, including clipping. */
export function hitDiffers(
  a: LaidOutNode,
  b: LaidOutNode,
  geometryChanged = geometryDiffers(a, b),
): boolean {
  return (
    geometryChanged ||
    a.layout.overflowX !== b.layout.overflowX ||
    a.layout.overflowY !== b.layout.overflowY ||
    a.paint.visibility !== b.paint.visibility ||
    a.paint.pointerEvents !== b.paint.pointerEvents ||
    !plainEqual(a.paint.radius, b.paint.radius) ||
    a.paint.border?.width !== b.paint.border?.width ||
    a.paint.borderLeft?.width !== b.paint.borderLeft?.width ||
    a.paint.borderTop?.width !== b.paint.borderTop?.width ||
    a.paint.borderRight?.width !== b.paint.borderRight?.width ||
    a.paint.borderBottom?.width !== b.paint.borderBottom?.width
  );
}

interface LayoutRequest {
  readonly revision: number;
  readonly fontRevision: number;
  readonly values: LayoutRequestValues;
}

function sameValues(a: LayoutRequestValues, b: LayoutRequestValues): boolean {
  // The clock moves every request; it matters only while motion runs.
  return plainEqual(
    { ...a, motion: { ...a.motion, now: 0 } },
    { ...b, motion: { ...b.motion, now: 0 } },
  );
}

/** A window's attached scene as one snapshot, for a worker joining late. */
export function sceneSnapshot(scene: RetainedScene): RenderSnapshot {
  const snapshot = (id: WidgetId): RenderSnapshot => {
    const node = scene.get(id);
    return { id, kind: node.kind, state: node.state, children: node.children.map(snapshot) };
  };
  return snapshot(scene.rootId);
}

/** Who asked, for a trace line: a read before the first layout is a caller
 *  the threaded path does not yet serve from the shown layout. */
function caller(): string {
  if (!layoutThreadTracing()) return "";
  const frames = new Error().stack?.split("\n").slice(3, 22) ?? [];
  return ` from ${frames.map((frame) => frame.trim().replace(/^at /, "")).join(" < ")}`;
}

const KEEP = 200;
function push(list: number[], value: number): void {
  list.push(value);
  if (list.length > KEEP) list.shift();
}
