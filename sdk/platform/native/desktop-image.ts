// The first picture of another desktop, which comes as a PNG, read by Skia.
import type { DesktopImageDecoder } from "../desktop-image.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";

export function decodeNativeDesktopPng(
  kit: SkiaApi,
  bytes: Uint8Array,
  width: number,
  height: number,
): { width: number; height: number; data: Uint8ClampedArray } {
  const image = kit.MakeImageFromEncoded(bytes);
  if (!image) throw new Error("Remote PNG cannot be decoded");
  try {
    if (image.width() !== width || image.height() !== height)
      throw new Error("Remote frame size mismatch");
    const surface = kit.MakeSurface(width, height);
    if (!surface) throw new Error("Remote PNG cannot allocate a decode surface");
    try {
      const canvas = surface.getCanvas();
      canvas.drawImage(image, 0, 0);
      const pixels = canvas.readPixels(0, 0, {
        width,
        height,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      });
      if (!(pixels instanceof Uint8Array)) throw new Error("Remote PNG has no pixels");
      return { width, height, data: new Uint8ClampedArray(pixels) };
    } finally {
      surface.dispose();
    }
  } finally {
    image.delete();
  }
}

export const nativeDesktopImageDecoder = (kit: SkiaApi): DesktopImageDecoder => ({
  decode: (bytes, width, height) =>
    Promise.resolve().then(() => decodeNativeDesktopPng(kit, bytes, width, height)),
});
