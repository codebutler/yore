// The messages between a painter worker and the page that holds it
// (painter-worker-host.ts ↔ painter-worker-runtime.ts). Types only, with no
// browser types, so the worker's side and sdk/gui compile without the DOM.

import type { DrawingPicture } from "./thread.ts";
import type { PixelsSpec } from "./surfaces.ts";
import type { JsonValue } from "../../std/json-value.ts";
import type { DrawingFrame, DrawingFrameTiming, SurfaceRequest } from "./thread.ts";

/** Page → worker. */
export type PainterWorkerRequest =
  | SurfaceRequest
  | { readonly type: "frame"; readonly surface: number; readonly frame: DrawingFrame }
  | { readonly type: "message"; readonly data: JsonValue };

/** Worker → page. */
export type PainterWorkerResponse =
  | { readonly type: "drawing-picture"; readonly surface: number; readonly value: DrawingPicture }
  /** A frame drawn there reached the surface. */
  | { readonly type: "committed"; readonly surface: number }
  /** The worker ran the frame the canvas asked for (drawn or not). */
  | { readonly type: "idle"; readonly surface: number; readonly timing?: DrawingFrameTiming }
  | { readonly type: "message"; readonly data: JsonValue }
  /** The answer to a surface `read`: null when the surface is not held. */
  | {
      readonly type: "pixels";
      readonly surface: number;
      readonly request: number;
      readonly pixels: PixelsSpec | null;
    }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "trace"; readonly text: string };
