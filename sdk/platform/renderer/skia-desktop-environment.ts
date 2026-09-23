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

export interface SkiaDesktopEnvironmentOptions {
  readonly kit: CanvasKit;
  readonly surface: SkiaDesktopResource<Surface>;
  /** Fixed physical capacity of `surface`. Geometry changes may use less of
   * this allocation, but this host never resizes or replaces the surface. */
  readonly surfacePixels: { readonly width: number; readonly height: number };
  readonly text: SkiaDesktopResource<SkiaText>;
  readonly services: SkiaDesktopResource<UiEnvironmentServices>;
  readonly typography?: TypographyState;
}

export interface SkiaDesktopEnvironment {
  readonly environment: UiEnvironment;
  readonly renderer: SkiaWidgetRenderer;
  readonly rootCount: number;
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

/** Multi-root CPU/Skia realization. Window lifetime and stacking decisions
 * remain in DesktopWindowSystem; this host only realizes the resulting roots. */
export async function createSkiaDesktopEnvironment(
  options: SkiaDesktopEnvironmentOptions,
): Promise<SkiaDesktopEnvironment> {
  const services = options.services.value;
  let resourcesReleased = false;
  const releaseResources = () => {
    if (resourcesReleased) return;
    resourcesReleased = true;
    const errors: unknown[] = [];
    for (const resource of [options.surface, options.text, options.services]) {
      if (resource.ownership !== "owned") continue;
      try {
        resource.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Skia desktop resource teardown failed");
  };

  let initialPreferences: ReturnType<UiEnvironmentServices["preferences"]["read"]>;
  let geometry: ReturnType<UiEnvironmentServices["geometry"]["read"]>;
  const admitGeometry = (candidate: typeof geometry) => {
    const { width, height, scale } = candidate;
    if (
      !Number.isFinite(width) ||
      width <= 0 ||
      !Number.isFinite(height) ||
      height <= 0 ||
      !Number.isFinite(scale) ||
      scale <= 0
    )
      throw new Error("Skia desktop geometry must have positive finite dimensions and scale");
    const requiredWidth = Math.ceil(width * scale);
    const requiredHeight = Math.ceil(height * scale);
    if (
      requiredWidth > options.surfacePixels.width ||
      requiredHeight > options.surfacePixels.height
    )
      throw new Error(
        `Skia desktop geometry requires ${requiredWidth}x${requiredHeight} pixels; fixed surface capacity is ${options.surfacePixels.width}x${options.surfacePixels.height}`,
      );
    return Object.freeze({ width, height, scale });
  };
  try {
    if (
      !Number.isSafeInteger(options.surfacePixels.width) ||
      options.surfacePixels.width <= 0 ||
      !Number.isSafeInteger(options.surfacePixels.height) ||
      options.surfacePixels.height <= 0
    )
      throw new Error("Skia desktop surface capacity must use positive integer pixels");
    await services.fonts.ready(REQUIRED_FONT_ROLES);
    initialPreferences = services.preferences.read();
    geometry = admitGeometry(services.geometry.read());
  } catch (error) {
    try {
      releaseResources();
    } catch (cleanupError) {
      aggregate(error, cleanupError, "Skia desktop initialization failed");
    }
    throw error;
  }

  const palette = { ...initialPreferences.palette };
  const roots = new Map<SkiaTree, number>();
  let nextRoot = 0;
  let disposed = false;
  let drawing = false;
  let invalidated = false;
  let releasePending = false;
  let cancelFrame: Dispose | null = null;
  let environment: UiEnvironment;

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
      if (disposed) throw new Error("Skia desktop environment is disposed");
      return options.surface.value;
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
      if (disposed) throw new Error("Skia desktop environment is disposed");
      return geometry.scale;
    },
    get environment() {
      if (disposed) throw new Error("Skia desktop environment is disposed");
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
    if (drawing) {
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
    invalidated = false;
    drawing = true;
    let animate = false;
    let failure: unknown;
    try {
      renderer.drawSurface(target, trees);
      animate = trees.some((tree) => !tree.stopped && tree.visible && tree.painter.animating);
    } catch (error) {
      failure = error;
    }
    drawing = false;
    if (releasePending) {
      releasePending = false;
      try {
        releaseResources();
      } catch (error) {
        if (failure !== undefined)
          throw new AggregateError([failure, error], "Skia desktop draw and teardown failed");
        failure = error;
      }
    }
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
      services.geometry.subscribe(() => {
        const candidate = admitGeometry(services.geometry.read());
        if (disposed) throw new Error("Skia desktop environment is disposed");
        geometry = candidate;
        invalidate();
      }),
    );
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
    drawNow() {
      if (drawing) throw new Error("Skia desktop drawing is already in progress");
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
