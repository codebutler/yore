// Decoding other programs' pictures (theme icons) with the desktop's Skia.
import type { SkiaApi } from "../../../sdk/platform/renderer/skia-api.ts";
import { createNativeImageScaling } from "../../../sdk/platform/native/image-scaling.ts";
import type { CanvasPixels } from "../../../sdk/gui/toolkit.ts";

export function pictureDecoder(
  kit: SkiaApi,
  rasterizeSvg?: (bytes: Uint8Array, signal: AbortSignal) => Promise<CanvasPixels>,
): (bytes: Uint8Array, size: number) => Promise<CanvasPixels> {
  const scaling = createNativeImageScaling(kit);
  if (!scaling.sampleImage) throw new Error("This Skia cannot read pictures");
  return async (bytes, size) => {
    // SVG, which may open with a comment or an XML line.
    const head = new TextDecoder().decode(bytes.subarray(0, 1024));
    if (/<svg|<\?xml/i.test(head)) {
      if (!rasterizeSvg) throw new Error("No SVG pictures are drawn here");
      return rasterizeSvg(bytes, AbortSignal.timeout(10_000));
    }
    const pixels = await scaling.sampleImage?.(new Blob([new Uint8Array(bytes)]), size);
    if (!pixels) throw new Error("The picture could not be read");
    return pixels;
  };
}
