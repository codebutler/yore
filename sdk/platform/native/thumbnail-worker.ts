// The native thumbnail engine's worker: a Skia of its own (the library keeps
// each thread's objects apart), so no decode blocks the thread that shows the
// icons (thumbnails.ts is its client).

import { unpacksSmall } from "../drawing/unpacks-small.ts";
import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";
import { webWorkerScope } from "../web-worker.ts";
import type { FilmSource } from "./film.ts";
import { openLinuxFilm } from "./linux/film.ts";
import { createNativeSkia } from "./skia/ffi.ts";
import { drawFilmThumbnail, drawThumbnail, type DrawnSource } from "./thumbnail-drawing.ts";

export type NativeThumbnailSource =
  | DrawnSource
  /** A movie: a file's path, or its bytes. */
  | { readonly kind: "video"; readonly film: FilmSource };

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

/** How long to wait for a film to open, and again for its picture. */
const FILM_LIMIT_MS = 5000;

/** One picture of a film, a little way in: it may begin in the dark. */
function drawFilm(kit: SkiaApi, source: FilmSource, size: number): CanvasPixels | null {
  const film = openLinuxFilm(source);
  try {
    film.fit(size * 2, size * 2, false);
    if (!film.wait(FILM_LIMIT_MS)) return null;
    const at = Math.min((film.format()?.duration ?? 0) * 0.1, 2);
    if (at > 0) {
      film.seek(at);
      if (!film.wait(FILM_LIMIT_MS)) return null;
    }
    const picture = film.take(at);
    return picture && drawFilmThumbnail(kit, picture, size);
  } finally {
    film.close();
  }
}

async function draw(request: Exclude<NativeThumbnailRequest, { library: string }>) {
  const { id, size, source, untrusted } = request;
  try {
    if (!native) throw new Error("The thumbnail worker was given no Skia library");
    if (source.kind === "video") {
      const pixels = drawFilm(native.kit, source.film, size);
      scope.postMessage({ id, pixels }, pixels ? [pixels.data.buffer as ArrayBuffer] : []);
      return;
    }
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
