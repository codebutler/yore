import type { CanvasImageHost } from "../canvas.ts";
import { pngDataUrlFromRgba } from "../pixels-png.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";

/** The picture a `data:` URL carries. */
export function imageDataUrl(src: string): { mime: string; bytes: Uint8Array } {
  const comma = src.indexOf(",");
  if (comma < 0) throw new Error("Invalid image data URL");
  const metadata = src.slice(5, comma).toLowerCase().split(";");
  const mime = metadata[0];
  if (!mime) throw new Error("Invalid image data URL MIME type");
  const payload = src.slice(comma + 1);
  const bytes = metadata.includes("base64")
    ? Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
    : new TextEncoder().encode(decodeURIComponent(payload));
  return { mime, bytes };
}

async function imageSource(
  src: string,
  request: typeof fetch,
): Promise<{ mime: string; bytes: Uint8Array }> {
  if (src.startsWith("data:")) return imageDataUrl(src);
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    throw new Error("Native image dimensions require a data URL or absolute HTTP(S) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("Native image dimensions require a data URL or absolute HTTP(S) URL");
  const response = await request(url);
  if (!response.ok) throw new Error(`Native image source returned HTTP ${String(response.status)}`);
  return {
    mime: response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "",
    bytes: new Uint8Array(await response.arrayBuffer()),
  };
}

/** Native dimensions for imported data URLs and absolute web image addresses.
 * Raster and SVG decoding stay inside the desktop's Skia adapter. */
export function createNativeCanvasImageHost(
  kit: SkiaApi,
  request: typeof fetch = fetch,
): CanvasImageHost {
  return {
    dataUrlFromPixels(pixels) {
      return pngDataUrlFromRgba(pixels.width, pixels.height, pixels.data);
    },
    async measureImage(src) {
      const { mime, bytes } = await imageSource(src, request);
      if (mime === "image/svg+xml") {
        if (!kit.MakeSVG) throw new Error("Native SVG image decoder is unavailable");
        const fonts = kit.TypefaceFontProvider.Make();
        try {
          const document = kit.MakeSVG(fonts, bytes);
          if (!document) throw new Error("Invalid SVG image");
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
