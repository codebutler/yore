import type { CanvasSurfaceAction } from "./types.ts";
import type {
  SkiaApi as CanvasKit,
  SkiaImage as Image,
  SkiaSurface as Surface,
} from "./skia-api.ts";
import type { CanvasKitSurfaceReceipt } from "./canvas-values-contract.ts";
import { CanvasBackingCommittedError } from "./canvas-surface-contract.ts";

function dimensions(width: number, height: number): readonly [number, number] {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw new Error("CanvasKit surface dimensions must be positive safe integers");
  return [width, height];
}

/** Host ownership for one real CanvasKit Surface generation. No drawing API is
 * mirrored here: callers receive the actual CanvasKit objects and the host
 * retains only allocation, presentation, and lifetime responsibility. */
export class SkiaCanvasSurface {
  #surface: Surface;
  #presented: Image | null = null;
  #generation = 1;
  #disposed = false;

  constructor(
    readonly kit: CanvasKit,
    width: number,
    height: number,
    readonly isAttached: () => boolean,
    readonly invalidate: () => void,
  ) {
    const [w, h] = dimensions(width, height);
    const surface = kit.MakeSurface(w, h);
    if (!surface) throw new Error("CanvasKit surface allocation failed");
    this.#surface = surface;
  }

  receipt(): CanvasKitSurfaceReceipt {
    this.#assertLive();
    const generation = this.#generation;
    const surface = this.#surface;
    const current = () =>
      !this.#disposed &&
      this.isAttached() &&
      this.#generation === generation &&
      this.#surface === surface;
    return Object.freeze({
      type: "canvaskit-surface" as const,
      kit: this.kit,
      surface,
      current,
      present: () => {
        if (!current()) throw new Error("CanvasKit surface receipt is stale");
        surface.flush();
        const next = surface.makeImageSnapshot();
        if (!current()) {
          next.delete();
          throw new Error("CanvasKit surface receipt became stale during presentation");
        }
        const previous = this.#presented;
        this.#presented = next;
        previous?.delete();
        this.invalidate();
      },
    });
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

  blitPixels(
    action: Extract<CanvasSurfaceAction, { type: "blit-pixels" }>,
    pixelated: boolean,
  ): void {
    this.#assertLive();
    const { kit } = this;
    const { data, x, y, dirty } = action;
    const image = kit.MakeImage(
      {
        width: data.width,
        height: data.height,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      },
      data.data,
      data.width * 4,
    );
    if (!image) throw new Error("Canvas: RGBA image allocation failed");
    const canvas = this.#surface.getCanvas();
    const paint = new kit.Paint();
    // putImageData replaces RGBA, including transparent pixels. A scaled blit
    // clears its destination first in DOM and has the same replacement result.
    paint.setBlendMode(kit.BlendMode.Src);
    canvas.save();
    try {
      if (dirty) {
        let [dx, dy, dw, dh] = dirty;
        if (dw < 0) {
          dx += dw;
          dw = -dw;
        }
        if (dh < 0) {
          dy += dh;
          dh = -dh;
        }
        canvas.clipRect(kit.XYWHRect(x + dx, y + dy, dw, dh), kit.ClipOp.Intersect, false);
      }
      const requestedWidth = action.destWidth ?? data.width;
      const requestedHeight = action.destHeight ?? data.height;
      const scaled = !dirty && requestedWidth > 0 && requestedHeight > 0;
      const width = scaled ? requestedWidth : data.width;
      const height = scaled ? requestedHeight : data.height;
      canvas.drawImageRectOptions(
        image,
        kit.XYWHRect(0, 0, data.width, data.height),
        kit.XYWHRect(x, y, width, height),
        pixelated || dirty || (width === data.width && height === data.height)
          ? kit.FilterMode.Nearest
          : kit.FilterMode.Linear,
        kit.MipmapMode.None,
        paint,
      );
    } finally {
      canvas.restore();
      paint.delete();
      image.delete();
    }
    this.receipt().present();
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
    this.#generation++;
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
    this.#generation++;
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
