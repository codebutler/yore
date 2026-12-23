// What the native thumbnail engine (thumbnails.ts) and its worker
// (thumbnail-worker.ts) say to each other.

import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import type { FilmSource } from "./film.ts";
import type { DrawnSource } from "./thumbnail-drawing.ts";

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
