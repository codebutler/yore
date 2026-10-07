import type {
  SkiaApi as CanvasKit,
  SkiaImage as Image,
  SkiaSurface as Surface,
} from "./skia-api.ts";
import type { CanvasSurfaceAction, RenderResult, ThemeColor, RgbColor } from "./types.ts";
import { executeCanvasDrawing } from "./canvas-drawing.ts";
import { CanvasBackingCommittedError } from "./canvas-surface-contract.ts";

function dimensions(width: number, height: number): readonly [number, number] {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw new Error("CanvasKit surface dimensions must be positive safe integers");
  return [width, height];
}

/** Renderer-private storage, presentation, and lifetime for persistent drawings. */
export class SkiaCanvasSurface {
  #surface: Surface;
  #presented: Image | null = null;
  #disposed = false;

  constructor(
    readonly kit: CanvasKit,
    width: number,
    height: number,
    readonly isAttached: () => boolean,
    readonly invalidate: () => void,
    readonly resolveColor?: (color: ThemeColor) => RgbColor,
  ) {
    const [w, h] = dimensions(width, height);
    const surface = kit.MakeSurface(w, h);
    if (!surface) throw new Error("CanvasKit surface allocation failed");
    this.#surface = surface;
  }

  command(action: CanvasSurfaceAction): RenderResult {
    this.#assertLive();
    if (!this.isAttached()) throw new Error("Canvas drawing target is stale");
    return executeCanvasDrawing(
      this.kit,
      this.#surface,
      action,
      () => {
        this.#surface.flush();
        this.presentImage(this.#surface.makeImageSnapshot());
      },
      this.resolveColor,
    );
  }

  /** Host-only GPU image ingress. Takes ownership even when this generation
   * is retired; never copies pixels through the canvas's raster backing. */
  presentImage(image: Image): void {
    if (this.#disposed || !this.isAttached()) {
      image.delete();
      throw new Error("CanvasKit image target is stale");
    }
    const previous = this.#presented;
    this.#presented = image;
    try {
      previous?.delete();
    } finally {
      this.invalidate();
    }
  }

  image(): Image | null {
    return this.#presented;
  }

  resize(width: number, height: number): void {
    this.#assertLive();
    const [w, h] = dimensions(width, height);
    if (this.#surface.width() === w && this.#surface.height() === h) return;
    const candidate = this.kit.MakeSurface(w, h);
    if (!candidate) throw new Error("CanvasKit surface allocation failed");
    const previousSurface = this.#surface;
    const previousImage = this.#presented;
    this.#surface = candidate;
    this.#presented = null;
    const failures: unknown[] = [];
    try {
      previousImage?.delete();
    } catch (error) {
      failures.push(error);
    }
    try {
      previousSurface.dispose();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length > 0) {
      const cause =
        failures.length === 1
          ? failures[0]
          : new AggregateError(failures, "CanvasKit surface replacement cleanup failed");
      throw new CanvasBackingCommittedError(w, h, cause);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const image = this.#presented;
    this.#presented = null;
    const surface = this.#surface;
    const failures: unknown[] = [];
    try {
      image?.delete();
    } catch (error) {
      failures.push(error);
    }
    try {
      surface.dispose();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "CanvasKit surface disposal failed");
  }

  #assertLive(): void {
    if (this.#disposed) throw new Error("CanvasKit surface owner is disposed");
  }
}
