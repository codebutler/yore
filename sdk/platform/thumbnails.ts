// The thumbnail engine a host binds: it turns a file's content into a small
// picture, as pixels, for the file's icon (Filer, the file picker, the
// desktop). It knows nothing of files or of which ones get a thumbnail —
// that policy is sdk/system/icons/internal/thumbnails.ts — only how to
// decode and draw.
//
// Every result fits inside a `size`×`size` device-pixel square with its
// aspect kept, and already carries its look: a picture gets a thin frame, a
// movie the sprocket edges of a film strip, a page white paper with a rule
// round it. The pixels are made for exactly that size, so a renderer draws
// them one to one.
//
// The browser host binds browser-thumbnails.ts (decoding in a module worker;
// a movie's frame is grabbed by a media element), a host with the native
// library native/thumbnails.ts (Skia in a worker). A host that binds none
// gets an error naming the missing binding: the caller keeps the file's
// glyph.

import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

/** What a thumbnail is drawn from. */
export type ThumbnailSource =
  /** An image file's bytes (any format the host decodes). */
  | { readonly kind: "image"; readonly bytes: Blob }
  /** A movie file's bytes: one frame, a little way in. */
  | { readonly kind: "video"; readonly bytes: Blob }
  /** A page already drawn (a PDF's first page), shown as paper. */
  | { readonly kind: "page"; readonly pixels: CanvasPixels }
  /** A text document's opening lines, shown greeked on paper. */
  | { readonly kind: "text"; readonly lines: readonly string[] };

export interface ThumbnailEngine {
  /** Whether it decodes movies: a caller need not read one otherwise. */
  readonly movies: boolean;
  /** The thumbnail of `source` in a `size`×`size` device-pixel square, or
   *  null when the content cannot be decoded. */
  render(source: ThumbnailSource, size: number): Promise<CanvasPixels | null>;
}

let bound: ThumbnailEngine | null = null;

/** Binds the host's engine; returns its release. */
export function bindThumbnailEngine(engine: ThumbnailEngine): () => void {
  if (bound) throw new Error("A thumbnail engine is already bound");
  bound = engine;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (bound === engine) bound = null;
  };
}

/** Whether this host bound an engine (a caller skips the work otherwise). */
export function hasThumbnailEngine(): boolean {
  return bound !== null;
}

/** The bound engine. Throws when the host bound none. */
export function thumbnailEngine(): ThumbnailEngine {
  if (!bound) throw new Error("No thumbnail engine is bound on this host (bindThumbnailEngine)");
  return bound;
}
