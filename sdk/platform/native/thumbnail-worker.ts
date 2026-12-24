// The native thumbnail engine's worker: a Skia of its own (the library keeps
// each thread's objects apart), so no decode blocks the thread that shows the
// icons (thumbnails.ts is its client).

import { unpacksSmall } from "../drawing/unpacks-small.ts";
import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import { webWorkerScope } from "../web-worker.ts";
import { createNativeSkia } from "./skia/ffi.ts";
import { drawThumbnail, type NativeThumbnailSource } from "./thumbnail-drawing.ts";

export type NativeThumbnailRequest =
  /** The native library, before anything else. */
  | { readonly library: string }
  | {
      readonly id: number;
      readonly size: number;
      readonly source: NativeThumbnailSource;
      readonly untrusted: boolean;
    };

export type NativeThumbnailReply =
  | { readonly id: number; readonly pixels: CanvasPixels | null }
  | { readonly id: number; readonly error: string };

const scope = webWorkerScope<NativeThumbnailRequest, NativeThumbnailReply>();
let native: ReturnType<typeof createNativeSkia> | null = null;

async function draw(request: Exclude<NativeThumbnailRequest, { library: string }>) {
  const { id, size, source, untrusted } = request;
  try {
    if (!native) throw new Error("The thumbnail worker was given no Skia library");
    const drawable =
      source.kind !== "image" || (await unpacksSmall(new Blob([source.bytes]), untrusted));
    const pixels = drawable ? drawThumbnail(native.kit, source, size) : null;
    scope.postMessage({ id, pixels }, pixels ? [pixels.data.buffer as ArrayBuffer] : []);
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
}

scope.onMessage((request) => {
  if ("library" in request) native = createNativeSkia(request.library);
  else void draw(request);
});
