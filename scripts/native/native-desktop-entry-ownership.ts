export interface NativeDesktopFrameAllocation<TSurface> {
  readonly surface: TSurface;
  readonly pixels: () => Uint8Array;
  readonly dispose: () => void;
}

function throwFailures(failures: readonly unknown[], message: string): void {
  if (failures.length === 0) return;
  if (failures.length === 1) throw failures[0];
  throw new AggregateError(failures, message);
}

export function attemptNativeDesktopCleanups(
  message: string,
  operations: readonly (() => void)[],
): void {
  const failures: unknown[] = [];
  for (const operation of operations)
    try {
      operation();
    } catch (error) {
      failures.push(error);
    }
  throwFailures(failures, message);
}

export function acquireNativeDesktopFrame<TPixels, TSurface extends { dispose(): void }>(options: {
  readonly allocatePixels: () => TPixels;
  readonly createSurface: (pixels: TPixels) => TSurface | null;
  readonly readPixels: (pixels: TPixels) => Uint8Array;
  readonly freePixels: (pixels: TPixels) => void;
}): NativeDesktopFrameAllocation<TSurface> {
  const pixels = options.allocatePixels();
  let surface: TSurface;
  try {
    const candidate = options.createSurface(pixels);
    if (!candidate) throw new Error("Native desktop CanvasKit BGRA surface allocation failed");
    surface = candidate;
  } catch (error) {
    try {
      options.freePixels(pixels);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Native desktop surface creation and pixel release failed",
      );
    }
    throw error;
  }

  let disposed = false;
  return Object.freeze({
    surface,
    pixels: () => {
      const current = options.readPixels(pixels);
      if (!(current instanceof Uint8Array))
        throw new Error("Native desktop CanvasKit allocation lost its Uint8Array view");
      return current;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      attemptNativeDesktopCleanups("Native desktop frame disposal failed", [
        () => {
          surface.dispose();
        },
        () => {
          options.freePixels(pixels);
        },
      ]);
    },
  });
}

export function disposeNativeDesktopServices(
  disposeScheduler: () => void,
  disposeKeyboard: () => void,
): void {
  attemptNativeDesktopCleanups("Native desktop service disposal failed", [
    disposeScheduler,
    disposeKeyboard,
  ]);
}

export function completeNativeDesktopEntry(
  hasRunError: boolean,
  runError: unknown,
  cleanupErrors: readonly unknown[],
): void {
  if (hasRunError && cleanupErrors.length)
    throw new AggregateError([runError, ...cleanupErrors], "Catalog child and cleanup failed");
  if (hasRunError) throw runError;
  throwFailures(cleanupErrors, "Native desktop catalog cleanup failed");
}
