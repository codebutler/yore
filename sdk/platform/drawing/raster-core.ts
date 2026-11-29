// The CanvasKit half of rasterising a recorded frame (raster.ts): draw a
// frame's PainterCommands on a raster surface and read its pixels, and
// encode and decode PNGs. Shared by the page's raster worker
// (raster-worker.ts) and the in-process path under bun; the caller brings the
// kit and the faces (canvaskit-surface.ts's loadDrawingKit / loadFaces).

import type { CanvasKit, Typeface } from "../../../vendor/canvaskit/canvaskit.cjs";
import { themePalette } from "../theme-palette.ts";
import { KitSurface } from "./canvaskit-surface.ts";
import { replayCommands, type PainterCommand } from "./recording-surface.ts";
import { drawingBackend, registerSurface, unregisterSurface } from "./surfaces.ts";

/** An image's pixels: RGBA, 8 bits a channel, not premultiplied, row after row. */
export interface RasterImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** A frame's size in CSS pixels (drawn at density 1). */
export interface RasterSize {
  readonly width: number;
  readonly height: number;
}

/** Surface ids this file registers under: negative, so they never meet a
 *  canvas's own (which count up from 1). */
let nextSurface = 0;

/** Draws `commands` as one frame of a width × height surface in `scheme`'s
 *  theme colours, and returns its pixels. */
export function rasterizeWith(
  kit: CanvasKit,
  fonts: ReadonlyMap<string, Typeface | null>,
  commands: readonly PainterCommand[],
  size: RasterSize,
  scheme: "light" | "dark",
): RasterImage {
  const surface = new KitSurface(
    kit,
    (w, h) => kit.MakeSurface(w, h),
    { width: size.width, height: size.height, density: 1 },
    { colorScheme: scheme, palette: themePalette(scheme) },
    fonts,
  );
  const id = --nextSurface;
  registerSurface(id, surface);
  try {
    replayCommands(drawingBackend(id, 1), commands);
    surface.flush();
    const rgba = surface.snapshot();
    if (!rgba) throw new Error("The frame's pixels could not be read.");
    return {
      width: Math.max(1, Math.round(size.width)),
      height: Math.max(1, Math.round(size.height)),
      rgba,
    };
  } finally {
    unregisterSurface(id);
    surface.dispose();
  }
}

/** The image as PNG bytes. */
export function encodePngWith(kit: CanvasKit, image: RasterImage): Uint8Array {
  const img = kit.MakeImage(
    {
      width: image.width,
      height: image.height,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    },
    image.rgba,
    image.width * 4,
  );
  if (!img)
    throw new Error(`A ${String(image.width)}×${String(image.height)} image could not be made.`);
  try {
    const png = img.encodeToBytes(kit.ImageFormat.PNG);
    if (!png) throw new Error("The image could not be encoded as PNG.");
    return png;
  } finally {
    img.delete();
  }
}

/** The pixels of an encoded image (a PNG). */
export function decodePngWith(kit: CanvasKit, png: Uint8Array): RasterImage {
  const img = kit.MakeImageFromEncoded(png);
  if (!img) throw new Error("These bytes are not an image CanvasKit can read.");
  try {
    const width = img.width();
    const height = img.height();
    const rgba = img.readPixels(0, 0, {
      width,
      height,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
    if (!(rgba instanceof Uint8Array)) throw new Error("The image's pixels could not be read.");
    return { width, height, rgba };
  } finally {
    img.delete();
  }
}
