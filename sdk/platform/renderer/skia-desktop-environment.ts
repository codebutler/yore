import type { CanvasKit, Surface } from "../../../vendor/canvaskit/canvaskit.cjs";
import type { Dispose } from "../../gui/widget-kernel.ts";
import { WINDOW_TYPOGRAPHY } from "../font-assets.ts";
import { UiEnvironment, type UiEnvironmentServices } from "../ui-environment.ts";
import type { TypographyState } from "./types.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTarget, type SkiaTree } from "./skia-renderer.ts";

export type SkiaDesktopResource<T> =
  | { readonly ownership: "supplied"; readonly value: T }
  | {
      readonly ownership: "owned";
      readonly value: T;
      readonly dispose: Dispose;
    };

export interface SkiaDesktopFrameTarget {
  readonly surface: SkiaDesktopResource<Surface>;
  readonly surfacePixels: { readonly width: number; readonly height: number };
  readonly geometry: { readonly width: number; readonly height: number; readonly scale: number };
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

export interface SkiaDesktopEnvironmentOptions {
  readonly kit: CanvasKit;
  /** The host immediately acquires owned initial resources. Supplied resources
   * are never disposed by the host. */
  readonly frame: SkiaDesktopFrameTarget;
  readonly text: SkiaDesktopResource<SkiaText>;
  readonly services: SkiaDesktopResource<Omit<UiEnvironmentServices, "geometry">>;
  readonly typography?: TypographyState;
  /** Runs synchronously after one complete draw while the receipt's target is
   * retained. The callback owns any immutable pixel snapshot it makes. */
  readonly postDraw?: (receipt: SkiaDesktopFrameReceipt) => void;
}

export interface SkiaDesktopEnvironment {
  readonly environment: UiEnvironment;
  readonly renderer: SkiaWidgetRenderer;
  readonly rootCount: number;
  /** Replacement never throws. `rejected` leaves candidate ownership with the
   * caller. `installed` transfers it to the host, including terminal failure. */
  replaceFrameTarget(candidate: SkiaDesktopFrameTarget): SkiaDesktopFrameInstallation;
  /** Paint immediately for deterministic CPU capture. Scheduled frames remain
   * the ordinary presentation path. */
  drawNow(): void;
  dispose(): void;
}

const REQUIRED_FONT_ROLES = ["ui", "mono", "display"] as const;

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

function validateFrameTarget(candidate: SkiaDesktopFrameTarget): SkiaDesktopFrameSnapshot {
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
  let initialSurfaceAcquired = true;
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
  const releaseResources = () => {
    const errors: unknown[] = [];
    for (const record of Array.from(frames)) {
      try {
        releaseFrame(record);
      } catch (error) {
        errors.push(error);
      }
    }
    geometryListeners.clear();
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
    const initial = makeRecord(options.frame);
    frames.add(initial);
    activeFrame = initial;
    initialSurfaceAcquired = false;
    await baseServices.fonts.ready(REQUIRED_FONT_ROLES);
    initialPreferences = baseServices.preferences.read();
  } catch (error) {
    const cleanupErrors: unknown[] = [];
    if (initialSurfaceAcquired) {
      initialSurfaceAcquired = false;
      try {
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
        if (disposed || !activeFrame) throw new Error("Skia desktop environment is disposed");
        return activeFrame.snapshot.geometry;
      },
      subscribe: (listener: () => void) => {
        if (disposed) throw new Error("Skia desktop environment is disposed");
        geometryListeners.add(listener);
        return () => geometryListeners.delete(listener);
      },
    }),
  });

  const palette = { ...initialPreferences.palette };
  const roots = new Map<SkiaTree, number>();
  let nextRoot = 0;
  let invalidated = false;

  const currentTrees = () =>
    [...roots]
      .filter(([tree]) => !tree.stopped)
      .sort(
        ([left, leftOrder], [right, rightOrder]) =>
          (left.authoredZIndex ?? 0) - (right.authoredZIndex ?? 0) || leftOrder - rightOrder,
      )
      .map(([tree]) => tree);

  let drawFrame: () => void;
  const schedule = () => {
    if (disposed || cancelFrame !== null || drawing) return;
    cancelFrame = services.scheduler.frame(() => {
      cancelFrame = null;
      if (!disposed) drawFrame();
    });
  };
  const invalidate = () => {
    if (disposed) return;
    invalidated = true;
    schedule();
  };

  const renderer = new (class extends SkiaWidgetRenderer {
    override mount(...args: Parameters<SkiaWidgetRenderer["mount"]>): SkiaTree {
      const tree = super.mount(...args);
      roots.set(tree, ++nextRoot);
      try {
        invalidate();
        return tree;
      } catch (error) {
        roots.delete(tree);
        try {
          super.unmount(tree);
        } catch (cleanupError) {
          aggregate(error, cleanupError, "Skia desktop root mount failed");
        }
        throw error;
      }
    }

    override apply(...args: Parameters<SkiaWidgetRenderer["apply"]>): void {
      super.apply(...args);
      invalidate();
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
      if (!readOnly) invalidate();
      return result;
    }

    override unmount(...args: Parameters<SkiaWidgetRenderer["unmount"]>): void {
      const [tree] = args;
      const tracked = roots.delete(tree);
      let failure: unknown;
      try {
        super.unmount(...args);
      } catch (error) {
        failure = error;
      }
      try {
        if (tracked) invalidate();
      } catch (error) {
        if (failure !== undefined)
          throw new AggregateError([failure, error], "Skia desktop root teardown failed");
        throw error;
      }
      if (failure !== undefined) throw failure;
    }
  })();

  const target: SkiaTarget = {
    kit: options.kit,
    get surface() {
      if (disposed || !activeFrame) throw new Error("Skia desktop environment is disposed");
      return activeFrame.snapshot.surface;
    },
    text: options.text.value,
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
      if (disposed || !activeFrame) throw new Error("Skia desktop environment is disposed");
      return activeFrame.snapshot.geometry.scale;
    },
    get environment() {
      if (disposed || !activeFrame) throw new Error("Skia desktop environment is disposed");
      const geometry = activeFrame.snapshot.geometry;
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
    invalidate,
  };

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

  drawFrame = () => {
    if (drawing) throw new Error("Skia desktop drawing is already in progress");
    if (disposed) throw new Error("Skia desktop environment is disposed");
    const trees = currentTrees();
    const frame = activeFrame;
    if (!frame) throw new Error("Skia desktop environment is disposed");
    invalidated = false;
    drawing = true;
    let animate = false;
    let failure: unknown;
    let presentationFailure: unknown;
    try {
      renderer.drawSurface(target, trees);
      animate = trees.some((tree) => !tree.stopped && tree.visible && tree.painter.animating);
      if (!disposed && options.postDraw) {
        presenting = true;
        try {
          options.postDraw(frame.receipt);
        } catch (error) {
          presentationFailure = error;
        } finally {
          presenting = false;
        }
      }
    } catch (error) {
      failure = error;
    }
    drawing = false;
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
    if (!disposed && (invalidated || animate)) schedule();
    if (failure !== undefined) throw failure;
  };

  environment = new UiEnvironment(
    services,
    (root, owner, mountOptions) => root.mount(renderer, target, owner, mountOptions),
    release,
  );
  try {
    environment.own(
      services.preferences.subscribe(() => {
        const preferences = services.preferences.read();
        Object.assign(palette, preferences.palette);
        for (const tree of currentTrees()) {
          if (tree.stopped) continue;
          renderer.observeProgressMotion(tree, preferences.reducedMotion);
        }
        invalidate();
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
    get rootCount() {
      return roots.size;
    },
    replaceFrameTarget(candidate) {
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
          invalidate();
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
