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
import { SkiaWidgetRenderer, type SkiaTarget, type SkiaTree } from "./skia-renderer.ts";
import { windowBudget } from "../window-budget.ts";
import { storageHost } from "../storage-host.ts";
import { noteFrameCause, paintTraceEnabled } from "./skia-paint-trace.ts";
import type { RenderPatch } from "./types.ts";
import {
  installSkiaPerformance,
  skiaFrameProfiler,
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

export interface SkiaDesktopGeometry {
  readonly surfacePixels: { readonly width: number; readonly height: number };
  readonly geometry: { readonly width: number; readonly height: number; readonly scale: number };
}

export interface SkiaDesktopFrameTarget extends SkiaDesktopGeometry {
  readonly surface: SkiaDesktopResource<Surface>;
}

export interface SkiaDesktopAcquiredFrame {
  readonly surface: Surface;
  present(): void;
  release(): void;
}

export interface SkiaDesktopFrameSnapshot {
  readonly surface: Surface;
  readonly surfacePixels: { readonly width: number; readonly height: number };
  readonly geometry: { readonly width: number; readonly height: number; readonly scale: number };
}

export interface SkiaDesktopFrameReceipt {
  readonly frame: SkiaDesktopFrameSnapshot;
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
  readonly text: SkiaDesktopResource<SkiaText>;
  readonly services: SkiaDesktopResource<Omit<UiEnvironmentServices, "geometry">>;
  readonly typography?: TypographyState;
  /** Runs synchronously after one complete draw while the receipt's target is
   * retained. The callback owns any immutable pixel snapshot it makes. */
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
        ? `${patch.children.length} children`
        : "changes" in patch
          ? Object.keys(patch.changes).join(",")
          : "";
    return `${patch.type}#${patch.id}{${keys}}`;
  });
  const more = patches.length > 4 ? ` +${patches.length - 4}` : "";
  return `apply root=${root} ${shown.join(" ")}${more}`;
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
    if (tree.painter.animating) which.push(`tree#${tree.scene.rootId}:painter`);
    if (tree.motionActive) which.push(`tree#${tree.scene.rootId}:motion`);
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
}

interface InputRootRecord {
  readonly tree: SkiaTree;
  readonly order: number;
  receipt: DesktopInputRootReceipt;
  state: "live" | "retiring" | "retired";
}

function validateGeometry(candidate: SkiaDesktopGeometry): SkiaDesktopGeometry {
  const surfacePixels = Object.freeze({ ...candidate.surfacePixels });
  const geometry = Object.freeze({ ...candidate.geometry });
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
  const requiredWidth = Math.ceil(geometry.width * geometry.scale);
  const requiredHeight = Math.ceil(geometry.height * geometry.scale);
  if (requiredWidth > surfacePixels.width || requiredHeight > surfacePixels.height)
    throw new Error(
      `Skia desktop geometry requires ${requiredWidth}x${requiredHeight} pixels; surface capacity is ${surfacePixels.width}x${surfacePixels.height}`,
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
      `Skia desktop declared surface capacity ${surfacePixels.width}x${surfacePixels.height} does not match actual surface ${actualWidth}x${actualHeight}`,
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
  let drawing = false;
  let presenting = false;
  let publishingGeometry = false;
  let releasePending = false;
  let cancelFrame: Dispose | null = null;
  let environment: UiEnvironment;

  const makeRecord = (candidate: SkiaDesktopFrameTarget): FrameRecord => {
    const snapshot = validateFrameTarget(candidate);
    const record = {
      snapshot,
      resource: candidate.surface,
      receipt: null as unknown as SkiaDesktopFrameReceipt,
      released: false,
    };
    record.receipt = Object.freeze({
      frame: snapshot,
      current: () => !disposed && !record.released && activeFrame === record,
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
        releaseSurface(options.frame!.surface);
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
        if (disposed) throw new Error("Skia desktop environment is disposed");
        return (presentationGeometry ?? activeFrame!.snapshot).geometry;
      },
      subscribe: (listener: () => void) => {
        if (disposed) throw new Error("Skia desktop environment is disposed");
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

  let drawFrame: (timestamp?: number) => void;
  const schedule = () => {
    if (disposed || cancelFrame !== null || drawing) return;
    cancelFrame = services.scheduler.frame((timestamp) => {
      cancelFrame = null;
      if (!disposed) drawFrame(timestamp);
    });
  };
  const invalidate = (cause: string | (() => string) = "target.invalidate") => {
    if (disposed) return;
    noteFrameCause(cause);
    inputRevision++;
    invalidated = true;
    schedule();
  };
  // Either font choice changes live: update both native roles and remeasure.
  const updateMonoFonts = () => {
    const ids = (role: "mono" | "code") => CORE_FONT_ASSETS[role].map((face) => face.id);
    void options.text.value.replaceFontStacks({ mono: ids("mono"), code: ids("code") }).then(
      () => invalidate("fonts"),
      (error: unknown) => {
        if (!disposed) console.error("[skia-font] monospace change failed", error);
      },
    );
  };
  stopMonoFont = onCoreMonoFontChange(updateMonoFonts);
  stopCodeFont = onCoreCodeFontChange(updateMonoFonts);

  const inputRoots: DesktopInputRoots = Object.freeze({
    snapshot: () => {
      if (disposed) throw new Error("Skia desktop environment is disposed");
      const revision = inputRevision;
      const ordered = currentTrees()
        .reverse()
        .map((tree) => roots.get(tree)!.receipt);
      return Object.freeze({
        roots: Object.freeze(ordered),
        current: () => !disposed && inputRevision === revision,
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
      renderer.cancelHostInputSession(trees);
    },
    onRootRetiring: (callback: (root: DesktopInputRootReceipt) => void) => {
      if (disposed) throw new Error("Skia desktop environment is disposed");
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
        current: () => !disposed && record.state === "live" && !tree.stopped,
        measure: () => {
          if (disposed || record.state !== "live" || tree.stopped)
            throw new Error("Skia desktop input root is not live");
          const rect = Object.freeze({ ...tree.rect(tree.scene.rootId) });
          const visible = tree.visible;
          const revision = inputRevision;
          return Object.freeze({
            rect,
            visible,
            hit: (x: number, y: number) => renderer.pointerHit(tree, x, y),
            current: () =>
              !disposed &&
              record.state === "live" &&
              !tree.stopped &&
              inputRevision === revision &&
              tree.visible === visible,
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
              ? `command:window-frame:${command.command.type} root=${args[0].scene.rootId}`
              : `command:${command.type} root=${args[0].scene.rootId}`,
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
  })("broker", () => currentTrees().reverse());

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
      if (disposed) throw new Error("Skia desktop environment is disposed");
      const surface = acquiredFrame?.surface ?? activeFrame?.snapshot.surface;
      if (!surface) throw new Error("Skia desktop surface is only available during painting");
      return surface;
    },
    text: options.text.value,
    retire: (retirement) => environment.retirement.own(retirement),
    palette,
    get colorScheme() {
      if (disposed) throw new Error("Skia desktop environment is disposed");
      const colorScheme = services.preferences.read().colorScheme;
      if (disposed) throw new Error("Skia desktop environment is disposed");
      return colorScheme;
    },
    clock: services.scheduler,
    get reducedMotion() {
      if (disposed) throw new Error("Skia desktop environment is disposed");
      const reducedMotion = services.preferences.read().reducedMotion;
      if (disposed) throw new Error("Skia desktop environment is disposed");
      return reducedMotion;
    },
    get scale() {
      if (disposed) throw new Error("Skia desktop environment is disposed");
      return (presentationGeometry ?? activeFrame!.snapshot).geometry.scale;
    },
    get environment() {
      if (disposed) throw new Error("Skia desktop environment is disposed");
      const geometry = (presentationGeometry ?? activeFrame!.snapshot).geometry;
      return {
        typography: options.typography ?? WINDOW_TYPOGRAPHY,
        metrics: {
          viewportWidth: geometry.width,
          viewportHeight: geometry.height,
          containingWidth: geometry.width,
          containingHeight: geometry.height,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      };
    },
    assets: services.assets,
    invalidate: () => invalidate("target.invalidate"),
  };

  if (options.effects) {
    effects = new SkiaWindowEffects(
      options.kit,
      options.effects,
      currentTrees,
      () => invalidate("windowEffects.invalidate"),
      () => services.scheduler.now(),
      () => services.preferences.read().reducedMotion,
    );
    stopEffects = registerWindowEffects(effects);
    desktopEffects = new SkiaDesktopEffects(
      options.kit,
      options.effects,
      () => invalidate("desktopEffects.invalidate"),
      () => services.scheduler.now(),
      () => services.preferences.read().reducedMotion,
    );
    stopDesktopEffects = registerDesktopEffects(desktopEffects);
  }

  const release = () => {
    if (disposed) return;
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

  const performFrame = () => {
    if (drawing) throw new Error("Skia desktop drawing is already in progress");
    if (disposed) throw new Error("Skia desktop environment is disposed");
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
    try {
      if (options.presentation) {
        acquired = profileSkiaPhase("acquire", () => options.presentation!.acquireFrame(geometry!));
        unavailable = acquired === null;
        if (acquired) {
          acquiredFrame = acquired;
          // Acquisition may synchronously dispose the environment. Its exact
          // receipt is still released below, before deferred host teardown.
          if (disposed) throw new Error("Skia desktop environment was disposed during acquisition");
          validateFrameTarget({
            ...geometry!,
            surface: { ownership: "supplied", value: acquired.surface },
          });
        }
      }
      // drawSurface is false when observing a root ran a callback that
      // retired or replaced one: nothing was drawn. Keep the last presented
      // frame and draw again with the roots as they are now.
      if (!unavailable && !renderer.drawSurface(target, trees, effects).drawn) {
        invalidated = true;
        noteFrameCause("frame skipped: composition changed");
      } else if (!unavailable) {
        const receipt: SkiaDesktopFrameReceipt = acquired
          ? Object.freeze({
              frame: Object.freeze({ ...geometry!, surface: acquired.surface }),
              current: () =>
                !disposed && acquiredFrame === acquired && presentationGeometry === geometry,
            })
          : frame!.receipt;
        profileSkiaPhase("effects", () =>
          desktopEffects?.paint(
            target.surface.getCanvas(),
            () => target.surface.makeImageSnapshot(),
            receipt.frame.geometry.width,
            receipt.frame.geometry.height,
            target.scale,
          ),
        );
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
              profileSkiaPhase("present", () => acquired?.present());
              presented = true;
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
    budget.end(shared);
    // A drawn frame closes each window's budget frame: what it cost since the
    // last one, dispatch between draws included.
    budget.endFrame();
    if (presentationFailure !== undefined && !disposed) {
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
    if (!disposed && !unavailable && (invalidated || animate)) {
      if (animate && paintTraceEnabled())
        noteFrameCause(() => animateCause(trees, renderer, desktopEffects, effects));
      schedule();
    }
    if (failure !== undefined) throw failure;
    return presented;
  };

  // Scheduler timestamp of the previous callback, for the sample's interval.
  let lastCallbackTimestamp: number | undefined;
  drawFrame = (timestamp) => {
    installSkiaPerformance();
    const interval =
      timestamp !== undefined && lastCallbackTimestamp !== undefined
        ? timestamp - lastCallbackTimestamp
        : undefined;
    if (timestamp !== undefined) lastCallbackTimestamp = timestamp;
    if (!skiaFrameProfiler.enabled) {
      performFrame();
      return;
    }
    const delay =
      timestamp === undefined ? undefined : Math.max(0, services.scheduler.now() - timestamp);
    profileSkiaFrame(roots.size, performFrame, "desktop", delay, interval);
  };

  environment = new UiEnvironment(
    services,
    (root, owner, mountOptions) => root._mountAsRoot(renderer, target, owner, mountOptions),
    release,
  );
  try {
    environment.own(registerWindowPreviews(() => !disposed));
    environment.own(
      services.preferences.subscribe(() => {
        const preferences = services.preferences.read();
        Object.assign(palette, preferences.palette);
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
      if (disposed)
        return { status: "rejected", error: new Error("Skia desktop environment is disposed") };
      if (busy())
        return {
          status: "rejected",
          error: new Error("Skia desktop frame replacement is not allowed during host callbacks"),
        };
      let next: FrameRecord;
      try {
        next = makeRecord(candidate);
        if (disposed) throw new Error("Skia desktop environment was disposed during admission");
        if ([...frames].some((record) => record.snapshot.surface === next.snapshot.surface))
          throw new Error("Skia desktop frame replacement requires a distinct surface");
      } catch (error) {
        return { status: "rejected", error };
      }

      const previous = activeFrame!;
      // Ownership transfers at this assignment, before subscribers can run.
      frames.add(next);
      activeFrame = next;
      const errors: unknown[] = [];
      publishingGeometry = true;
      try {
        for (const listener of Array.from(geometryListeners)) {
          if (disposed) break;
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
      if (!disposed && errors.length === 0) {
        try {
          invalidate("geometry");
        } catch (error) {
          errors.push(error);
        }
      }
      if (!disposed && errors.length === 0) {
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
      if (disposed) throw new Error("Skia desktop environment is disposed");
      if (!options.presentation) throw new Error("Static-frame hosts replace the frame target");
      if (busy())
        throw new Error("Skia desktop geometry update is not allowed during host callbacks");
      const next = validateGeometry(candidate);
      if (disposed) throw new Error("Skia desktop environment was disposed during admission");
      const previous = presentationGeometry!;
      if (
        next.geometry.width === previous.geometry.width &&
        next.geometry.height === previous.geometry.height &&
        next.geometry.scale === previous.geometry.scale &&
        next.surfacePixels.width === previous.surfacePixels.width &&
        next.surfacePixels.height === previous.surfacePixels.height
      )
        return;
      presentationGeometry = next;
      const errors: unknown[] = [];
      publishingGeometry = true;
      try {
        for (const listener of Array.from(geometryListeners)) {
          if (disposed) break;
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
      if (!disposed && errors.length === 0) {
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
      if (disposed) throw new Error("Skia desktop environment is disposed");
      cancelFrame?.();
      cancelFrame = null;
      drawFrame();
    },
    dispose() {
      environment.dispose();
    },
  };
}
