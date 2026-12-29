import { bindCompressionHost } from "./compression.ts";
import { streamCompressionHost } from "./stream-compression.ts";

import type { DesktopCapturePart } from "./desktop-capture.ts";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";
import { encodeTiles } from "./desktop-tiles.ts";
import { deflateTiles } from "./desktop-tile-compression.ts";
import { compressedPngBytesFromRgba } from "./pixels-png.ts";

bindCompressionHost(streamCompressionHost);

const scope = self as unknown as {
  onmessage:
    | ((
        event: MessageEvent<{
          id: number;
          pixels?: CanvasPixels;
          bitmap?: ImageBitmap;
          compress: boolean;
          parts?: readonly DesktopCapturePart[] | null;
          mode?: "png";
        }>,
      ) => void)
    | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
let previous: CanvasPixels | null = null;
let bitmapCanvas: OffscreenCanvas | null = null;
let bitmapContext: OffscreenCanvasRenderingContext2D | null = null;

async function receive(event: Parameters<NonNullable<typeof scope.onmessage>>[0]): Promise<void> {
  const { id, bitmap, compress, mode } = event.data;
  try {
    if (mode === "png") {
      if (!previous) throw new Error("No desktop frame for PNG keyframe");
      const png = await compressedPngBytesFromRgba(previous.width, previous.height, previous.data);
      scope.postMessage({ id, png }, [png.buffer]);
      return;
    }
    let pixels = event.data.pixels;
    if (bitmap) {
      if (
        !bitmapCanvas ||
        bitmapCanvas.width !== bitmap.width ||
        bitmapCanvas.height !== bitmap.height
      ) {
        bitmapCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        bitmapContext = bitmapCanvas.getContext("2d", { willReadFrequently: true });
      }
      if (!bitmapContext) throw new Error("Bitmap readback is unavailable");
      bitmapContext.clearRect(0, 0, bitmap.width, bitmap.height);
      bitmapContext.drawImage(bitmap, 0, 0);
      pixels = {
        width: bitmap.width,
        height: bitmap.height,
        data: bitmapContext.getImageData(0, 0, bitmap.width, bitmap.height).data,
      };
    }
    if (!pixels) throw new Error("Missing desktop pixels");
    const patch = previous ? encodeTiles(previous, pixels, event.data.parts) : null;
    previous = pixels;
    if (patch) {
      const compressed = compress ? await deflateTiles(patch) : null;
      scope.postMessage({ id, patch, compressed }, [
        patch.buffer,
        ...(compressed ? [compressed.buffer] : []),
      ]);
    } else scope.postMessage({ id, patch });
  } catch (error) {
    previous = null;
    scope.postMessage({ id, error: String(error) });
  } finally {
    bitmap?.close();
  }
}
scope.onmessage = (event) => {
  receive(event).catch((error: unknown) => {
    // A failed error reply/cleanup must reach the worker owner's error event.
    queueMicrotask(() => {
      throw error;
    });
  });
};
