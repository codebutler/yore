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
  | {
      readonly kind: "image";
      readonly bytes: Blob;
      /** It is a thumbnail already, made elsewhere: scaled, with no frame added. */
      readonly finished?: boolean;
    }
  /** A movie file's bytes: one frame, a little way in. */
  | { readonly kind: "video"; readonly bytes: Blob }
  /** A page already drawn (a PDF's first page), shown as paper. */
  | { readonly kind: "page"; readonly pixels: CanvasPixels }
  /** The start of a text, or of a Page document, whose opening lines are
   *  shown greeked on paper. It may be cut off anywhere. */
  | { readonly kind: "text"; readonly bytes: Blob; readonly page?: boolean };

/** How long one drawing may take. A file can be made to take for ever. */
export const DRAWING_LIMIT_MS = 15_000;

/** A drawing was ended because it took too long, or the file broke what drew
 *  it. It would again. */
export class DrawingOverrun extends Error {
  constructor(message = "The drawing took too long and was ended") {
    super(message);
    this.name = "DrawingOverrun";
  }
}

/** A drawing was ended while something else had the memory it needed: the file
 *  may be drawn another time. */
export class NoRoomToDraw extends Error {
  constructor() {
    super("There was too little memory to draw in");
    this.name = "NoRoomToDraw";
  }
}

export interface RenderOptions {
  /** The file may be made to do harm (somebody else left it here, or wants to
   *  see it). A picture is unpacked only once its whole structure says how
   *  large it is: PNG, JPEG, GIF and WebP, no other kind. And it is drawn in
   *  a line of its own, so that the user's own files never wait for it. */
  readonly untrusted?: boolean;
}

export interface ThumbnailEngine {
  /** Whether it decodes movies: a caller need not read one otherwise. */
  readonly movies: boolean;
  /** The thumbnail of `source` in a `size`×`size` device-pixel square, or
   *  null when the content cannot be decoded. One that takes longer than
   *  DRAWING_LIMIT_MS is ended, and fails with a DrawingOverrun. */
  render(
    source: ThumbnailSource,
    size: number,
    options?: RenderOptions,
  ): Promise<CanvasPixels | null>;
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
