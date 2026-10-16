import { windowMorphProgress } from "./window-motion.ts";
import { animationDuration } from "./animation-duration.ts";
import type { WidgetId } from "../../gui/widget-kernel.ts";
import type { SkiaApi, SkiaCanvas, SkiaImage } from "./skia-api.ts";
import type { SkiaTree } from "./skia-renderer.ts";
import type { SkiaEffectMeshBackend } from "./skia-effect-mesh.ts";
import type {
  PanelBuild,
  PanelBuildStep,
  WindowEffectsHost,
  WindowEffectRect,
  WindowWobbleGesture,
} from "./window-effects-contract.ts";
import { FLICKER_MS, flickerOpacity, flickerSweepMs } from "./flicker-schedule.ts";
import { storageHost } from "../storage-host.ts";
import { SkiaDissolve } from "./skia-dissolve.ts";
import { BURN_STYLE } from "./window-effects-burn-style.ts";
import { DUST_STYLE } from "./window-effects-dust-style.ts";
import { FADE_STYLE } from "./window-effects-fade-style.ts";
import { WIPE_STYLE } from "./window-effects-wipe-style.ts";
import { INTERLACE_STYLE } from "./window-effects-interlace-style.ts";
import type { DissolveStyle } from "./window-effects-dissolve-model.ts";
import { buildGeniePositions, COLS, ROWS, BASE_DURATION } from "./window-effects-genie-model.ts";
import { SkiaTexturedMesh, texturedGrid } from "./skia-textured-mesh.ts";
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
  duration: number;
  reverse: boolean;
  kind: "dissolve" | "genie" | "flip" | "morph" | "sheet";
  style?: DissolveStyle;
  origin?: WindowEffectRect | null;
  target?: WindowEffectRect;
  sheetTarget?: () => WindowEffectRect;
  onFrame?: (progress: number) => void;
  snapshots: Map<SkiaTree, Snapshot>;
  effects: Map<SkiaTree, SkiaDissolve>;
  resolve: (played: boolean) => void;
  done?: () => void;
  apply?: () => void;
};
type Wobble = {
  trees: readonly SkiaTree[];
  model: WobbleModel;
  released: boolean;
  last: number;
  remainder: number;
};

/** One window's panel build: held until its arrival lands, then swept in. */
type Build = {
  readonly build: PanelBuild;
  /** The controls hidden while the arrival plays. */
  readonly held: ReadonlySet<WidgetId>;
  /** The sweep, once it started (scaled ms from `start`). */
  steps: ReadonlyMap<WidgetId, PanelBuildStep> | null;
  start: number;
  end: number;
  duration: number;
  /** A hold that never reaches its sweep gives the controls back by then. */
  readonly backstop: number;
  /** The latest reveal of this window; only its arrival starts the sweep. */
  reveal: number;
};
/** How long a hold may wait for its arrival before giving the controls back. */
const HOLD_BACKSTOP_MS = 3000;

// `localStorage["yore.fx.flickerDebug"]="1"` → each panel build's hold,
// sweep and end as `[fx-flicker]` lines (a canvas renderer has no DOM to
// inspect for the held controls).
function flickerDbg(...args: unknown[]): void {
  let on = false;
  try {
    on = storageHost().local.get("yore.fx.flickerDebug") === "1";
  } catch {
    // No storage bound (a headless test): the log stays off.
  }
  if (on) console.log("[fx-flicker]", ...args);
}

/** Window overlays share the desktop's acquired GPU frame and frame clock.
 * A queued capture is admitted only for the exact still-mounted tree. */
export class SkiaWindowEffects implements WindowEffectsHost {
  readonly #runs = new Set<Run>();
  readonly #builds = new Map<SkiaTree, Build>();
  /** The current frame's time, read by the painters' `effectOpacity`. */
  #clock = 0;
  #revealToken = 0;
  readonly #minimized = new Map<SkiaTree, Snapshot>();
  readonly #preparedClose = new Map<SkiaTree, Snapshot>();
  readonly #closeCaptures = new Set<CloseCapture>();
  readonly #wobbles = new Set<Wobble>();
  #disposed = false;
  readonly #mesh: SkiaTexturedMesh;
  #painted = false;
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
  hostsEnabled = (): boolean =>
    !this.#disposed && this.#painted && (this.backend.available?.() ?? true);
  prepareCloseCapture: NonNullable<WindowEffectsHost["prepareCloseCapture"]> = (ids) => {
    if (!this.hostsEnabled()) return Promise.resolve(() => {});
    const trees = this.#members(ids);
    if (!trees.length) return Promise.resolve(() => {});
    return new Promise((resolve) => {
      this.#closeCaptures.add({ trees, resolve });
      this.invalidate();
    });
  };
  get animating(): boolean {
    return this.#runs.size > 0 || this.#wobbles.size > 0 || this.#builds.size > 0;
  }
  /** Hide a window's controls now, so the arrival is captured as an empty panel. */
  #hold(tree: SkiaTree, build: PanelBuild): void {
    const held = new Set(build.units());
    const now = this.now();
    this.#builds.set(tree, {
      build,
      held,
      steps: null,
      start: now,
      end: now,
      duration: 0,
      backstop: now + animationDuration(HOLD_BACKSTOP_MS),
      reveal: 0,
    });
    tree.painter.effectOpacity = (id) => this.#opacity(tree, id);
    flickerDbg("hold", tree.scene.rootId, { units: held.size });
    this.invalidate();
  }
  /** Start the sweep: the shared steps, read now that the frame has landed. */
  #sweep(tree: SkiaTree): void {
    const value = this.#builds.get(tree);
    if (!value || value.steps || tree.stopped) return;
    let steps: readonly PanelBuildStep[] = [];
    try {
      steps = value.build.steps();
    } catch (error) {
      console.error("[skia-effects] Panel build steps failed", error);
    }
    const scaled = steps.map((step) => ({ ...step, delay: animationDuration(step.delay) }));
    value.steps = new Map(scaled.map((step) => [step.id, step]));
    value.duration = animationDuration(FLICKER_MS);
    value.start = this.now();
    value.end = value.start + animationDuration(flickerSweepMs(steps));
    flickerDbg("sweep", tree.scene.rootId, {
      steps: steps.length,
      order: steps.map((step) => step.id),
      ms: Math.round(value.end - value.start),
    });
    this.invalidate();
  }
  #endBuild(tree: SkiaTree): void {
    if (!this.#builds.delete(tree)) return;
    tree.painter.effectOpacity = () => undefined;
    flickerDbg("end", tree.scene.rootId);
    this.invalidate();
  }
  /** A control's flicker opacity this frame, or undefined when it has none. */
  #opacity(tree: SkiaTree, id: WidgetId): number | undefined {
    const value = this.#builds.get(tree);
    if (!value) return undefined;
    if (!value.steps) return value.held.has(id) ? 0 : undefined;
    const step = value.steps.get(id);
    if (!step) return undefined;
    return flickerOpacity(step.delay, step.animate, this.#clock - value.start, value.duration);
  }
  #members(ids: readonly WidgetId[]): SkiaTree[] {
    return this.trees().filter((tree) => ids.includes(tree.scene.rootId));
  }
  #queue(
    ids: readonly WidgetId[],
    spec: Omit<Run, "trees" | "start" | "snapshots" | "effects" | "resolve">,
  ): Promise<boolean> {
    if (this.#disposed) return Promise.resolve(false);
    const trees = this.#members(ids);
    if (!trees.length) return Promise.resolve(false);
    for (const wobble of this.#wobbles)
      if (wobble.trees.some((tree) => trees.includes(tree))) this.#wobbles.delete(wobble);
    for (const run of Array.from(this.#runs))
      if (run.trees.some((tree) => trees.includes(tree))) this.#finish(run, false);
    return new Promise((resolve) => {
      const run: Run = {
        ...spec,
        trees,
        start: null,
        snapshots: new Map(),
        effects: new Map(),
        resolve,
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
    void this.#queue(ids, {
      kind: "flip",
      duration: 300,
      target,
      reverse: direction === "restore",
      done,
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
  // The panel build is held on the scene before the arrival's capture (the
  // painter leaves held controls out, so the interlace opens an empty panel),
  // then swept in with the shared flicker once the arrival resolves. Policy
  // asks for it with hosts off too: then there is no arrival to play, and the
  // sweep starts at once.
  reveal: WindowEffectsHost["reveal"] = (ids, style = "fade", options) => {
    const token = ++this.#revealToken;
    const builds: SkiaTree[] = [];
    for (const tree of this.#members(ids)) {
      const held = this.#builds.get(tree);
      if (!held && options?.panelBuild && !this.#disposed && !this.reducedMotion()) {
        const build = options.panelBuild(tree.scene.rootId);
        if (build) this.#hold(tree, build);
      }
      // A second reveal of a held window cancels the first one's run: the
      // sweep then waits for this one's arrival instead.
      const value = this.#builds.get(tree);
      if (value && !value.steps) {
        value.reveal = token;
        builds.push(tree);
      }
    }
    const played = this.hostsEnabled()
      ? this.#queue(ids, {
          kind: "dissolve",
          style: style === "interlace" ? INTERLACE_STYLE : FADE_STYLE,
          duration: style === "interlace" ? 350 : 500,
          reverse: true,
        })
      : Promise.resolve(false);
    if (!builds.length) return played;
    flickerDbg("reveal", ids, { token, hosts: this.hostsEnabled(), held: builds.length });
    return played.finally(() => {
      for (const tree of builds) if (this.#builds.get(tree)?.reveal === token) this.#sweep(tree);
    });
  };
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
    const trees = this.#members(ids);
    if (!trees.length || this.#disposed || this.reducedMotion()) return null;
    for (const value of this.#wobbles)
      if (value.trees.some((tree) => trees.includes(tree))) this.#wobbles.delete(value);
    const rect = this.#bounds(trees);
    const model = createModel(rect, grab ? anchorIndexFor(rect, grab.x, grab.y) : 0);
    const value: Wobble = { trees, model, released: false, last: this.now(), remainder: 0 };
    this.#wobbles.add(value);
    this.invalidate();
    return {
      release: () => {
        value.released = true;
        setAnchor(model, MIDDLE_ANCHOR);
        this.invalidate();
      },
      cancel: () => {
        this.#wobbles.delete(value);
        this.invalidate();
      },
      anchorAt: (x, y) => {
        setAnchor(model, anchorIndexFor(model.rect, x, y));
      },
    };
  };
  #bounds(trees: readonly SkiaTree[]): WindowEffectRect {
    const rects = trees.map((tree) => tree.rect(tree.scene.rootId));
    const left = Math.min(...rects.map((r) => r.left)),
      top = Math.min(...rects.map((r) => r.top));
    return {
      left,
      top,
      width: Math.max(...rects.map((r) => r.right)) - left,
      height: Math.max(...rects.map((r) => r.bottom)) - top,
    };
  }
  #capture(
    tree: SkiaTree,
    canvas: SkiaCanvas,
    scale: number,
    paint: (tree: SkiaTree, canvas: SkiaCanvas) => void,
  ): Snapshot {
    const bounds = tree.rect(tree.scene.rootId);
    const rect = {
      left: bounds.left - 16,
      top: bounds.top - 16,
      width: bounds.width + 32,
      height: bounds.height + 32,
    };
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
  #finish(run: Run, played: boolean): void {
    if (!this.#runs.delete(run)) return;
    const errors: unknown[] = [];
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
    run.resolve(played);
    if (errors.length) throw new AggregateError(errors, "Window effect settlement failed");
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
    const now = this.now();
    this.#clock = now;
    for (const [tree, value] of Array.from(this.#builds)) {
      if (tree.stopped || !trees.includes(tree)) this.#endBuild(tree);
      else if (value.steps && now >= value.end) this.#endBuild(tree);
      else if (!value.steps && now >= value.backstop) this.#sweep(tree);
    }
    for (const request of this.#closeCaptures) {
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
      if (run.trees.some((tree) => tree.stopped || !trees.includes(tree))) {
        this.#finish(run, false);
        continue;
      }
      run.start = now;
      run.onFrame?.(0);
      if (!this.#runs.has(run) || this.#disposed) continue;
      if (run.trees.some((tree) => tree.stopped)) {
        this.#finish(run, false);
        continue;
      }
      for (const tree of run.trees) {
        const saved = run.reverse ? this.#minimized.get(tree) : undefined;
        if (saved) this.#minimized.delete(tree);
        const snapshot =
          run.snapshots.get(tree) ?? saved ?? this.#capture(tree, canvas, scale, paint);
        if (saved) {
          const live = tree.rect(tree.scene.rootId);
          snapshot.rect = {
            left: live.left - 16,
            top: live.top - 16,
            width: live.width + 32,
            height: live.height + 32,
          };
        }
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
    const skipped = new Set(Array.from(this.#runs).flatMap((run) => [...run.trees]));
    for (const wobble of Array.from(this.#wobbles)) {
      if (wobble.trees.some((tree) => tree.stopped || !tree.visible || !trees.includes(tree))) {
        this.#wobbles.delete(wobble);
        continue;
      }
      setRect(wobble.model, this.#bounds(wobble.trees));
      wobble.remainder = stepModel(wobble.model, now - wobble.last + wobble.remainder);
      wobble.last = now;
      if (wobble.released && isSettled(wobble.model)) {
        this.#wobbles.delete(wobble);
        continue;
      }
      for (const tree of wobble.trees) skipped.add(tree);
    }
    for (const tree of trees)
      if (!tree.stopped && tree.visible && !skipped.has(tree)) paint(tree, canvas);
    canvas.save();
    canvas.scale(scale, scale);
    try {
      for (const wobble of this.#wobbles)
        for (const tree of wobble.trees) {
          // Capture with the unscaled frame canvas transform: the offscreen has
          // its own matrix and paint applies the supplied display scale once.
          const snapshot = this.#capture(tree, canvas, scale, paint);
          try {
            const positions = new Float32Array(17 * 17 * 2);
            evaluateSubMesh(
              wobble.model,
              rangeWithin(wobble.model.rect, snapshot.rect),
              16,
              16,
              positions,
            );
            this.#mesh.draw(canvas, snapshot.image, texturedGrid(positions, 16, 16), width, height);
          } finally {
            snapshot.image.delete();
          }
        }
      for (const run of Array.from(this.#runs)) {
        if (!this.#runs.has(run)) continue;
        const elapsed = run.duration === 0 ? 1 : Math.min(1, (now - run.start!) / run.duration);
        const progress = run.reverse ? 1 - elapsed : elapsed;
        run.onFrame?.(elapsed);
        if (!this.#runs.has(run) || this.#disposed) continue;
        if (run.kind !== "dissolve" && run.trees.some((tree) => tree.stopped)) {
          this.#finish(run, false);
          continue;
        }
        for (const [tree, snapshot] of run.snapshots) {
          if (run.kind === "morph") {
            if (tree.stopped || !trees.includes(tree)) continue;
            const dest = tree.rect(tree.scene.rootId);
            const start = snapshot.rect;
            const t = windowMorphProgress(progress);
            tree.effectGeometry = {
              left: start.left + 16 + (dest.left - start.left - 16) * t,
              top: start.top + 16 + (dest.top - start.top - 16) * t,
              width: start.width - 32 + (dest.width - start.width + 32) * t,
              height: start.height - 32 + (dest.height - start.height + 32) * t,
            };
            canvas.save();
            try {
              tree.flush();
              canvas.scale(1 / scale, 1 / scale);
              paint(tree, canvas);
            } finally {
              canvas.restore();
              tree.effectGeometry = null;
              if (!tree.stopped) tree.flush();
            }
            continue;
          }
          const effect = run.effects.get(tree);
          if (effect) {
            effect.draw(canvas, snapshot.rect, progress, width, height, scale);
            continue;
          }
          let positions: Float32Array;
          let cols = 1,
            rows = 1;
          if (run.kind === "genie" || run.kind === "sheet") {
            cols = COLS;
            rows = ROWS;
            positions = new Float32Array((cols + 1) * (rows + 1) * 2);
            buildGeniePositions(
              positions,
              run.kind === "sheet"
                ? {
                    ...snapshot.rect,
                    left: tree.rect(tree.scene.rootId).left - 16,
                    top: tree.rect(tree.scene.rootId).top - 16,
                  }
                : snapshot.rect,
              run.sheetTarget?.() ?? run.target!,
              progress,
              width,
              height,
              run.kind === "sheet",
            );
            for (let i = 0; i < positions.length; i += 2) {
              positions[i] = ((positions[i]! + 1) * width) / 2;
              positions[i + 1] = ((1 - positions[i + 1]!) * height) / 2;
            }
          } else {
            const dest = run.target!;
            const t = 1 - Math.pow(1 - progress, 3);
            const r = snapshot.rect;
            const left = r.left + (dest.left - r.left) * t,
              top = r.top + (dest.top - r.top) * t;
            const w = r.width + (dest.width - r.width) * t,
              h = r.height + (dest.height - r.height) * t;
            positions = new Float32Array([
              left,
              top,
              left + w,
              top,
              left,
              top + h,
              left + w,
              top + h,
            ]);
          }
          this.#mesh.draw(
            canvas,
            snapshot.image,
            texturedGrid(positions, cols, rows),
            width,
            height,
          );
        }
        if (elapsed === 1) this.#finish(run, true);
      }
    } finally {
      canvas.restore();
    }
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const tree of Array.from(this.#builds.keys())) this.#endBuild(tree);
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
    this.#wobbles.clear();
    if (errors.length) throw new AggregateError(errors, "Window effects teardown failed");
  }
}
