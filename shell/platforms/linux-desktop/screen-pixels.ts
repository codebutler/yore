// The pixels of a monitor, or of one window by itself: for a picture of the
// screen and for one that is shared. Read from the frames the desktop draws,
// so what is over a window is not in its picture, and a frame is only read
// when someone wants it.
import type {
  SkiaApi as CanvasKit,
  SkiaSurface as Surface,
} from "../../../sdk/platform/renderer/skia-api.ts";
import {
  FULL_DAMAGE,
  isEmpty,
  NO_DAMAGE,
  unionDamage,
  type OutputDamage,
} from "../../../sdk/platform/renderer/output-damage.ts";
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

/** A place in a picture, in its pixels. */
export interface PicturePart {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What changed since the picture before, or all of it. */
export interface PicturePatch {
  /** The whole picture's size. */
  readonly width: number;
  readonly height: number;
  readonly parts: readonly PicturePart[];
  /** The parts' pixels (RGBA), one after another. */
  readonly data: Uint8Array;
}

/** How large a picture of the desktop may be: a larger one is made smaller. */
export interface PictureLimits {
  readonly side: number;
  readonly pixels: number;
}

/** A part of the desktop as someone keeps looking at it: only what changed is
 *  read again. */
export interface PictureTrack {
  /** The next picture; null when there is none of the area now, and then the
   *  one after it has all that this one lacked. Rejects as `still` does. */
  next(area: () => DesktopRect | null): Promise<PicturePatch | null>;
  stop(): void;
}

export interface ScreenPixels {
  /** One picture; null when what it is of is gone. */
  still(source: PictureSource, options: PixelOptions): Promise<CastPixels | null>;
  /** `changed` is told once after each picture, when the desktop looks
   *  different from it. */
  track(limits: PictureLimits, changed: () => void): PictureTrack;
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
  onFrame(listener: (picture: Surface, changed: OutputDamage) => void): () => void;
  drawFrame(): void;
  /** Has frames drawn though the screens are off, until the answer is called. */
  watch(): () => void;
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

  /** Draws a frame, and answers with what `take` makes of it. */
  const drawn = <T>(take: (picture: Surface) => T): Promise<T> =>
    new Promise((resolve, reject) => {
      const unwatch = host.watch();
      const end = () => {
        clearTimeout(limit);
        stop();
        unwatch();
      };
      const limit = setTimeout(() => {
        end();
        reject(new Error("The screens show another session, or nothing can be drawn"));
      }, FRAME_WAIT_MS);
      const stop = host.onFrame((picture) => {
        end();
        try {
          resolve(take(picture));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
      host.drawFrame();
    });

  /** The parts of `picture` that changed, those of `area` in it. */
  function patch(
    picture: Surface,
    area: DesktopRect,
    limits: PictureLimits,
    changed: (place: string) => OutputDamage,
  ): (PicturePatch & { readonly place: string }) | null {
    const scale = host.scale();
    const x = Math.max(0, Math.round(area.left * scale));
    const y = Math.max(0, Math.round(area.top * scale));
    const wide = Math.min(picture.width() - x, Math.round(area.width * scale));
    const high = Math.min(picture.height() - y, Math.round(area.height * scale));
    if (wide < 1 || high < 1) return null;
    const shrunk = Math.min(
      1,
      limits.side / wide,
      limits.side / high,
      Math.sqrt(limits.pixels / (wide * high)),
    );
    const width = Math.max(1, Math.floor(wide * shrunk));
    const height = Math.max(1, Math.floor(high * shrunk));
    const place = [x, y, wide, high, width, height].join(" ");
    const damage = changed(place);
    const whole = { x: 0, y: 0, width, height };
    // A smaller picture's pixel has something of those around it.
    const edge = shrunk < 1 ? 2 : 0;
    const parts =
      damage.kind === "full"
        ? [whole]
        : damage.rects.flatMap((rect) => {
            const left = Math.max(0, Math.floor((rect.left - x) * shrunk) - edge);
            const top = Math.max(0, Math.floor((rect.top - y) * shrunk) - edge);
            const right = Math.min(width, Math.ceil((rect.right - x) * shrunk) + edge);
            const bottom = Math.min(height, Math.ceil((rect.bottom - y) * shrunk) + edge);
            return right > left && bottom > top
              ? [{ x: left, y: top, width: right - left, height: bottom - top }]
              : [];
          });
    const data = new Uint8Array(parts.reduce((sum, part) => sum + part.width * part.height * 4, 0));
    const put = (from: Surface, left: number, top: number): boolean => {
      let at = 0;
      for (const part of parts) {
        const pixels = read(from, left + part.x, top + part.y, part.width, part.height);
        if (!pixels) return false;
        data.set(pixels.data, at);
        at += pixels.data.length;
      }
      return true;
    };
    if (shrunk === 1 || !parts.length)
      return put(picture, x, y) ? { width, height, parts, data, place } : null;
    const copy = offscreen(picture, width, height);
    if (!copy) return null;
    const all = picture.makeImageSnapshot();
    try {
      copy
        .getCanvas()
        .drawImageRectOptions(
          all,
          kit.LTRBRect(x, y, x + wide, y + high),
          kit.LTRBRect(0, 0, width, height),
          kit.FilterMode.Linear,
          kit.MipmapMode.None,
        );
      return put(copy, 0, 0) ? { width, height, parts, data, place } : null;
    } finally {
      all.delete();
      copy.dispose();
    }
  }

  return {
    still: (source, options) => drawn((picture) => take(picture, source, options)),
    track(limits, changed) {
      let missed: OutputDamage = NO_DAMAGE;
      let place = "";
      let told = false;
      /** The frame that is drawn for a picture is not news. */
      let reading = false;
      const tell = () => {
        if (told || reading || isEmpty(missed)) return;
        told = true;
        changed();
      };
      const unwatch = host.watch();
      const stop = host.onFrame((picture, now) => {
        missed = unionDamage(missed, now, { width: picture.width(), height: picture.height() });
        tell();
      });
      return {
        async next(area) {
          reading = true;
          try {
            return await drawn((picture) => {
              const seen = area();
              const made =
                seen && patch(picture, seen, limits, (at) => (at === place ? missed : FULL_DAMAGE));
              if (!made) return null;
              ({ place } = made);
              missed = NO_DAMAGE;
              told = false;
              return made;
            });
          } finally {
            reading = false;
            tell();
          }
        },
        stop() {
          stop();
          unwatch();
        },
      };
    },
    next(source, options, heard) {
      // It may be the only one to see it.
      const unwatch = host.watch();
      const unhear = host.onFrame((picture) => {
        stop();
        heard(take(picture, source, options));
      });
      const stop = () => {
        unhear();
        unwatch();
      };
      return stop;
    },
    follow(source, options, heard) {
      const release = source.kind === "window" ? renderer.watchRoot(source.root) : () => {};
      const unwatch = host.watch();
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
          unwatch();
        },
      };
    },
  };
}
