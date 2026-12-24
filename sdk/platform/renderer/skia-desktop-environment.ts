import type { SkiaDesktopGeometry, SkiaDesktopAcquiredFrame } from "./skia-frame-contract.ts";
import { normalizeSafeArea, sameSafeArea, type SafeAreaInsets } from "../viewport.ts";
export type { SkiaDesktopGeometry, SkiaDesktopAcquiredFrame } from "./skia-frame-contract.ts";
import { registerWindowPreviews } from "./window-preview.ts";
import { SkiaDesktopEffects } from "./skia-desktop-effects.ts";
import { registerDesktopEffects } from "./desktop-effects.ts";
import type { SkiaEffectMeshBackend } from "./skia-effect-mesh.ts";
import { SkiaWindowEffects } from "./skia-window-effects.ts";
import { registerWindowEffects } from "./window-effects.ts";
import type { SkiaApi as CanvasKit, SkiaSurface as Surface } from "./skia-api.ts";
import type { Dispose } from "../../gui/widget-kernel.ts";
import type {
  DesktopInputRootReceipt,
  DesktopInputRoots,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../desktop-input-routing.ts";
import { RENDERER_ROOT_RETIREMENT } from "../desktop-input-routing.ts";
import {
  CORE_FONT_ASSETS,
  onCoreCodeFontChange,
  onCoreMonoFontChange,
  WINDOW_TYPOGRAPHY,
} from "../font-assets.ts";
import { UiEnvironment, type UiEnvironmentServices } from "../ui-environment.ts";
import type { TypographyState } from "./types.ts";
import { SkiaText } from "./skia-text.ts";
import {
  SkiaWidgetRenderer,
  type SkiaLayoutProvider,
  type SkiaTarget,
  type SkiaTree,
} from "./skia-renderer.ts";
import { windowBudget } from "../window-budget.ts";
import { storageHost } from "../storage-host.ts";
import { outputDamageDisabled } from "./output-damage-debug.ts";
import { noteFrameCause, paintTraceEnabled } from "./skia-paint-trace.ts";
import {
  FULL_DAMAGE,
  NO_DAMAGE,
  isEmpty,
  unionDamage,
  type OutputDamage,
} from "./output-damage.ts";
import type { RenderPatch } from "./types.ts";
import {
  installSkiaPerformance,
  skiaFrameProfiler,
  noteSkiaDamage,
  profileSkiaFrame,
  profileSkiaPhase,
} from "./skia-performance.ts";

export type SkiaDesktopResource<T> =
  | { readonly ownership: "supplied"; readonly value: T }
  | {
      readonly ownership: "owned";
      readonly value: T;
      readonly dispose: Dispose;
    };

export interface SkiaDesktopFrameTarget extends SkiaDesktopGeometry {
  readonly surface: SkiaDesktopResource<Surface>;
}

export interface SkiaDesktopFrameSnapshot {
  readonly surface: Surface;
  readonly surfacePixels: { readonly width: number; readonly height: number };
  readonly geometry: {
    readonly width: number;
    readonly height: number;
    readonly scale: number;
    readonly safeArea?: SafeAreaInsets;
  };
}

export interface SkiaDesktopFrameReceipt {
  readonly frame: SkiaDesktopFrameSnapshot;
  /** What the frame changed on the surface, in device px (`NO_DAMAGE`: the
   *  surface is as presented before). A static target's receipt is one
   *  object for the target's life, so this reads its latest frame's damage
   *  (`NO_DAMAGE` before the first). The surface always holds the complete
   *  frame; damage only says which part of it is new. */
  readonly damage: OutputDamage;
  /** What it changed of itself: as `damage`, but not everything where a host
   *  asked for a whole frame (`drawNow`). */
  readonly changed: OutputDamage;
  current(): boolean;
}

export type SkiaDesktopFrameInstallation =
  | {
      /** No host ownership was acquired; the caller still owns `candidate`. */
      readonly status: "rejected";
      readonly error: unknown;
    }
  | {
      /** The host acquired `candidate` before any observable publication.
       * It remains host-owned even when `terminalError` is present. */
      readonly status: "installed";
      readonly receipt: SkiaDesktopFrameReceipt;
      readonly terminalError?: unknown;
    };

interface SkiaDesktopEnvironmentCommonOptions {
  readonly editingHost?: SkiaTarget["editingHost"];
  /** The host's system print dialog (`SkiaTarget.printDocument`). */
  readonly printDocument?: SkiaTarget["printDocument"];
  /** GPU surfaces a worker Canvas can draw into (native WebGL). */
  readonly workerSurfaces?: SkiaTarget["workerSurfaces"];
  readonly pointerLockHost?: SkiaTarget["pointerLockHost"];
  readonly audioMedia?: SkiaTarget["audioMedia"];
  readonly videoMedia?: SkiaTarget["videoMedia"];
  readonly kit: CanvasKit;
  /** Stable native GPU owner across transient presentation drawables. */
  readonly pictureContext?: object;
  readonly effects?: SkiaEffectMeshBackend;
  /** The layout engine; Yoga's wasm on layout workers when absent. A host
   *  with native Yoga (and no layout workers) supplies it. */
  readonly layout?: SkiaLayoutProvider;
  readonly text: SkiaDesktopResource<SkiaText>;
  readonly services: SkiaDesktopResource<Omit<UiEnvironmentServices, "geometry">>;
  readonly typography?: TypographyState;
  /** Runs synchronously after one complete draw while the receipt's target is
   * retained, on every such frame: one whose damage is empty runs it too,
   * though it skips `present`. The callback owns any immutable pixel snapshot
   * it makes. */
  readonly postDraw?: (receipt: SkiaDesktopFrameReceipt) => void;
}

export type SkiaDesktopEnvironmentOptions = SkiaDesktopEnvironmentCommonOptions &
  (
    | { readonly frame: SkiaDesktopFrameTarget; readonly presentation?: never }
    | {
        readonly frame?: never;
        readonly presentation: {
          readonly geometry: SkiaDesktopGeometry;
          /** Return null while the drawable is temporarily unavailable. Call
           * drawNow() when it becomes available again. */
          acquireFrame(geometry: SkiaDesktopGeometry): SkiaDesktopAcquiredFrame | null;
        };
      }
  );

export interface SkiaDesktopEnvironment {
  readonly environment: UiEnvironment;
  readonly renderer: SkiaWidgetRenderer;
  readonly inputRoots: DesktopInputRoots;
  readonly rootCount: number;
  /** Replacement never throws. `rejected` leaves candidate ownership with the
   * caller. `installed` transfers it to the host, including terminal failure. */
  replaceFrameTarget(candidate: SkiaDesktopFrameTarget): SkiaDesktopFrameInstallation;
  /** Publish persistent geometry for a host that acquires a fresh drawable per draw. */
  updateGeometry(candidate: SkiaDesktopGeometry): void;
  /** Paint immediately for deterministic CPU capture. Scheduled frames remain
   * the ordinary presentation path. */
  drawNow(): void;
  dispose(): void;
}

const REQUIRED_FONT_ROLES = ["ui", "mono", "display"] as const;

/** A paint-trace cause for an `apply`: its root and up to four patches, as
 *  `type#id{changed keys}`, so a re-sent patch shows what it re-sends. */
function tracePatches(root: number, patches: readonly RenderPatch[]): string {
  const shown = patches.slice(0, 4).map((patch) => {
    const keys =
      patch.type === "children"
        ? `${String(patch.children.length)} children`
        : "changes" in patch
          ? Object.keys(patch.changes).join(",")
          : "";
    return `${patch.type}#${String(patch.id)}{${keys}}`;
  });
  const more = patches.length > 4 ? ` +${String(patches.length - 4)}` : "";
  return `apply root=${String(root)} ${shown.join(" ")}${more}`;
}

/** Why the frame that just drew asks for another: what is still animating. */
function animateCause(
  trees: readonly SkiaTree[],
  renderer: SkiaWidgetRenderer,
  desktopEffects: SkiaDesktopEffects | undefined,
  effects: SkiaWindowEffects | undefined,
): string {
  const which: string[] = [];
  if (renderer.mirrorsAnimating) which.push("mirrors");
  if (desktopEffects?.animating) which.push("desktopEffects");
  if (effects?.animating) which.push("windowEffects");
  for (const tree of trees) {
    if (tree.stopped || !tree.visible) continue;
    if (tree.painter.animating) which.push(`tree#${String(tree.scene.rootId)}:painter`);
    if (tree.motionActive) which.push(`tree#${String(tree.scene.rootId)}:motion`);
  }
  return `animate:${which.join(",")}`;
}

function aggregate(primary: unknown, cleanup: unknown, message: string): never {
  if (cleanup === undefined) throw primary;
  throw new AggregateError([primary, cleanup], message);
}

interface FrameRecord {
  readonly snapshot: SkiaDesktopFrameSnapshot;
  readonly resource: SkiaDesktopResource<Surface>;
  receipt: SkiaDesktopFrameReceipt;
  released: boolean;
  /** A complete frame was presented on this target: its buffer age is 1. */
  complete: boolean;
  /** The latest frame's damage, which the receipt reads. */
  damage: OutputDamage;
  changed: OutputDamage;
}

/** The profiler's damage note: how many rects and what fraction of the surface
 *  the frame presented. A `drawNow` frame presents `FULL_DAMAGE` and is noted
 *  as fraction 1 (`SkiaFrameSample.damage`). */
function noteDamage(damage: OutputDamage, surface: Surface, age: 0 | 1): void {
  if (damage.kind === "full") {
    noteSkiaDamage(1, 1, age);
    return;
  }
  const total = surface.width() * surface.height();
  let covered = 0;
  for (const rect of damage.rects) covered += rect.width * rect.height;
  noteSkiaDamage(damage.rects.length, total > 0 ? Math.min(1, covered / total) : 0, age);
}

interface InputRootRecord {
  readonly tree: SkiaTree;
  readonly order: number;
  receipt: DesktopInputRootReceipt;
  state: "live" | "retiring" | "retired";
}

function validateGeometry(candidate: SkiaDesktopGeometry): SkiaDesktopGeometry {
  const surfacePixels = Object.freeze({ ...candidate.surfacePixels });
  const geometry = Object.freeze({
    ...candidate.geometry,
    ...(candidate.geometry.safeArea
      ? { safeArea: normalizeSafeArea(candidate.geometry.safeArea) }
      : {}),
  });
  if (
    !Number.isSafeInteger(surfacePixels.width) ||
    surfacePixels.width <= 0 ||
    !Number.isSafeInteger(surfacePixels.height) ||
    surfacePixels.height <= 0
  )
    throw new Error("Skia desktop surface capacity must use positive integer pixels");
  if (
    !Number.isFinite(geometry.width) ||
    geometry.width <= 0 ||
    !Number.isFinite(geometry.height) ||
    geometry.height <= 0 ||
    !Number.isFinite(geometry.scale) ||
    geometry.scale <= 0
  )
    throw new Error("Skia desktop geometry must have positive finite dimensions and scale");
  // A scale taken from the pixels can come out a hair over them.
  const pixels = (size: number) => Math.ceil(size * geometry.scale - 1e-6);
  const requiredWidth = pixels(geometry.width);
  const requiredHeight = pixels(geometry.height);
  if (requiredWidth > surfacePixels.width || requiredHeight > surfacePixels.height)
    throw new Error(
      `Skia desktop geometry requires ${String(requiredWidth)}x${String(requiredHeight)} pixels; surface capacity is ${String(surfacePixels.width)}x${String(surfacePixels.height)}`,
    );
  return Object.freeze({ surfacePixels, geometry });
}

function validateFrameTarget(candidate: SkiaDesktopFrameTarget): SkiaDesktopFrameSnapshot {
  const { surfacePixels, geometry } = validateGeometry(candidate);
  const surface = candidate.surface.value;
  const actualWidth = typeof surface.width === "function" ? surface.width() : null;
  const actualHeight = typeof surface.height === "function" ? surface.height() : null;
  if (
    actualWidth !== null &&
    actualHeight !== null &&
    (actualWidth !== surfacePixels.width || actualHeight !== surfacePixels.height)
  )
    throw new Error(
      `Skia desktop declared surface capacity ${String(surfacePixels.width)}x${String(surfacePixels.height)} does not match actual surface ${String(actualWidth)}x${String(actualHeight)}`,
    );
  return Object.freeze({ surface, surfacePixels, geometry });
}

/** Multi-root CPU/Skia realization. Window lifetime and stacking decisions
 * remain in DesktopWindowSystem; this host only realizes the resulting roots. */
export async function createSkiaDesktopEnvironment(
  options: SkiaDesktopEnvironmentOptions,
): Promise<SkiaDesktopEnvironment> {
  const baseServices = options.services.value;
  const frames = new Set<FrameRecord>();
  const geometryListeners = new Set<() => void>();
  const rootRetiringListeners = new Set<(root: DesktopInputRootReceipt) => void>();
  let initialSurfaceAcquired = options.frame !== undefined;
  let presentationGeometry: SkiaDesktopGeometry | null = null;
  let acquiredFrame: SkiaDesktopAcquiredFrame | null = null;
  let textReleased = false;
  let servicesReleased = false;
  let activeFrame: FrameRecord | null = null;
  let disposed = false;
  // Host callbacks can synchronously retire the environment. Read live state
  // after each callback rather than relying on control-flow narrowing.
  const isDisposed = () => disposed;
  const requireFrame = (record: FrameRecord | null): FrameRecord => {
    if (!record) throw new Error("Skia desktop has no active static frame");
    return record;
  };
  const requireGeometry = (geometry: SkiaDesktopGeometry | null): SkiaDesktopGeometry => {
    if (!geometry) throw new Error("Skia desktop has no presentation geometry");
    return geometry;
  };
  let drawing = false;
  let presenting = false;
  let publishingGeometry = false;
  let releasePending = false;
  let cancelFrame: Dispose | null = null;
  let environment: UiEnvironment;

  const makeRecord = (candidate: SkiaDesktopFrameTarget): FrameRecord => {
    const snapshot = validateFrameTarget(candidate);
    const record: FrameRecord = {
      snapshot,
      resource: candidate.surface,
      receipt: null as unknown as SkiaDesktopFrameReceipt,
      released: false,
      complete: false,
      damage: NO_DAMAGE,
      changed: NO_DAMAGE,
    };
    record.receipt = Object.freeze({
      frame: snapshot,
      get damage() {
        return record.damage;
      },
      get changed() {
        return record.changed;
      },
      current: () => !isDisposed() && !record.released && activeFrame === record,
    });
    return record;
  };

  const releaseSurface = (resource: SkiaDesktopResource<Surface>): void => {
    if (resource.ownership === "owned") resource.dispose();
  };
  const releaseFrame = (record: FrameRecord): void => {
    if (record.released) return;
    record.released = true;
    frames.delete(record);
    releaseSurface(record.resource);
  };
  let desktopEffects: SkiaDesktopEffects | undefined;
  let stopDesktopEffects: (() => void) | undefined;
  let effects: SkiaWindowEffects | undefined;
  let stopEffects: (() => void) | undefined;
  let stopMonoFont: Dispose | undefined;
  let stopCodeFont: Dispose | undefined;
  /** Set once the renderer exists: an initialization that fails before
   *  then has none to release. */
  let releaseRendererObjects: (() => void) | undefined;
  const releaseResources = () => {
    const errors: unknown[] = [];
    stopMonoFont?.();
    stopCodeFont?.();
    try {
      stopEffects?.();
      effects?.dispose();
    } catch (error) {
      errors.push(error);
    }
    try {
      stopDesktopEffects?.();
      desktopEffects?.dispose();
    } catch (error) {
      errors.push(error);
    }
    for (const record of Array.from(frames)) {
      try {
        releaseFrame(record);
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      releaseRendererObjects?.();
    } catch (error) {
      errors.push(error);
    }
    geometryListeners.clear();
    rootRetiringListeners.clear();
    if (!textReleased) {
      textReleased = true;
      try {
        if (options.text.ownership === "owned") options.text.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    if (!servicesReleased) {
      servicesReleased = true;
      try {
        if (options.services.ownership === "owned") options.services.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Skia desktop resource teardown failed");
  };
  const busy = () => drawing || presenting || publishingGeometry;
  const drainRelease = () => {
    if (!releasePending || busy()) return;
    releasePending = false;
    releaseResources();
  };

  let initialPreferences: ReturnType<UiEnvironmentServices["preferences"]["read"]>;
  try {
    if (options.presentation) {
      presentationGeometry = validateGeometry(options.presentation.geometry);
    } else {
      const initial = makeRecord(options.frame);
      frames.add(initial);
      activeFrame = initial;
      initialSurfaceAcquired = false;
    }
    await baseServices.fonts.ready(REQUIRED_FONT_ROLES);
    initialPreferences = baseServices.preferences.read();
  } catch (error) {
    const cleanupErrors: unknown[] = [];
    if (initialSurfaceAcquired) {
      initialSurfaceAcquired = false;
      try {
        if (!options.frame) throw new Error("Skia desktop initialization has no acquired surface");
        releaseSurface(options.frame.surface);
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    try {
      releaseResources();
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    if (cleanupErrors.length)
      throw new AggregateError([error, ...cleanupErrors], "Skia desktop initialization failed");
    throw error;
  }

  const services: UiEnvironmentServices = Object.freeze({
    ...baseServices,
    geometry: Object.freeze({
      read: () => {
        if (isDisposed()) throw new Error("Skia desktop environment is disposed");
        return (presentationGeometry ?? requireFrame(activeFrame).snapshot).geometry;
      },
      subscribe: (listener: () => void) => {
        if (isDisposed()) throw new Error("Skia desktop environment is disposed");
        geometryListeners.add(listener);
        return () => geometryListeners.delete(listener);
      },
    }),
  });

  const palette = { ...initialPreferences.palette };
  const roots = new Map<SkiaTree, InputRootRecord>();
  const inputRecords = new WeakMap<DesktopInputRootReceipt, InputRootRecord>();
  let nextRoot = 0;
  let inputRevision = 0;
  let invalidated = false;
  // Buffer age. Every trigger that makes the surface's previous pixels
  // unusable bumps `fullGeneration`; a frame draws at age 1 only when the
  // last complete frame was drawn at the current generation and font
  // revision. A frame snapshots both when it starts and commits them when
  // it completes, so a trigger that fires during a frame still makes the
  // next one full.
  let fullGeneration = 0;
  let completedGeneration = -1;
  let completedFontRevision = -1;
  const requestFullFrame = () => void fullGeneration++;

  let lastStackTrace = "";
  const currentTrees = () => {
    const ordered = [...roots]
      .filter(([, record]) => record.state === "live" && !record.tree.stopped)
      .sort(
        ([left, leftRecord], [right, rightRecord]) =>
          (left.authoredZIndex ?? left.scene.get(left.scene.rootId).state.layout.zIndex ?? 0) -
            (right.authoredZIndex ??
              right.scene.get(right.scene.rootId).state.layout.zIndex ??
              0) || leftRecord.order - rightRecord.order,
      );
    let traceEnabled = false;
    try {
      traceEnabled = storageHost().local.get("yore.window.stackDebug") === "1";
    } catch {
      // The renderer can be mounted in a host before storage is bound.
    }
    if (traceEnabled) {
      const trace = ordered.map(([tree, record]) => ({
        rootId: tree.scene.rootId,
        authoredZIndex: tree.authoredZIndex,
        layoutZIndex: tree.scene.get(tree.scene.rootId).state.layout.zIndex,
        order: record.order,
      }));
      const signature = JSON.stringify(trace);
      if (signature !== lastStackTrace) {
        lastStackTrace = signature;
        console.debug("[window-stack] skia roots", signature);
      }
    }
    return ordered.map(([tree]) => tree);
  };

  // Pointer routing on a root, with the handlers it runs, is that window's time.
  const chargeInput = (tree: SkiaTree, deliver: () => boolean): boolean => {
    const budget = windowBudget();
    const charge = budget.begin(tree.scene.rootId, "input");
    try {
      return deliver();
    } finally {
      budget.end(charge);
    }
  };

  let drawFrame: (timestamp?: number, presentAll?: boolean) => void;
  const schedule = () => {
    if (disposed || cancelFrame !== null || drawing) return;
    cancelFrame = services.scheduler.frame((timestamp) => {
      cancelFrame = null;
      if (!isDisposed()) drawFrame(timestamp);
    });
  };
  const invalidate = (cause: string | (() => string) = "target.invalidate") => {
    if (isDisposed()) return;
    noteFrameCause(cause);
    inputRevision++;
    invalidated = true;
    schedule();
  };
  // Either font choice changes live: update both native roles and remeasure.
  const updateMonoFonts = () => {
    const ids = (role: "mono" | "code") => CORE_FONT_ASSETS[role].map((face) => face.id);
    void options.text.value.replaceFontStacks({ mono: ids("mono"), code: ids("code") }).then(
      () => {
        requestFullFrame();
        invalidate("fonts");
      },
      (error: unknown) => {
        if (!isDisposed()) console.error("[skia-font] monospace change failed", error);
      },
    );
  };
  stopMonoFont = onCoreMonoFontChange(updateMonoFonts);
  stopCodeFont = onCoreCodeFontChange(updateMonoFonts);

  const inputRoots: DesktopInputRoots = Object.freeze({
    snapshot: () => {
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      const revision = inputRevision;
      const ordered = currentTrees()
        .reverse()
        .map((tree) => {
          const root = roots.get(tree);
          if (!root) throw new Error("Skia desktop input tree has no registered root");
          return root.receipt;
        });
      return Object.freeze({
        roots: Object.freeze(ordered),
        current: () => !isDisposed() && inputRevision === revision,
      });
    },
    cancelPointer: (root: DesktopInputRootReceipt, pointerId: number) => {
      const record = inputRecords.get(root);
      if (!record || record.receipt !== root || record.state === "retired" || record.tree.stopped)
        return;
      renderer.cancelHostInput(record.tree, { type: "pointer", pointerId });
    },
    cancelSession: (input: readonly DesktopInputRootReceipt[]) => {
      const trees: SkiaTree[] = [];
      const seen = new Set<InputRootRecord>();
      for (const root of input) {
        const record = inputRecords.get(root);
        if (
          !record ||
          record.receipt !== root ||
          record.state === "retired" ||
          record.tree.stopped ||
          seen.has(record)
        )
          continue;
        seen.add(record);
        trees.push(record.tree);
      }
      return renderer.cancelHostInputSession(trees);
    },
    onRootRetiring: (callback: (root: DesktopInputRootReceipt) => void) => {
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      rootRetiringListeners.add(callback);
      return () => rootRetiringListeners.delete(callback);
    },
  });

  const renderer = new (class extends SkiaWidgetRenderer {
    override mount(...args: Parameters<SkiaWidgetRenderer["mount"]>): SkiaTree {
      const tree = super.mount(...args);
      const record: InputRootRecord = {
        tree,
        order: ++nextRoot,
        receipt: null as unknown as DesktopInputRootReceipt,
        state: "live",
      };
      record.receipt = Object.freeze({
        rootId: tree.scene.rootId,
        role: ["surface", "popover"].includes(tree.scene.get(tree.scene.rootId).kind)
          ? "surface"
          : "window",
        current: () => !isDisposed() && record.state === "live" && !tree.stopped,
        measure: () => {
          if (disposed || record.state !== "live" || tree.stopped)
            throw new Error("Skia desktop input root is not live");
          const rect = Object.freeze({ ...renderer.inputRect(tree) });
          // A window held back from its first frame is not on screen yet:
          // input passes to what is.
          const visible = tree.visible && !tree.firstPaintHeld;
          const revision = inputRevision;
          return Object.freeze({
            rect,
            visible,
            hit: (x: number, y: number) => renderer.pointerHit(tree, x, y),
            current: () =>
              !isDisposed() &&
              record.state === "live" &&
              !tree.stopped &&
              inputRevision === revision &&
              (tree.visible && !tree.firstPaintHeld) === visible,
          });
        },
        pointer: (sample: DesktopPointerSample) => {
          if (disposed || record.state !== "live" || tree.stopped) return false;
          return chargeInput(tree, () => renderer.pointer(tree, sample).handled);
        },
        pointerLeave: (pointerId: number) => {
          if (disposed || record.state !== "live" || tree.stopped) return false;
          return chargeInput(tree, () => renderer.pointerLeave(tree, pointerId));
        },
        wheel: (sample: DesktopWheelSample) => {
          if (disposed || record.state !== "live" || tree.stopped) return false;
          return chargeInput(tree, () => renderer.wheel(tree, sample));
        },
      });
      roots.set(tree, record);
      inputRecords.set(record.receipt, record);
      try {
        invalidate("mount");
        return tree;
      } catch (error) {
        roots.delete(tree);
        record.state = "retired";
        try {
          super.unmount(tree);
        } catch (cleanupError) {
          aggregate(error, cleanupError, "Skia desktop root mount failed");
        }
        throw error;
      }
    }

    override apply(...args: Parameters<SkiaWidgetRenderer["apply"]>): boolean {
      // The renderer answers whether the batch changed anything drawn or laid
      // out; a repeated value (a clock re-sending its text) schedules no frame.
      const changed = super.apply(...args);
      // No closure unless the trace is on.
      if (changed)
        invalidate(
          paintTraceEnabled() ? () => tracePatches(args[0].scene.rootId, args[1]) : "apply",
        );
      return changed;
    }

    override command(...args: Parameters<SkiaWidgetRenderer["command"]>) {
      const result = super.command(...args);
      const command = args[1];
      const readOnly =
        command.type === "measure" ||
        command.type === "measure-layout" ||
        (command.type === "window-frame" &&
          (command.command.type === "read-frame" ||
            command.command.type === "read-authored-geometry" ||
            command.command.type === "configure"));
      if (!readOnly)
        invalidate(
          !paintTraceEnabled()
            ? "command"
            : command.type === "window-frame"
              ? `command:window-frame:${command.command.type} root=${String(args[0].scene.rootId)}`
              : `command:${command.type} root=${String(args[0].scene.rootId)}`,
        );
      return result;
    }

    [RENDERER_ROOT_RETIREMENT](tree: SkiaTree): void {
      const record = roots.get(tree);
      if (!record || record.state !== "live") return;
      record.state = "retiring";
      inputRevision++;
      const failures: unknown[] = [];
      for (const listener of Array.from(rootRetiringListeners))
        try {
          listener(record.receipt);
        } catch (error) {
          failures.push(error);
        }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "Skia desktop input root retirement failed");
    }

    override unmount(...args: Parameters<SkiaWidgetRenderer["unmount"]>): void {
      const [tree] = args;
      const record = roots.get(tree);
      const failures: unknown[] = [];
      if (record?.state === "live")
        try {
          this[RENDERER_ROOT_RETIREMENT](tree);
        } catch (error) {
          failures.push(error);
        }
      roots.delete(tree);
      try {
        super.unmount(...args);
      } catch (error) {
        failures.push(error);
      }
      if (record) record.state = "retired";
      try {
        if (record) invalidate("unmount");
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "Skia desktop root teardown failed");
    }
  })("broker", () => currentTrees().reverse(), undefined, options.layout);
  releaseRendererObjects = () => {
    renderer.releaseEngineObjects();
  };

  const target: SkiaTarget = {
    editingHost: options.editingHost,
    printDocument: options.printDocument,
    workerSurfaces: options.workerSurfaces,
    pointerLockHost: options.pointerLockHost,
    audioMedia: options.audioMedia,
    videoMedia: options.videoMedia,
    kit: options.kit,
    pictureContext: options.pictureContext,
    get surface() {
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      const surface = acquiredFrame?.surface ?? activeFrame?.snapshot.surface;
      if (!surface) throw new Error("Skia desktop surface is only available during painting");
      return surface;
    },
    text: options.text.value,
    retire: (retirement) => {
      environment.retirement.own(retirement);
    },
    palette,
    get colorScheme() {
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      const colorScheme = services.preferences.read().colorScheme;
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      return colorScheme;
    },
    clock: services.scheduler,
    get textCaretStyle() {
      return services.preferences.read().textCaretStyle ?? "block";
    },
    get reducedMotion() {
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      const reducedMotion = services.preferences.read().reducedMotion;
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      return reducedMotion;
    },
    get scale() {
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      return (presentationGeometry ?? requireFrame(activeFrame).snapshot).geometry.scale;
    },
    get environment() {
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      const geometry = (presentationGeometry ?? requireFrame(activeFrame).snapshot).geometry;
      return {
        typography: options.typography ?? WINDOW_TYPOGRAPHY,
        metrics: {
          viewportWidth: geometry.width,
          viewportHeight: geometry.height,
          containingWidth: geometry.width,
          containingHeight: geometry.height,
          fontSize: 14,
          characterWidth: 7,
          safeArea: normalizeSafeArea(geometry.safeArea),
        },
      };
    },
    assets: services.assets,
    invalidate: () => {
      invalidate("target.invalidate");
    },
  };

  if (options.effects) {
    effects = new SkiaWindowEffects(
      options.kit,
      options.effects,
      currentTrees,
      () => {
        invalidate("windowEffects.invalidate");
      },
      () => services.scheduler.now(),
      () => services.preferences.read().reducedMotion,
    );
    stopEffects = registerWindowEffects(effects);
    desktopEffects = new SkiaDesktopEffects(
      options.kit,
      options.effects,
      () => {
        invalidate("desktopEffects.invalidate");
      },
      () => services.scheduler.now(),
      () => services.preferences.read().reducedMotion,
    );
    stopDesktopEffects = registerDesktopEffects(desktopEffects);
  }

  const release = () => {
    if (isDisposed()) return;
    disposed = true;
    invalidated = false;
    const errors: unknown[] = [];
    try {
      cancelFrame?.();
    } catch (error) {
      errors.push(error);
    }
    cancelFrame = null;
    roots.clear();
    if (busy()) {
      releasePending = true;
      if (errors.length) throw new AggregateError(errors, "Skia desktop host teardown failed");
      return;
    }
    try {
      releaseResources();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) throw new AggregateError(errors, "Skia desktop host teardown failed");
  };

  /** One frame. `presentAll` (drawNow) presents `FULL_DAMAGE` even when
   *  nothing changed, so a host that reads pixels in `present` (a native
   *  screenshot or capture) always gets the frame. `displayPeriodMs` is the
   *  scheduler's measured interval, the renderer's drain budget. */
  const performFrame = (presentAll: boolean, displayPeriodMs: number | undefined) => {
    if (drawing) throw new Error("Skia desktop drawing is already in progress");
    if (isDisposed()) throw new Error("Skia desktop environment is disposed");
    const trees = currentTrees();
    const frame = activeFrame;
    const geometry = presentationGeometry;
    invalidated = false;
    drawing = true;
    // Acquiring, composing and presenting the frame is the desktop's shared
    // work; each root's own observation and painting nest inside it.
    const budget = windowBudget();
    const shared = budget.begin(null, "paint");
    let animate = false;
    let failure: unknown;
    let presentationFailure: unknown;
    let acquired: SkiaDesktopAcquiredFrame | null = null;
    let unavailable = false;
    let presented = false;
    // Whether this frame touched the surface without completing: the next
    // frame must then be full. A frame that drew nothing leaves it alone.
    let touched = false;
    let complete = false;
    const generation = fullGeneration;
    const fontRevision = options.text.value.fontRevision;
    try {
      if (options.presentation) {
        acquired = profileSkiaPhase("acquire", () =>
          options.presentation.acquireFrame(requireGeometry(geometry)),
        );
        unavailable = acquired === null;
        if (acquired) {
          acquiredFrame = acquired;
          // Acquisition may synchronously dispose the environment. Its exact
          // receipt is still released below, before deferred host teardown.
          if (isDisposed())
            throw new Error("Skia desktop environment was disposed during acquisition");
          validateFrameTarget({
            ...requireGeometry(geometry),
            surface: { ownership: "supplied", value: acquired.surface },
          });
        }
      }
      // The surface holds the last presented frame only when the host
      // says so (an acquired frame's `bufferAge`; a static target once it
      // completed a frame), no trigger asked for a full frame since, and the
      // desktop cube is not running or just ended (it drew over the roots).
      const hostAge = acquired ? (acquired.bufferAge ?? 0) : frame?.complete ? 1 : 0;
      const bufferAge: 0 | 1 =
        hostAge === 1 &&
        completedGeneration === generation &&
        completedFontRevision === fontRevision &&
        !(desktopEffects && desktopEffects.outputDamage().kind === "full") &&
        !outputDamageDisabled()
          ? 1
          : 0;
      // drawSurface is false when observing a root ran a callback that
      // retired or replaced one. Before compose nothing was drawn (no
      // damage): keep the last presented frame and draw again with the roots
      // as they are now. After compose the damage is full, so the next frame
      // must be too.
      const result = unavailable
        ? null
        : renderer.drawSurface(target, trees, effects, {
            bufferAge,
            ...(displayPeriodMs !== undefined ? { displayPeriodMs } : {}),
          });
      if (result) touched = !result.drawn ? !isEmpty(result.damage) : true;
      if (result && !result.drawn) {
        invalidated = true;
        noteFrameCause("frame skipped: composition changed");
      } else if (result) {
        const surface = acquired ? acquired.surface : requireFrame(frame).snapshot.surface;
        // The cube draws over the whole desktop after the roots. Read what it
        // changes now: a callback in drawSurface may have queued it. While
        // it runs and on the frame after it ends this is full, which also
        // makes those next frames draw at age 0 (above): the surface holds
        // cube pixels, not the roots.
        const cubeDamage = desktopEffects?.outputDamage() ?? NO_DAMAGE;
        profileSkiaPhase("effects", () => {
          desktopEffects?.paint(
            target.surface.getCanvas(),
            () => target.surface.makeImageSnapshot(),
            (geometry ?? requireFrame(frame).snapshot).geometry.width,
            (geometry ?? requireFrame(frame).snapshot).geometry.height,
            target.scale,
          );
          // The renderer flushed only its own damage; the cube painted over
          // the whole surface after it, so flush that too.
          if (!isEmpty(cubeDamage)) target.surface.flush();
        });
        const changed = unionDamage(result.damage, cubeDamage, {
          width: surface.width(),
          height: surface.height(),
        });
        const damage = presentAll ? FULL_DAMAGE : changed;
        noteDamage(damage, surface, bufferAge);
        if (frame && !acquired) {
          frame.damage = damage;
          frame.changed = changed;
        }
        const receipt: SkiaDesktopFrameReceipt = acquired
          ? Object.freeze({
              frame: Object.freeze({ ...requireGeometry(geometry), surface: acquired.surface }),
              damage,
              changed,
              current: () =>
                !isDisposed() && acquiredFrame === acquired && presentationGeometry === geometry,
            })
          : requireFrame(frame).receipt;
        animate =
          renderer.mirrorsAnimating ||
          !!desktopEffects?.animating ||
          !!effects?.animating ||
          trees.some(
            (tree) =>
              !tree.stopped && tree.visible && (tree.painter.animating || tree.motionActive),
          );
        if (receipt.current()) {
          presenting = true;
          try {
            profileSkiaPhase("post", () => options.postDraw?.(receipt));
            if (receipt.current()) {
              // Nothing changed: the host already shows this frame.
              if (!isEmpty(damage)) profileSkiaPhase("present", () => acquired?.present(damage));
              presented = true;
              complete = true;
            }
          } catch (error) {
            presentationFailure = error;
          } finally {
            presenting = false;
          }
        }
      }
    } catch (error) {
      failure = error;
      touched = true;
    } finally {
      // Clear access before releasing. A release callback cannot reuse this
      // frame, recursively draw, or replace geometry while drawing is guarded.
      acquiredFrame = null;
      if (acquired) {
        try {
          acquired.release();
        } catch (error) {
          const primary = presentationFailure ?? failure;
          presentationFailure =
            primary === undefined
              ? error
              : new AggregateError([primary, error], "Skia desktop frame and release failed");
          failure = undefined;
        }
      }
    }
    drawing = false;
    if (complete && presentationFailure === undefined) {
      completedGeneration = generation;
      completedFontRevision = fontRevision;
      if (frame && !acquired) frame.complete = true;
    } else if (touched) {
      // Drawn but not shown (a stale receipt, a failure): the surface no
      // longer holds the presented frame.
      requestFullFrame();
    }
    budget.end(shared);
    // A drawn frame closes each window's budget frame: what it cost since the
    // last one, dispatch between draws included.
    budget.endFrame();
    if (presentationFailure !== undefined && !isDisposed()) {
      try {
        environment.dispose();
      } catch (error) {
        presentationFailure = new AggregateError(
          [presentationFailure, error],
          "Skia desktop presentation and teardown failed",
        );
      }
    }
    try {
      drainRelease();
    } catch (error) {
      const primary = presentationFailure ?? failure;
      if (primary !== undefined)
        failure = new AggregateError([primary, error], "Skia desktop draw and teardown failed");
      else failure = error;
    }
    if (presentationFailure !== undefined && failure === undefined) failure = presentationFailure;
    if (!isDisposed() && !unavailable && (invalidated || animate)) {
      if (animate && paintTraceEnabled())
        noteFrameCause(() => animateCause(trees, renderer, desktopEffects, effects));
      schedule();
    }
    if (failure !== undefined) {
      // A renderer/host callback may throw any value; retain its exact identity.
      // oxlint-disable-next-line typescript/only-throw-error
      throw failure;
    }
    return presented;
  };

  // Scheduler timestamp of the previous callback, for the sample's interval.
  let lastCallbackTimestamp: number | undefined;
  drawFrame = (timestamp, presentAll = false) => {
    installSkiaPerformance();
    const interval =
      timestamp !== undefined && lastCallbackTimestamp !== undefined
        ? timestamp - lastCallbackTimestamp
        : undefined;
    if (timestamp !== undefined) lastCallbackTimestamp = timestamp;
    if (!skiaFrameProfiler.enabled) {
      performFrame(presentAll, interval);
      return;
    }
    const delay =
      timestamp === undefined ? undefined : Math.max(0, services.scheduler.now() - timestamp);
    profileSkiaFrame(
      roots.size,
      () => performFrame(presentAll, interval),
      "desktop",
      delay,
      interval,
    );
  };

  environment = new UiEnvironment(
    services,
    (root, owner, mountOptions) => root._mountAsRoot(renderer, target, owner, mountOptions),
    release,
  );
  try {
    environment.own(registerWindowPreviews(() => !isDisposed()));
    environment.own(
      services.preferences.subscribe(() => {
        const preferences = services.preferences.read();
        Object.assign(palette, preferences.palette);
        // A palette, colour scheme, motion or accent change repaints
        // everything: the next frame is full.
        requestFullFrame();
        for (const tree of currentTrees()) {
          if (tree.stopped) continue;
          renderer.observeProgressMotion(tree, preferences.reducedMotion);
        }
        invalidate("preferences");
      }),
    );
  } catch (error) {
    try {
      environment.dispose();
    } catch (cleanupError) {
      aggregate(error, cleanupError, "Skia desktop setup failed");
    }
    throw error;
  }

  return {
    environment,
    renderer,
    inputRoots,
    get rootCount() {
      return roots.size;
    },
    replaceFrameTarget(candidate) {
      if (options.presentation)
        return {
          status: "rejected",
          error: new Error("Acquired-frame hosts update geometry separately"),
        };
      if (isDisposed())
        return { status: "rejected", error: new Error("Skia desktop environment is disposed") };
      if (busy())
        return {
          status: "rejected",
          error: new Error("Skia desktop frame replacement is not allowed during host callbacks"),
        };
      let next: FrameRecord;
      try {
        next = makeRecord(candidate);
        if (isDisposed()) throw new Error("Skia desktop environment was disposed during admission");
        if ([...frames].some((record) => record.snapshot.surface === next.snapshot.surface))
          throw new Error("Skia desktop frame replacement requires a distinct surface");
      } catch (error) {
        return { status: "rejected", error };
      }

      const previous = requireFrame(activeFrame);
      // Ownership transfers at this assignment, before subscribers can run.
      frames.add(next);
      activeFrame = next;
      // A new surface holds nothing: its first frame is full.
      requestFullFrame();
      const errors: unknown[] = [];
      publishingGeometry = true;
      try {
        for (const listener of Array.from(geometryListeners)) {
          if (isDisposed()) break;
          if (!geometryListeners.has(listener)) continue;
          try {
            listener();
          } catch (error) {
            errors.push(error);
          }
        }
      } finally {
        publishingGeometry = false;
      }
      if (!isDisposed() && errors.length === 0) {
        try {
          invalidate("geometry");
        } catch (error) {
          errors.push(error);
        }
      }
      if (!isDisposed() && errors.length === 0) {
        try {
          releaseFrame(previous);
        } catch (error) {
          errors.push(error);
        }
      }

      if (errors.length) {
        try {
          environment.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      try {
        drainRelease();
      } catch (error) {
        errors.push(error);
      }
      return {
        status: "installed",
        receipt: next.receipt,
        ...(errors.length
          ? {
              terminalError:
                errors.length === 1
                  ? errors[0]
                  : new AggregateError(errors, "Skia desktop frame installation failed"),
            }
          : {}),
      };
    },
    updateGeometry(candidate) {
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      if (!options.presentation) throw new Error("Static-frame hosts replace the frame target");
      if (busy())
        throw new Error("Skia desktop geometry update is not allowed during host callbacks");
      const next = validateGeometry(candidate);
      if (isDisposed()) throw new Error("Skia desktop environment was disposed during admission");
      const previous = requireGeometry(presentationGeometry);
      if (
        next.geometry.width === previous.geometry.width &&
        next.geometry.height === previous.geometry.height &&
        next.geometry.scale === previous.geometry.scale &&
        sameSafeArea(next.geometry.safeArea, previous.geometry.safeArea) &&
        next.surfacePixels.width === previous.surfacePixels.width &&
        next.surfacePixels.height === previous.surfacePixels.height
      )
        return;
      presentationGeometry = next;
      // The drawable's size, scale or safe area changed (a rotation can move
      // the safe area alone): the next frame is full, and the listeners hear
      // it, so the desktop's working area and its chrome follow.
      requestFullFrame();
      const errors: unknown[] = [];
      publishingGeometry = true;
      try {
        for (const listener of Array.from(geometryListeners)) {
          if (isDisposed()) break;
          if (!geometryListeners.has(listener)) continue;
          try {
            listener();
          } catch (error) {
            errors.push(error);
          }
        }
      } finally {
        publishingGeometry = false;
      }
      if (!isDisposed() && errors.length === 0) {
        try {
          invalidate("geometry");
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) {
        try {
          environment.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      try {
        drainRelease();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "Skia desktop geometry update failed");
    },
    drawNow() {
      if (drawing) throw new Error("Skia desktop drawing is already in progress");
      if (presenting || publishingGeometry)
        throw new Error("Skia desktop drawing is not allowed during host callbacks");
      if (isDisposed()) throw new Error("Skia desktop environment is disposed");
      cancelFrame?.();
      cancelFrame = null;
      drawFrame(undefined, true);
    },
    dispose() {
      environment.dispose();
    },
  };
}
