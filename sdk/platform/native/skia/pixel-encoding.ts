/** Encode a straight-RGBA pixel snapshot with the native host's Skia library.
 * The browser uses its OffscreenCanvas worker for this same platform service. */
import type { CanvasPixels } from "../../renderer/canvas-values-contract.ts";
import type { SkiaApi } from "../../renderer/skia-api.ts";
import type { PixelEncoder } from "../../pixel-encoding.ts";
import { promiseFrom } from "../../../std/promise.ts";

export function nativePixelEncoder(kit: SkiaApi): PixelEncoder {
  return (pixels: CanvasPixels, encoding) => {
    return promiseFrom(() => {
      if (encoding.type === "image/webp")
        throw new Error("Native image encoding does not support WebP");
      const { width, height, data } = pixels;
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width <= 0 ||
        height <= 0 ||
        width * height * 4 !== data.length
      )
        throw new TypeError("Invalid pixel snapshot size");
      const quality = encoding.quality ?? 1;
      if (!Number.isFinite(quality) || quality < 0 || quality > 1)
        throw new TypeError("Image quality must be between 0 and 1");
      const image = kit.MakeImage(
        {
          width,
          height,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        },
        data,
        width * 4,
      );
      if (!image) throw new Error("Native image encoding could not copy the pixels");
      try {
        const bytes = image.encodeToBytes(
          encoding.type === "image/jpeg" ? kit.ImageFormat.JPEG : kit.ImageFormat.PNG,
          Math.round(quality * 100),
        );
        if (!bytes) throw new Error("Native image encoding failed");
        return new Blob([bytes.slice()], { type: encoding.type });
      } finally {
        image.delete();
      }
    });
  };
}
