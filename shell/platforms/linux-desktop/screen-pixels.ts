// The pixels of a monitor, or of one window by itself: for a picture of the
// screen and for one that is shared. Read from the frames the desktop draws,
// so what is over a window is not in its picture, and a frame is only read
// when someone wants it.
import type {
  SkiaApi as CanvasKit,
  SkiaSurface as Surface,
} from "../../../sdk/platform/renderer/skia-api.ts";
import type { WidgetId } from "../../../sdk/platform/renderer/widget-id-contract.ts";
import type { CastPixels } from "../../../sdk/platform/native/linux/cast.ts";
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import type { DrawnPointer } from "./surface.ts";

/** What there is a picture of. */
export type PictureSource =
  /** Part of the desktop, in its own pixels; `area` is asked at each frame. */
  | { readonly kind: "area"; readonly area: () => DesktopRect | null }
  | { readonly kind: "window"; readonly root: WidgetId; readonly place: () => DesktopRect | null };

export interface PixelOptions {
  readonly pointer: boolean;
}

export interface ScreenPixels {
  /** One picture; null when what it is of is gone. */
  still(source: PictureSource, options: PixelOptions): Promise<CastPixels | null>;
  /** The picture the next time the desktop draws, however long that is; the
   *  answer gives up on it. */
  next(
    source: PictureSource,
    options: PixelOptions,
    heard: (pixels: CastPixels | null) => void,
  ): () => void;
  /** Hears a picture at most `fps` times a second, when the desktop drew one.
   *  A window is drawn on for it though it is covered. */
  follow(
    source: PictureSource,
    options: PixelOptions & { readonly fps: number },
    heard: (pixels: CastPixels) => void,
  ): { again(): void; stop(): void };
}

const FRAME_WAIT_MS = 2000;

export function createScreenPixels(host: {
  readonly kit: CanvasKit;
  readonly renderer: {
    rootSize(id: WidgetId): { readonly width: number; readonly height: number } | null;
    paintRoot(
      id: WidgetId,
      canvas: ReturnType<Surface["getCanvas"]>,
      w: number,
      h: number,
    ): boolean;
    watchRoot(id: WidgetId): () => void;
  };
  scale(): number;
  onFrame(listener: (picture: Surface) => void): () => void;
  drawFrame(): void;
  pointer(): DrawnPointer | null;
}): ScreenPixels {
  const { kit, renderer } = host;

  const read = (surface: Surface, x: number, y: number, width: number, height: number) => {
    const data = surface.getCanvas().readPixels(x, y, {
      width,
      height,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
    return data instanceof Uint8Array ? { width, height, data } : null;
  };

  /** Draws the pointer into the canvas of a picture whose corner is at
   *  `left`, `top` of the desktop. */
  const drawPointer = (surface: Surface, left: number, top: number, scale: number) => {
    const at = host.pointer();
    if (!at) return;
    const image = kit.MakeImage(
      {
        width: at.width,
        height: at.height,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      },
      Uint8Array.from(at.rgba),
      at.width * 4,
    );
    if (!image) return;
    const canvas = surface.getCanvas();
    canvas.save();
    canvas.scale(scale, scale);
    canvas.drawImage(image, at.x - left - at.hotX, at.y - top - at.hotY, null);
    canvas.restore();
    image.delete();
  };

  const offscreen = (picture: Surface, width: number, height: number) =>
    picture.getCanvas().makeSurface({
      width,
      height,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Premul,
      colorSpace: kit.ColorSpace.SRGB,
    });

  /** Reads `source` out of a frame. */
  function take(picture: Surface, source: PictureSource, options: PixelOptions): CastPixels | null {
    const scale = host.scale();
    if (source.kind === "area") {
      const area = source.area();
      if (!area) return null;
      const x = Math.max(0, Math.round(area.left * scale));
      const y = Math.max(0, Math.round(area.top * scale));
      const width = Math.min(picture.width() - x, Math.round(area.width * scale));
      const height = Math.min(picture.height() - y, Math.round(area.height * scale));
      if (width < 1 || height < 1) return null;
      if (!options.pointer || !host.pointer()) return read(picture, x, y, width, height);
      const copy = offscreen(picture, width, height);
      if (!copy) return null;
      const whole = picture.makeImageSnapshot();
      try {
        copy.getCanvas().drawImage(whole, -x, -y, null);
        drawPointer(copy, x / scale, y / scale, scale);
        return read(copy, 0, 0, width, height);
      } finally {
        whole.delete();
        copy.dispose();
      }
    }
    const size = renderer.rootSize(source.root);
    if (!size) return null;
    // Encoders want even sizes.
    const width = Math.max(2, Math.round((size.width * scale) / 2) * 2);
    const height = Math.max(2, Math.round((size.height * scale) / 2) * 2);
    const copy = offscreen(picture, width, height);
    if (!copy) return null;
    try {
      copy.getCanvas().clear(kit.TRANSPARENT);
      if (!renderer.paintRoot(source.root, copy.getCanvas(), width, height)) return null;
      const place = options.pointer ? source.place() : null;
      if (place) drawPointer(copy, place.left, place.top, scale);
      return read(copy, 0, 0, width, height);
    } finally {
      copy.dispose();
    }
  }

  return {
    still: (source, options) =>
      new Promise((resolve, reject) => {
        const end = () => {
          clearTimeout(limit);
          stop();
        };
        const limit = setTimeout(() => {
          end();
          reject(new Error("The screens are off, or show another session"));
        }, FRAME_WAIT_MS);
        const stop = host.onFrame((picture) => {
          end();
          try {
            resolve(take(picture, source, options));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
        host.drawFrame();
      }),
    next(source, options, heard) {
      const stop = host.onFrame((picture) => {
        stop();
        heard(take(picture, source, options));
      });
      return stop;
    },
    follow(source, options, heard) {
      const release = source.kind === "window" ? renderer.watchRoot(source.root) : () => {};
      const least = 1000 / options.fps;
      let last = -Infinity;
      let late: ReturnType<typeof setTimeout> | undefined;
      const stop = host.onFrame((picture) => {
        const wait = last + least - performance.now();
        // A little early is on time: frames do not come evenly.
        if (wait > 2) {
          // The last frame of a burst is shown too.
          late ??= setTimeout(() => {
            late = undefined;
            host.drawFrame();
          }, wait);
          return;
        }
        clearTimeout(late);
        late = undefined;
        last = performance.now();
        const pixels = take(picture, source, options);
        if (pixels) heard(pixels);
      });
      host.drawFrame();
      return {
        again() {
          host.drawFrame();
        },
        stop() {
          clearTimeout(late);
          stop();
          release();
        },
      };
    },
  };
}
