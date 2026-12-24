// The file a drawn thumbnail goes to a neighbor as.
import type { PixelEncoder } from "../../../platform/pixel-encoding.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { MAX_THUMBNAIL_BYTES, THUMBNAIL_TYPE } from "./protocol.ts";

/** Tried in turn until the picture is short enough to send. */
const QUALITIES = [0.9, 0.6];

/** JPEG has no transparency: what shows through is white, as on paper. */
export function onWhite({ width, height, data }: CanvasPixels): CanvasPixels {
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const alpha = (data[i + 3] ?? 0) / 255;
    for (let c = i; c < i + 3; c++) out[c] = (data[c] ?? 0) * alpha + 255 * (1 - alpha);
    out[i + 3] = 255;
  }
  return { width, height, data: out };
}

/** `drawn` as a THUMBNAIL_TYPE file, or null when it is too long to send. */
export async function sentPicture(
  drawn: CanvasPixels,
  encode: PixelEncoder,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const pixels = onWhite(drawn);
  for (const quality of QUALITIES) {
    const picture = await encode(pixels, { type: THUMBNAIL_TYPE, quality });
    if (picture.size <= MAX_THUMBNAIL_BYTES) return new Uint8Array(await picture.arrayBuffer());
  }
  return null;
}
