import type { CanvasImageHost } from "../canvas.ts";
import { pngDataUrlFromRgba } from "../pixels-png.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";

function imageDataUrl(src: string): { mime: string; bytes: Uint8Array } {
  if (!src.startsWith("data:"))
    throw new Error("Native image dimensions require an image data URL");
  const comma = src.indexOf(",");
  if (comma < 0) throw new Error("Invalid image data URL");
  const metadata = src.slice(5, comma).toLowerCase().split(";");
  const mime = metadata[0];
  if (!mime.startsWith("image/")) throw new Error("Data URL is not an image");
  const payload = src.slice(comma + 1);
  const bytes = metadata.includes("base64")
    ? Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
    : new TextEncoder().encode(decodeURIComponent(payload));
  return { mime, bytes };
}

/** Native dimensions for the data URLs produced by application image imports.
 * Raster and SVG decoding stay inside the desktop's Skia adapter. */
export function createNativeCanvasImageHost(kit: SkiaApi): CanvasImageHost {
  return {
    dataUrlFromPixels(pixels) {
      return pngDataUrlFromRgba(pixels.width, pixels.height, pixels.data);
    },
    async measureImage(src) {
      const { mime, bytes } = imageDataUrl(src);
      if (mime === "image/svg+xml") {
        if (!kit.MakeSVG) throw new Error("Native SVG image decoder is unavailable");
        const fonts = kit.TypefaceFontProvider.Make();
        try {
          const document = kit.MakeSVG(fonts, bytes);
          try {
            if (!document.width || !document.height)
              throw new Error("SVG image has no intrinsic dimensions");
            return { width: document.width, height: document.height };
          } finally {
            document.delete();
          }
        } finally {
          fonts.delete();
        }
      }
      const image = kit.MakeImageFromEncoded(bytes);
      if (!image) throw new Error("Native image decoder could not read the source");
      try {
        return { width: image.width(), height: image.height() };
      } finally {
        image.delete();
      }
    },
  };
}
