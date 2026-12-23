// The desktop's own thumbnail engine, drawing for its neighbors: what
// host-thumbnails.ts answers with where a desktop runs. A background service
// (shell/background-services.ts), so a process that serves files without a
// desktop loads no engine.

import { encodePixels, hasPixelEncoder } from "../../../platform/pixel-encoding.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { hasThumbnailEngine } from "../../../platform/thumbnails.ts";
import { thumbnailForNeighbor } from "../../icons/internal/thumbnails.ts";
import { useThumbnailMaker, type ThumbnailMaker } from "./host-thumbnails.ts";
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

export const makeThumbnail: ThumbnailMaker = async (file, px) => {
  const drawn = await thumbnailForNeighbor(file, px);
  if (!drawn) return null;
  const pixels = onWhite(drawn);
  for (const quality of QUALITIES) {
    const picture = await encodePixels(pixels, { type: THUMBNAIL_TYPE, quality });
    if (picture.size <= MAX_THUMBNAIL_BYTES) return new Uint8Array(await picture.arrayBuffer());
  }
  return null;
};

let release: (() => void) | null = null;

export function start(): Promise<void> {
  release ??= useThumbnailMaker(() =>
    hasThumbnailEngine() && hasPixelEncoder() ? makeThumbnail : "none",
  );
  return Promise.resolve();
}

export function stop(): void {
  release?.();
  release = null;
}
