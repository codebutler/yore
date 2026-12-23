// The native thumbnail engine's worker: a Skia of its own (the library keeps
// each thread's objects apart), so no decode blocks the thread that shows the
// icons (thumbnails.ts is its client).

import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import { webWorkerScope } from "../web-worker.ts";
import { createNativeSkia } from "./skia/ffi.ts";
import { drawThumbnail, type NativeThumbnailSource } from "./thumbnail-drawing.ts";

export type NativeThumbnailRequest =
  /** The native library, before anything else. */
  | { readonly library: string }
  | { readonly id: number; readonly size: number; readonly source: NativeThumbnailSource };

export type NativeThumbnailReply =
  | { readonly id: number; readonly pixels: CanvasPixels | null }
  | { readonly id: number; readonly error: string };

const scope = webWorkerScope<NativeThumbnailRequest, NativeThumbnailReply>();
let native: ReturnType<typeof createNativeSkia> | null = null;

scope.onMessage((request) => {
  if ("library" in request) {
    native = createNativeSkia(request.library);
    return;
  }
  const { id, size, source } = request;
  try {
    if (!native) throw new Error("The thumbnail worker was given no Skia library");
    const pixels = drawThumbnail(native.kit, source, size);
    scope.postMessage({ id, pixels }, pixels ? [pixels.data.buffer as ArrayBuffer] : []);
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
