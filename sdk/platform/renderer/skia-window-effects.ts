import { requiredValue as checkedInvariant } from "../required-value.ts";
import {
  PACED_STEP_MS,
  WINDOW_PACED_MORPH_MS,
  windowMorphProgress,
  windowMoveProgress,
  windowPacedStep,
} from "./window-motion.ts";
import {
  FULL_DAMAGE,
  NO_DAMAGE,
  WINDOW_PICTURE_GUTTER,
  type OutputDamage,
} from "./output-damage.ts";
import { animationDuration } from "./animation-duration.ts";
import type { WidgetId } from "../../gui/widget-kernel.ts";
import type { Rect } from "./types.ts";
import type { SkiaApi, SkiaCanvas, SkiaImage } from "./skia-api.ts";
import type { SkiaTree } from "./skia-renderer.ts";
import type { SkiaEffectMeshBackend } from "./skia-effect-mesh.ts";
import type {
  WindowEffectsHost,
  WindowEffectRect,
  WindowWobbleGesture,
} from "./window-effects-contract.ts";
import { SkiaDissolve } from "./skia-dissolve.ts";
import { BURN_STYLE } from "./window-effects-burn-style.ts";
import { DUST_STYLE } from "./window-effects-dust-style.ts";
import { FADE_STYLE } from "./window-effects-fade-style.ts";
import { WINDOW_PRESENCE, presenceEase } from "./window-presence.ts";
import { WIPE_STYLE } from "./window-effects-wipe-style.ts";
import { INTERLACE_STYLE } from "./window-effects-interlace-style.ts";
import type { DissolveStyle } from "./window-effects-dissolve-model.ts";
import { buildGeniePositions, COLS, ROWS, BASE_DURATION } from "./window-effects-genie-model.ts";
import { SkiaTexturedMesh, texturedGrid } from "./skia-textured-mesh.ts";
import { morphDebugging, morphTrace } from "./skia-morph-debug.ts";
import {
  anchorIndexFor,
  createModel,
  evaluateSubMesh,
  isSettled,
  rangeWithin,
  setAnchor,
  setRect,
  stepModel,
  MIDDLE_ANCHOR,
  type WobbleModel,
} from "./window-effects-wobbly-model.ts";

type Snapshot = { image: SkiaImage; rect: WindowEffectRect };
type CloseCapture = { trees: readonly SkiaTree[]; resolve: (release: () => void) => void };
type Run = {
  trees: readonly SkiaTree[];
  start: number | null;
  /** When the run was queued: a run whose windows have no layout yet waits
   *  at most `LAYOUT_WAIT_MS` from here. */
  queuedAt: number;
  duration: number;
  reverse: boolean;
  kind: "dissolve" | "genie" | "flip" | "morph" | "sheet";
  style?: DissolveStyle;
  origin?: WindowEffectRect | null;
  target?: WindowEffectRect;
  sheetTarget?: () => WindowEffectRect;
  onFrame?: (progress: number) => void;
  snapshots: Map<SkiaTree, Snapshot>;
  /** A morph's frame rects: where each window starts and ends. A morph
   *  draws the live window every frame, so it keeps no snapshot. */
  morph: Map<SkiaTree, { from: WindowEffectRect; to: WindowEffectRect }>;
  effects: Map<SkiaTree, SkiaDissolve>;
  resolve: (played: boolean) => void;
  done?: () => void;
  apply?: () => void;
  /** The clock `onFrame` and a morph's geometry last moved to: a second
   *  paint at the same instant (the drain's second compose, the verify
   *  oracle) moves nothing again. */
  steppedAt?: number;
  morphedAt?: number;
  /** A morph of a paced window: how far its clock is, and when it last went
   *  on. It goes on with the window's pictures, not with time. */
  paced?: { at: number; steppedAt: number; waiting: boolean };
  /** What the last paint that drew this run covered, desktop CSS px
   *  (`"full"`: unknown, or its windows were left out without a bounded
   *  draw). Null until a paint met it. */
  drawn: readonly Rect[] | "full" | null;
};
type Wobble = {
  /** The grabbed window first, then the companions still shown. */
  trees: SkiaTree[];
  model: WobbleModel;
  released: boolean;
  last: number;
  remainder: number;
  /** The mesh bounds the last paint drew, desktop CSS px. Null until drawn. */
  drawn: readonly Rect[] | null;
};

/** How long a queued run waits for its windows' first layout (a layout
 *  worker that has not answered, #1974) before it lands its end state
 *  without playing. A window that stays listed and never lays out would
 *  otherwise keep the effects animating, and every frame full, forever. */
const LAYOUT_WAIT_MS = 1000;

/** A mesh's or quad's pixels may land a hair past its vertices (filtering,
 *  edge coverage): CSS px added around every bound an effect reports. */
const EFFECT_DAMAGE_MARGIN = 1;

function rectOf(left: number, top: number, right: number, bottom: number): Rect {
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function grown(r: WindowEffectRect, by: number): Rect {
  return rectOf(r.left - by, r.top - by, r.left + r.width + by, r.top + r.height + by);
}

/** Where a window's snapshot covers: its frame with the shadow gutter. */
function gutterRect(bounds: WindowEffectRect): WindowEffectRect {
  return {
    left: bounds.left - WINDOW_PICTURE_GUTTER,
    top: bounds.top - WINDOW_PICTURE_GUTTER,
    width: bounds.width + WINDOW_PICTURE_GUTTER * 2,
    height: bounds.height + WINDOW_PICTURE_GUTTER * 2,
  };
}

/** The bounding box of x,y pairs: every triangle drawn between them lies inside. */
function pointsBounds(positions: Float32Array): Rect {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (let i = 0; i + 1 < positions.length; i += 2) {
    const x = checkedInvariant(positions[i], "required positions[i]"),
      y = checkedInvariant(positions[i + 1], "required positions[i + 1]");
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return rectOf(
    left - EFFECT_DAMAGE_MARGIN,
    top - EFFECT_DAMAGE_MARGIN,
    right + EFFECT_DAMAGE_MARGIN,
    bottom + EFFECT_DAMAGE_MARGIN,
  );
}

function finite(r: Rect): boolean {
  return (
    Number.isFinite(r.left) &&
    Number.isFinite(r.top) &&
    Number.isFinite(r.right) &&
    Number.isFinite(r.bottom)
  );
}

function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.left >= outer.left &&
    inner.top >= outer.top &&
    inner.right <= outer.right &&
    inner.bottom <= outer.bottom
  );
}

/** A dissolve style whose every pixel stays inside its window's snapshot
 *  rect: a quad and no particles (their travel lives in the shader, with no
 *  bound the CPU knows), and a tilt between 0 and 90 degrees. The shared
 *  quad program (`skia-effect-programs.ts`) then places every corner at
 *  `left + w/2 + (u - 1/2) * w * invW`, `top + dy * cos(theta) * invW` with
 *  `0 <= invW <= 1`, `cos(theta) >= 0` and `0 <= dy <= h`: inside the rect. */
function quadOnly(style: DissolveStyle, progress: number): boolean {
  const degrees = style.tilt?.degrees ?? 0;
  return (
    !style.partVert &&
    !style.partFrag &&
    progress >= 0 &&
    progress <= 1 &&
    degrees >= 0 &&
    degrees <= 90
  );
}

/** One mesh, quad or dissolve a run draws this frame, and its bounds. */
type RunDraw = {
  tree: SkiaTree;
  snapshot: Snapshot;
  /** Desktop CSS px; null when its extent has no CPU-known bound. */
  bounds: Rect | null;
  positions?: Float32Array;
  cols: number;
  rows: number;
};

function unionRect(rects: readonly WindowEffectRect[]): WindowEffectRect {
  const left = Math.min(...rects.map((r) => r.left)),
    top = Math.min(...rects.map((r) => r.top));
  return {
    left,
    top,
    width: Math.max(...rects.map((r) => r.left + r.width)) - left,
    height: Math.max(...rects.map((r) => r.top + r.height)) - top,
  };
}

/** Window overlays share the desktop's acquired GPU frame and frame clock.
 * A queued capture is admitted only for the exact still-mounted tree. */
export class SkiaWindowEffects implements WindowEffectsHost {
  readonly #runs = new Set<Run>();
  readonly #minimized = new Map<SkiaTree, Snapshot>();
  readonly #preparedClose = new Map<SkiaTree, Snapshot>();
  readonly #closeCaptures = new Set<CloseCapture>();
  readonly #wobbles = new Set<Wobble>();
  #disposed = false;
  readonly #mesh: SkiaTexturedMesh;
  #painted = false;
  /** A run or wobble ended after a frame drew it: the next frame draws the
   *  live windows over what it covered (its last draw and its windows'
   *  rects, desktop CSS px), or over the whole output (`"full"`). Cleared
   *  by `paint`. */
  #settle: Rect[] | "full" | null = null;
  /** This frame's damage, worked out by `advance` from the state it moved
   *  to; `null` when no `advance` has planned the current state (anything
   *  queued, ended or moved since makes it stale). */
  #planned: OutputDamage | null = null;
  /** The plan the last `advance` published: what the renderer read for this
   *  frame. Kept when `#planned` goes stale, so `paint` still knows the frame
   *  was clipped to it. */
  #published: OutputDamage | null = null;
  /** A paint drew outside `#published`, or changed the effects' state (or
   *  found them replanned since), on a frame published bounded. The
   *  renderer then composes the frame whole. */
  #overflow = false;
  /** The output the last paint drew into, desktop CSS px (a genie mesh is
   *  built in its clip space). */
  #viewport: { width: number; height: number } | null = null;
  constructor(
    readonly kit: SkiaApi,
    readonly backend: SkiaEffectMeshBackend,
    readonly trees: () => readonly SkiaTree[],
    readonly invalidate: () => void,
    readonly now: () => number,
    readonly reducedMotion: () => boolean,
  ) {
    this.#mesh = new SkiaTexturedMesh(backend, kit);
  }
  hostsEnabled = (): boolean => !this.#disposed && this.#painted && this.#meshes();
  /** The frame target can draw effect meshes. A CPU surface (the browser's
   *  software fallback, or a GPU context lost to it) cannot (#2250): every
   *  effect then lands its end state at once, the way the default host does.
   *  A morph draws the live windows, not a mesh, and still plays. */
  #meshes(): boolean {
    return this.backend.available?.() ?? true;
  }
  /** The surface lost its meshes: end what draws one, each at its end state
   *  (a sheet at its last step, a minimize minimized), so no frame tries to
   *  draw a mesh. True when anything ended. */
  #dropMeshEffects(): boolean {
    if (this.#meshes()) return false;
    let ended = false;
    const errors: unknown[] = [];
    for (const run of Array.from(this.#runs)) {
      if (run.kind === "morph") continue;
      ended = true;
      try {
        run.onFrame?.(1);
        const apply = run.apply;
        run.apply = undefined;
        apply?.();
      } catch (e) {
        errors.push(e);
      }
      try {
        this.#finish(run, true);
      } catch (e) {
        errors.push(e);
      }
    }
    for (const wobble of Array.from(this.#wobbles)) {
      ended = true;
      this.#endWobble(wobble);
    }
    for (const request of this.#closeCaptures) {
      ended = true;
      request.resolve(() => {});
    }
    this.#closeCaptures.clear();
    // A GPU snapshot is no source for a later restore on this surface.
    for (const snapshot of [...this.#minimized.values(), ...this.#preparedClose.values()])
      try {
        snapshot.image.delete();
      } catch (e) {
        errors.push(e);
      }
    this.#minimized.clear();
    this.#preparedClose.clear();
    if (ended) this.#planned = null;
    if (errors.length) throw new AggregateError(errors, "Window effect settlement failed");
    return ended;
  }
  prepareCloseCapture: NonNullable<WindowEffectsHost["prepareCloseCapture"]> = (ids) => {
    if (!this.hostsEnabled()) return Promise.resolve(() => {});
    const trees = this.#members(ids);
    if (!trees.length) return Promise.resolve(() => {});
    return new Promise((resolve) => {
      this.#planned = null;
      this.#closeCaptures.add({ trees, resolve });
      this.invalidate();
    });
  };
  get animating(): boolean {
    return this.#runs.size > 0 || this.#wobbles.size > 0;
  }
  /**
   * What the effects change on the output in the coming frame, in desktop CSS
   * px. Read after `advance`; reading it does not consume it.
   *
   * After `advance`, a running genie, sheet, flip, wobble, morph or quad
   * dissolve (fade, wipe, interlace) reports bounds the CPU knows: what it
   * draws this frame and what it drew last frame (mesh, quad, snapshot and
   * target rects; a morph's frame rect with its gutter). Full while a run is
   * queued or starting (it captures inside `paint`), on a run's last frame
   * (it settles inside `paint`), for a particle dissolve (burn, dust: their
   * travel is the shader's) and while a close capture is pending (it paints
   * roots inside compose). The one frame after a run or wobble ends repaints
   * its last draw and its windows. Without an `advance` for the current
   * state, anything running is full. Otherwise nothing: an idle `paint` draws
   * no retained snapshot. A minimized window's snapshot is only the source
   * of its later restore, and a prepared close snapshot only the source of
   * its close dissolve; both start a run, which is full.
   */
  outputDamage(): OutputDamage {
    if (this.#planned) return this.#planned;
    if (this.animating || this.#closeCaptures.size > 0 || this.#settle === "full")
      return FULL_DAMAGE;
    return this.#settle?.length ? { kind: "rects", rects: this.#settle.slice() } : NO_DAMAGE;
  }
  /** True once when a paint drew outside the damage `advance` planned (or
   *  moved the effects' state on such a frame): the frame must be composed
   *  whole. Consumes it. */
  takeOverflow(): boolean {
    const overflow = this.#overflow;
    this.#overflow = false;
    return overflow;
  }
  /** A run or wobble that leaves the screen: the next frame repaints what it
   *  drew and its windows' live rects. */
  #settleWith(drawn: readonly Rect[] | "full" | null, trees: readonly SkiaTree[]): void {
    this.#planned = null;
    if (drawn === null) return;
    if (drawn === "full" || this.#settle === "full") {
      this.#settle = "full";
      return;
    }
    const rects = [...(this.#settle ?? []), ...drawn];
    for (const tree of trees)
      if (!tree.stopped && tree.layout.has(tree.scene.rootId))
        rects.push(grown(gutterRect(tree.rect(tree.scene.rootId)), 0));
    this.#settle = rects.every(finite) ? rects : "full";
  }
  #members(ids: readonly WidgetId[]): SkiaTree[] {
    return this.trees().filter((tree) => ids.includes(tree.scene.rootId));
  }
  #queue(
    ids: readonly WidgetId[],
    spec: Omit<
      Run,
      "trees" | "start" | "queuedAt" | "snapshots" | "morph" | "effects" | "resolve" | "drawn"
    >,
  ): Promise<boolean> {
    if (this.#disposed) return Promise.resolve(false);
    if (spec.kind !== "morph" && !this.#meshes()) return Promise.resolve(false);
    const trees = this.#members(ids);
    if (!trees.length) return Promise.resolve(false);
    for (const wobble of this.#wobbles)
      if (wobble.trees.some((tree) => trees.includes(tree))) this.#endWobble(wobble);
    for (const run of Array.from(this.#runs))
      if (run.trees.some((tree) => trees.includes(tree)))
        this.#finish(run, false, spec.kind === "morph" ? trees : []);
    return new Promise((resolve) => {
      const run: Run = {
        ...spec,
        trees,
        start: null,
        queuedAt: this.now(),
        snapshots: new Map(),
        morph: new Map(),
        effects: new Map(),
        resolve,
        drawn: null,
        duration: this.reducedMotion() ? 0 : animationDuration(spec.duration),
      };
      if (spec.kind === "dissolve" && !spec.reverse)
        for (const tree of trees) {
          const snapshot = this.#preparedClose.get(tree);
          if (!snapshot) continue;
          this.#preparedClose.delete(tree);
          run.snapshots.set(tree, snapshot);
        }
      this.#runs.add(run);
      this.#planned = null;
      this.invalidate();
    });
  }
  sheet: WindowEffectsHost["sheet"] = (id, target, direction, onFrame) =>
    this.#queue([id], {
      kind: "sheet",
      duration: BASE_DURATION,
      sheetTarget: target,
      reverse: direction === "restore",
      onFrame,
    });
  flip: WindowEffectsHost["flip"] = (ids, target, direction, done) => {
    // The flip is policy's fallback and has none of its own.
    if (!this.#disposed && !this.#meshes()) {
      done();
      return;
    }
    // `done` runs once either way: a played flip calls it as it finishes; one
    // that never plays (no such window, a disposed host, superseded by
    // another run of its window) completes here, as the DOM host's always
    // does, so the minimize or restore it carries is never left pending.
    void this.#queue(ids, {
      kind: "flip",
      duration: 300,
      target,
      reverse: direction === "restore",
      done,
    }).then((played) => {
      if (!played) done();
    });
  };
  genieMinimize: WindowEffectsHost["genieMinimize"] = (_lead, target, ids, done) =>
    this.#queue(ids, { kind: "genie", duration: BASE_DURATION, target, reverse: false, done });
  genieRestore: WindowEffectsHost["genieRestore"] = (_lead, target, ids, done) =>
    this.#queue(ids, { kind: "genie", duration: BASE_DURATION, target, reverse: true, done });
  dissolve: WindowEffectsHost["dissolve"] = (style, ids, origin) => {
    const value = { fade: FADE_STYLE, burn: BURN_STYLE, dust: DUST_STYLE, wipe: WIPE_STYLE }[style];
    void this.#queue(ids, {
      kind: "dissolve",
      style: value,
      duration: value.baseDuration,
      reverse: false,
      origin,
    });
  };
  reveal: WindowEffectsHost["reveal"] = (ids, style = "fade") =>
    this.#queue(ids, {
      kind: "dissolve",
      style: style === "interlace" ? INTERLACE_STYLE : FADE_STYLE,
      duration: style === "interlace" ? 350 : WINDOW_PRESENCE.arriveMs,
      reverse: true,
    });
  morphResize: WindowEffectsHost["morphResize"] = async (id, apply) => {
    if (!this.#members([id]).length || this.#disposed) {
      apply();
      return;
    }
    await this.#queue([id], { kind: "morph", duration: 230, reverse: false, apply });
  };
  wobble = (
    ids: readonly WidgetId[],
    grab: { x: number; y: number } | null,
  ): WindowWobbleGesture | null => {
    // Only the grabbed window is required. A drag carries its whole docked
    // tree, closed members included (Amp's Sequencer), and those are left
    // out rather than ending the wobble for the windows on screen.
    const all = this.trees();
    const [grabbed, ...companions] = ids.map((id) => all.find((tree) => tree.scene.rootId === id));
    const shown = (tree: SkiaTree | undefined): tree is SkiaTree =>
      !!tree && !tree.stopped && tree.visible;
    if (!shown(grabbed) || this.#disposed || this.reducedMotion() || !this.#meshes()) return null;
    const trees = [grabbed, ...companions.filter(shown)];
    for (const value of this.#wobbles)
      if (value.trees.some((tree) => trees.includes(tree))) this.#endWobble(value);
    const rect = this.#bounds(trees);
    const model = createModel(rect, grab ? anchorIndexFor(rect, grab.x, grab.y) : 0);
    const value: Wobble = {
      trees,
      model,
      released: false,
      last: this.now(),
      remainder: 0,
      drawn: null,
    };
    this.#wobbles.add(value);
    this.#planned = null;
    this.invalidate();
    return {
      release: () => {
        value.released = true;
        setAnchor(model, MIDDLE_ANCHOR);
        this.#planned = null;
        this.invalidate();
      },
      cancel: () => {
        this.#endWobble(value);
        this.invalidate();
      },
      anchorAt: (x, y) => {
        setAnchor(model, anchorIndexFor(model.rect, x, y));
        this.#planned = null;
      },
    };
  };
  /** A wobble that was drawn leaves its mesh on screen until the next frame
   *  repaints it. */
  #endWobble(wobble: Wobble): void {
    if (this.#wobbles.delete(wobble)) this.#settleWith(wobble.drawn, wobble.trees);
  }
  #bounds(trees: readonly SkiaTree[]): WindowEffectRect {
    return unionRect(trees.map((tree) => tree.rect(tree.scene.rootId)));
  }
  #capture(
    tree: SkiaTree,
    canvas: SkiaCanvas,
    scale: number,
    paint: (tree: SkiaTree, canvas: SkiaCanvas) => void,
  ): Snapshot {
    const rect = gutterRect(tree.rect(tree.scene.rootId));
    const surface = canvas.makeSurface({
      width: Math.max(1, Math.ceil(rect.width * scale)),
      height: Math.max(1, Math.ceil(rect.height * scale)),
      alphaType: this.kit.AlphaType.Premul,
      colorType: this.kit.ColorType.RGBA_8888,
      colorSpace: this.kit.ColorSpace.SRGB,
    });
    if (!surface) throw new Error("Window effect GPU capture failed");
    try {
      const target = surface.getCanvas();
      target.clear(this.kit.TRANSPARENT);
      target.translate(-rect.left * scale, -rect.top * scale);
      paint(tree, target);
      return { image: surface.makeImageSnapshot(), rect };
    } finally {
      surface.dispose();
    }
  }
  /** End a run at its end state at once, as `#dropMeshEffects` does: a
   *  sheet at its last step, a morph's geometry applied, a minimize's
   *  completion run (once, by `#finish`). It reports played, so policy does
   *  not fall back to another effect that would wait the same way. */
  #land(run: Run): void {
    const errors: unknown[] = [];
    // A restore that never started never took its window's minimized
    // snapshot (the started path does): release it here, or a later
    // restore would fly that stale picture.
    if (run.reverse)
      for (const tree of run.trees) {
        const saved = this.#minimized.get(tree);
        if (!saved) continue;
        this.#minimized.delete(tree);
        try {
          saved.image.delete();
        } catch (e) {
          errors.push(e);
        }
      }
    try {
      run.onFrame?.(1);
      const apply = run.apply;
      run.apply = undefined;
      apply?.();
    } catch (e) {
      errors.push(e);
    }
    try {
      this.#finish(run, true);
    } catch (e) {
      errors.push(e);
    }
    if (errors.length) throw new AggregateError(errors, "Window effect settlement failed");
  }
  /** `onward`: windows another morph takes over. They stay where this one
   *  left them, and that one starts there. */
  #finish(run: Run, played: boolean, onward: readonly SkiaTree[] = []): void {
    if (!this.#runs.delete(run)) return;
    this.#planned = null;
    const errors: unknown[] = [];
    // A morph leaves its interpolated geometry on the tree between frames;
    // the window takes its own geometry back when the morph ends.
    for (const tree of run.kind === "morph" ? run.trees : []) {
      if (onward.includes(tree)) continue;
      tree.effectGeometry = null;
      tree.pacer?.end();
      try {
        if (!tree.stopped) tree.flush();
      } catch (e) {
        errors.push(e);
      }
    }
    // Played or not, its last frame may have drawn a snapshot in place of
    // the live windows: the next frame repaints what it drew and where its
    // windows now are.
    try {
      this.#settleWith(run.drawn, run.trees);
    } catch (e) {
      this.#settle = "full";
      errors.push(e);
    }
    for (const effect of run.effects.values())
      try {
        effect.dispose();
      } catch (e) {
        errors.push(e);
      }
    for (const [tree, snapshot] of run.snapshots) {
      if (
        played &&
        !run.reverse &&
        (run.kind === "genie" || run.kind === "flip") &&
        !tree.stopped
      ) {
        const old = this.#minimized.get(tree);
        this.#minimized.set(tree, snapshot);
        try {
          old?.image.delete();
        } catch (e) {
          errors.push(e);
        }
      } else
        try {
          snapshot.image.delete();
        } catch (e) {
          errors.push(e);
        }
    }
    try {
      if (played) run.done?.();
    } catch (e) {
      errors.push(e);
    }
    // The last animated frame still drew a snapshot. Content may have changed
    // during the effect without another invalidation remaining after it ends.
    // Present the live tree on the next frame, even if the desktop is now idle.
    if (played && !this.#disposed) this.invalidate();
    run.resolve(played);
    if (errors.length) throw new AggregateError(errors, "Window effect settlement failed");
  }
  /** This frame's clock: read by `advance` and kept until the next one, so
   *  every paint of one frame (the drain's second compose, the verify
   *  oracle) draws the same instant. Before the first `advance` a paint reads
   *  the clock; after it, a paint keeps the last `advance`'s instant. */
  #frameNow: number | null = null;
  /** Move the effects to this frame before the frame's roots prepare, then
   *  plan what they change (`outputDamage`). Running morphs move their
   *  windows to this frame's geometry and lay them out, so a morphing window
   *  prepares once at the geometry it is drawn at; wobbles step their
   *  springs; a run's `onFrame` (a sheet sliding its parent) runs here, so
   *  the windows it moves prepare where they are drawn. `paint` then keeps
   *  that clock and state, and moves nothing again at it. */
  advance(trees: readonly SkiaTree[]): void {
    this.#planned = this.#published = null;
    this.#overflow = false;
    if (this.#disposed) return;
    const isDisposed = () => this.#disposed;
    this.#dropMeshEffects();
    const now = (this.#frameNow = this.now());
    this.#advanceMorphs(trees, now);
    this.#stepWobbles(trees, now);
    for (const run of Array.from(this.#runs))
      if (this.#runs.has(run) && run.start !== null) this.#stepRun(run, now);
    if (isDisposed()) return;
    this.#planned = this.#published = this.#plan(trees, now);
  }
  #timing(run: Run, now: number): { elapsed: number; progress: number } {
    const start = run.start;
    let elapsed = 1;
    if (run.duration !== 0) {
      if (start === null) throw new Error("Window effect has no start time");
      elapsed = Math.min(1, (now - start) / run.duration);
    }
    const eased =
      run.kind === "dissolve" && run.style?.name === "fade" ? presenceEase(elapsed) : elapsed;
    return { elapsed, progress: run.reverse ? 1 - eased : eased };
  }
  /** A run's `onFrame`, once per frame instant. */
  #stepRun(run: Run, now: number): void {
    if (run.steppedAt === now) return;
    run.steppedAt = now;
    run.onFrame?.(this.#timing(run, now).elapsed);
  }
  /** Step every wobble's springs to `now`; true when one ended. At an
   *  instant it already stepped to, nothing moves. */
  #stepWobbles(trees: readonly SkiaTree[], now: number): boolean {
    let ended = false;
    const shown = (tree: SkiaTree) => !tree.stopped && tree.visible && trees.includes(tree);
    for (const wobble of Array.from(this.#wobbles)) {
      // The grabbed window going ends the wobble; a companion that closes
      // mid-gesture just leaves it.
      const primary = wobble.trees.at(0);
      if (!primary) throw new Error("Window wobble has no primary tree");
      if (!shown(primary)) {
        this.#endWobble(wobble);
        ended = true;
        continue;
      }
      wobble.trees = wobble.trees.filter(shown);
      setRect(wobble.model, this.#bounds(wobble.trees));
      wobble.remainder = stepModel(wobble.model, now - wobble.last + wobble.remainder);
      wobble.last = now;
      if (wobble.released && isSettled(wobble.model)) {
        this.#endWobble(wobble);
        ended = true;
      }
    }
    return ended;
  }
  /** One wobble window's mesh: its snapshot rect (frame and gutter) warped
   *  through the springs. */
  #wobblePositions(wobble: Wobble, rect: WindowEffectRect): Float32Array {
    const positions = new Float32Array(17 * 17 * 2);
    evaluateSubMesh(wobble.model, rangeWithin(wobble.model.rect, rect), 16, 16, positions);
    return positions;
  }
  /** What a started run draws at `progress`: one mesh or quad per snapshot,
   *  in desktop CSS px, with its bounds. A morph draws no snapshot. */
  #runDraws(run: Run, progress: number, width: number, height: number): RunDraw[] {
    const draws: RunDraw[] = [];
    // A minimized cluster (genie or plain scale) pours into its button as
    // one body: the warp spans every member, and each draws its slice.
    const whole = run.snapshots.size
      ? unionRect([...run.snapshots.values()].map((snapshot) => snapshot.rect))
      : null;
    if (!whole) return draws;
    for (const [tree, snapshot] of run.snapshots) {
      if (run.effects.has(tree)) {
        draws.push({
          tree,
          snapshot,
          bounds:
            run.style && quadOnly(run.style, progress)
              ? grown(snapshot.rect, EFFECT_DAMAGE_MARGIN)
              : null,
          cols: 0,
          rows: 0,
        });
        continue;
      }
      let positions: Float32Array;
      let cols = 1,
        rows = 1;
      if (run.kind === "genie" || run.kind === "sheet") {
        cols = COLS;
        rows = ROWS;
        positions = new Float32Array((cols + 1) * (rows + 1) * 2);
        const source =
          run.kind === "sheet"
            ? {
                ...snapshot.rect,
                left: tree.rect(tree.scene.rootId).left - WINDOW_PICTURE_GUTTER,
                top: tree.rect(tree.scene.rootId).top - WINDOW_PICTURE_GUTTER,
              }
            : whole;
        const target = run.sheetTarget?.() ?? run.target;
        if (!target) throw new Error("Window effect has no target geometry");
        buildGeniePositions(
          positions,
          source,
          target,
          progress,
          width,
          height,
          run.kind === "sheet",
          run.kind === "sheet" ? undefined : rangeWithin(whole, snapshot.rect),
        );
        for (let i = 0; i < positions.length; i += 2) {
          const x = positions[i],
            y = positions[i + 1];
          if (x === undefined || y === undefined)
            throw new Error("Window mesh has an incomplete point");
          positions[i] = ((x + 1) * width) / 2;
          positions[i + 1] = ((1 - y) * height) / 2;
        }
      } else {
        const range = rangeWithin(whole, snapshot.rect);
        const target = run.target;
        if (!target) throw new Error("Window effect has no target geometry");
        const dest = {
          left: target.left + range.u0 * target.width,
          top: target.top + range.v0 * target.height,
          width: (range.u1 - range.u0) * target.width,
          height: (range.v1 - range.v0) * target.height,
        };
        const t = 1 - Math.pow(1 - progress, 3);
        const r = snapshot.rect;
        const left = r.left + (dest.left - r.left) * t,
          top = r.top + (dest.top - r.top) * t;
        const w = r.width + (dest.width - r.width) * t,
          h = r.height + (dest.height - r.height) * t;
        positions = new Float32Array([left, top, left + w, top, left, top + h, left + w, top + h]);
      }
      draws.push({ tree, snapshot, bounds: pointsBounds(positions), positions, cols, rows });
    }
    return draws;
  }
  /** What a run's frame covers besides its draws: a genie's or sheet's
   *  snapshots and target (the brief's capture and target rects), a morph's
   *  frame rects with their gutter. */
  #runExtras(run: Run): Rect[] {
    const rects: Rect[] = [];
    if (run.kind === "morph") {
      for (const tree of run.morph.keys())
        if (tree.effectGeometry)
          rects.push(grown(gutterRect(tree.effectGeometry), EFFECT_DAMAGE_MARGIN));
    } else if (run.kind === "genie" || run.kind === "sheet") {
      for (const snapshot of run.snapshots.values())
        rects.push(grown(snapshot.rect, EFFECT_DAMAGE_MARGIN));
      const target = run.sheetTarget?.() ?? run.target;
      if (target) rects.push(grown(target, EFFECT_DAMAGE_MARGIN));
    }
    return rects;
  }
  /** The damage of the frame `advance` just moved to: this frame's draws and
   *  the last frame's, or full when one has no bound the CPU knows here. */
  #plan(trees: readonly SkiaTree[], now: number): OutputDamage {
    if (this.#closeCaptures.size > 0 || this.#settle === "full") return FULL_DAMAGE;
    const rects: Rect[] = [...(this.#settle ?? [])];
    const viewport = this.#viewport;
    if (!viewport && (this.#runs.size > 0 || this.#wobbles.size > 0)) return FULL_DAMAGE;
    for (const run of this.#runs) {
      // Starting captures inside `paint`; an unbounded last draw has no
      // bound to repaint.
      if (run.start === null || run.drawn === null || run.drawn === "full") return FULL_DAMAGE;
      const { elapsed, progress } = this.#timing(run, now);
      // Its last frame settles inside `paint` (and a run whose windows went
      // ends there): the frame's state moves after it is drawn.
      if (elapsed >= 1) return FULL_DAMAGE;
      if (
        run.kind !== "dissolve" &&
        run.trees.some((tree) => tree.stopped || !trees.includes(tree))
      )
        return FULL_DAMAGE;
      // Last frame's draw already holds its capture and target rects; only
      // a moved one (a sheet's target, a morph's geometry) is new.
      const last = new Set(
        run.drawn.map(
          (r) => `${String(r.left)},${String(r.top)},${String(r.right)},${String(r.bottom)}`,
        ),
      );
      rects.push(...run.drawn);
      for (const r of this.#runExtras(run))
        if (!last.has(`${String(r.left)},${String(r.top)},${String(r.right)},${String(r.bottom)}`))
          rects.push(r);
      if (!viewport) return FULL_DAMAGE;
      for (const draw of this.#runDraws(run, progress, viewport.width, viewport.height)) {
        if (!draw.bounds) return FULL_DAMAGE;
        rects.push(draw.bounds);
      }
    }
    for (const wobble of this.#wobbles) {
      // A new wobble replaces live windows: repaint where they were.
      if (wobble.drawn === null)
        for (const tree of wobble.trees)
          rects.push(grown(gutterRect(tree.rect(tree.scene.rootId)), EFFECT_DAMAGE_MARGIN));
      else rects.push(...wobble.drawn);
      for (const tree of wobble.trees)
        rects.push(
          pointsBounds(this.#wobblePositions(wobble, gutterRect(tree.rect(tree.scene.rootId)))),
        );
    }
    if (!rects.every(finite)) return FULL_DAMAGE;
    return rects.length ? { kind: "rects", rects } : NO_DAMAGE;
  }
  // A morph draws the live window in its own place in the stack, so the
  // taskbar and the windows above it stay above it. Each frame lays the
  // window out at that frame's size first, synchronously even when its
  // layout runs in a worker: the worker would answer later, and the frame
  // would draw a layout of another size (the one it had, or its
  // destination's), so the content would not follow the frame.
  #advanceMorphs(trees: readonly SkiaTree[], now: number): void {
    for (const run of this.#runs) {
      if (run.kind !== "morph" || run.start === null || run.morphedAt === now) continue;
      run.morphedAt = now;
      const elapsed = run.duration === 0 ? 1 : Math.min(1, (now - run.start) / run.duration);
      const paced = [...run.morph.keys()].some((tree) => tree.pacer)
        ? (run.paced ??= {
            at: run.duration === 0 ? WINDOW_PACED_MORPH_MS : 0,
            // The first picture takes a program longest: it is a whole step.
            steppedAt: run.start - PACED_STEP_MS,
            waiting: false,
          })
        : null;
      const wanted = (
        tree: SkiaTree,
        { from, to }: { from: WindowEffectRect; to: WindowEffectRect },
      ) => {
        const t = paced
          ? windowMoveProgress(Math.min(1, paced.at / WINDOW_PACED_MORPH_MS))
          : windowMorphProgress(elapsed);
        const frame = {
          left: from.left + (to.left - from.left) * t,
          top: from.top + (to.top - from.top) * t,
          width: from.width + (to.width - from.width) * t,
          height: from.height + (to.height - from.height) * t,
        };
        return tree.pacer?.frame(frame, null) ?? { frame, waiting: false };
      };
      const shown = [...run.morph].filter(([tree]) => !tree.stopped && trees.includes(tree));
      if (paced) {
        const waits = () => shown.some(([tree, way]) => wanted(tree, way).waiting);
        paced.waiting = waits();
        // Its picture is there: on to the next size, in this frame.
        if (!paced.waiting && paced.at < WINDOW_PACED_MORPH_MS) {
          paced.at += windowPacedStep(now - paced.steppedAt);
          paced.steppedAt = now;
          paced.waiting = waits();
        }
      }
      for (const [tree, way] of shown) {
        tree.effectGeometry = { ...wanted(tree, way).frame };
        const started = morphDebugging() ? performance.now() : 0;
        tree.exactLayout(() => {
          tree.flush();
        });
        if (morphDebugging()) morphTrace(tree, elapsed, performance.now() - started);
      }
    }
  }
  paint(
    canvas: SkiaCanvas,
    trees: readonly SkiaTree[],
    scale: number,
    width: number,
    height: number,
    paint: (tree: SkiaTree, canvas: SkiaCanvas) => void,
  ): void {
    this.#painted = true;
    this.#viewport = { width, height };
    // A frame `advance` published bounded: every draw must land inside it,
    // and nothing may start or end (the renderer then composes it whole).
    // Something queued, grabbed or captured since the renderer read it (a
    // prepare- or blit-time callback) replanned the effects: whole too.
    const published = this.#published;
    const bounded = published?.kind === "rects" ? published.rects : null;
    const overflow = () => {
      if (bounded) this.#overflow = true;
    };
    if (this.#dropMeshEffects() || this.#planned !== published) overflow();
    const inside = (bounds: Rect | null) => {
      if (bounded && (!bounds || !bounded.some((rect) => contains(rect, bounds))))
        this.#overflow = true;
    };
    // This frame presents whatever ended before it. A second compose in one
    // frame (the drain's fallback) may clear it again: that compose draws
    // the live windows itself.
    this.#settle = null;
    // `advance` read this frame's clock already; the frame keeps it.
    const now = this.#frameNow ?? this.now();
    for (const request of this.#closeCaptures) {
      overflow();
      this.#closeCaptures.delete(request);
      const saved = new Map<SkiaTree, Snapshot>();
      try {
        for (const tree of request.trees) {
          if (tree.stopped || !trees.includes(tree)) continue;
          const previous = this.#preparedClose.get(tree);
          this.#preparedClose.delete(tree);
          previous?.image.delete();
          const snapshot = this.#capture(tree, canvas, scale, paint);
          this.#preparedClose.set(tree, snapshot);
          saved.set(tree, snapshot);
        }
      } catch (error) {
        console.error("[skia-effects] Close snapshot failed", error);
      }
      request.resolve(() => {
        for (const [tree, snapshot] of saved)
          if (this.#preparedClose.get(tree) === snapshot) {
            this.#preparedClose.delete(tree);
            snapshot.image.delete();
          }
      });
    }
    for (const [tree, snapshot] of this.#minimized)
      if (!trees.includes(tree)) {
        this.#minimized.delete(tree);
        snapshot.image.delete();
      }
    for (const run of Array.from(this.#runs)) {
      if (!this.#runs.has(run) || run.start !== null) continue;
      overflow();
      // A new window the renderer holds back from its first presentation
      // (left out of `trees` meanwhile) starts its effect once it is shown;
      // the hold is far shorter than the wait for a first layout.
      if (run.trees.some((tree) => !tree.stopped && tree.firstPaintHeld)) {
        if (now - run.queuedAt >= LAYOUT_WAIT_MS) this.#land(run);
        continue;
      }
      if (run.trees.some((tree) => tree.stopped || !trees.includes(tree))) {
        this.#finish(run, false);
        continue;
      }
      // A window whose layout worker has not answered yet has nothing to
      // capture: its effect starts with its first layout (#1974), or, after
      // a bounded wait, lands its end state without playing.
      if (run.trees.some((tree) => !tree.layout.has(tree.scene.rootId))) {
        if (now - run.queuedAt >= LAYOUT_WAIT_MS) this.#land(run);
        continue;
      }
      run.start = now;
      run.steppedAt = now;
      run.onFrame?.(0);
      if (!this.#runs.has(run) || this.#disposed) continue;
      if (run.trees.some((tree) => tree.stopped)) {
        this.#finish(run, false);
        continue;
      }
      if (run.kind === "morph") {
        const from = new Map(run.trees.map((tree) => [tree, tree.rect(tree.scene.rootId)]));
        const apply = run.apply;
        run.apply = undefined;
        // Left where another morph had brought it (`#finish`).
        for (const tree of run.trees) tree.effectGeometry = null;
        apply?.();
        // The destination is laid out now, synchronously even for a window
        // whose layout runs in a worker, and kept: every frame then lays out
        // once, at its own size, rather than again at the destination.
        for (const tree of run.trees) {
          if (tree.stopped) continue;
          const to = tree.exactLayout(() => tree.rect(tree.scene.rootId));
          const originalRect = from.get(tree);
          if (!originalRect) throw new Error("Window morph lost its original geometry");
          run.morph.set(tree, { from: originalRect, to });
          // It is still where it was: nothing hears, or shows, the
          // destination before it gets there.
          tree.effectGeometry = { ...originalRect };
          tree.exactLayout(() => {
            tree.flush();
          });
        }
        continue;
      }
      for (const tree of run.trees) {
        const saved = run.reverse ? this.#minimized.get(tree) : undefined;
        if (saved) this.#minimized.delete(tree);
        const snapshot =
          run.snapshots.get(tree) ?? saved ?? this.#capture(tree, canvas, scale, paint);
        if (saved) snapshot.rect = gutterRect(tree.rect(tree.scene.rootId));
        run.snapshots.set(tree, snapshot);
        if (run.style)
          run.effects.set(
            tree,
            new SkiaDissolve(
              this.backend,
              run.style,
              this.kit,
              canvas,
              snapshot.image,
              snapshot.rect,
              run.origin,
            ),
          );
      }
      const apply = run.apply;
      run.apply = undefined;
      apply?.();
    }
    // Morphs `advance` has not moved this frame (one that started above).
    this.#advanceMorphs(trees, now);
    const skipped = new Set<SkiaTree>();
    for (const run of this.#runs) {
      if (run.kind === "morph") continue;
      // Its windows are left out without a draw of its own (it waits for a
      // first layout): what shows there is not bounded by a mesh.
      if (run.start === null) run.drawn = "full";
      for (const tree of run.trees) skipped.add(tree);
    }
    if (this.#stepWobbles(trees, now)) overflow();
    for (const wobble of this.#wobbles) for (const tree of wobble.trees) skipped.add(tree);
    for (const tree of trees)
      if (!tree.stopped && tree.visible && !skipped.has(tree)) paint(tree, canvas);
    canvas.save();
    canvas.scale(scale, scale);
    try {
      for (const wobble of this.#wobbles) {
        const drawn: Rect[] = [];
        for (const tree of wobble.trees) {
          // Capture with the unscaled frame canvas transform: the offscreen has
          // its own matrix and paint applies the supplied display scale once.
          const snapshot = this.#capture(tree, canvas, scale, paint);
          try {
            const positions = this.#wobblePositions(wobble, snapshot.rect);
            const bounds = pointsBounds(positions);
            inside(bounds);
            drawn.push(bounds);
            this.#mesh.draw(canvas, snapshot.image, texturedGrid(positions, 16, 16), width, height);
          } finally {
            snapshot.image.delete();
          }
        }
        wobble.drawn = drawn;
      }
      for (const run of Array.from(this.#runs)) {
        // Not started: it waits for its windows' first layout, and its
        // duration counts from there.
        if (!this.#runs.has(run) || run.start === null) continue;
        const { elapsed, progress } = this.#timing(run, now);
        this.#stepRun(run, now);
        if (!this.#runs.has(run) || this.#disposed) {
          overflow();
          continue;
        }
        if (run.kind !== "dissolve" && run.trees.some((tree) => tree.stopped)) {
          overflow();
          this.#finish(run, false);
          continue;
        }
        const draws = this.#runDraws(run, progress, width, height);
        const drawn = this.#runExtras(run);
        let unbounded = false;
        for (const draw of draws) {
          inside(draw.bounds);
          if (draw.bounds) drawn.push(draw.bounds);
          else unbounded = true;
          const effect = run.effects.get(draw.tree);
          if (effect) effect.draw(canvas, draw.snapshot.rect, progress, width, height, scale);
          else {
            const positions = draw.positions;
            if (!positions) throw new Error("Window effect has no mesh positions");
            this.#mesh.draw(
              canvas,
              draw.snapshot.image,
              texturedGrid(positions, draw.cols, draw.rows),
              width,
              height,
            );
          }
        }
        // Drawing can finish the run through a reentrant callback; read its current state.
        const stillStarted = () => run.start !== null;
        if (stillStarted()) run.drawn = unbounded ? "full" : drawn;
        const there = !run.paced || (run.paced.at >= WINDOW_PACED_MORPH_MS && !run.paced.waiting);
        if (elapsed === 1 && there) {
          overflow();
          this.#finish(run, true);
        }
      }
    } finally {
      canvas.restore();
    }
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const errors: unknown[] = [];
    for (const run of Array.from(this.#runs))
      try {
        this.#finish(run, false);
      } catch (e) {
        errors.push(e);
      }
    for (const snapshot of this.#minimized.values())
      try {
        snapshot.image.delete();
      } catch (e) {
        errors.push(e);
      }
    for (const snapshot of this.#preparedClose.values())
      try {
        snapshot.image.delete();
      } catch (e) {
        errors.push(e);
      }
    for (const request of this.#closeCaptures) request.resolve(() => {});
    try {
      this.#mesh.dispose();
    } catch (e) {
      errors.push(e);
    }
    this.#minimized.clear();
    this.#preparedClose.clear();
    this.#closeCaptures.clear();
    for (const wobble of Array.from(this.#wobbles)) this.#endWobble(wobble);
    if (errors.length) throw new AggregateError(errors, "Window effects teardown failed");
  }
}
