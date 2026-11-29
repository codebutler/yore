import type { SurfaceRequest } from "../../sdk/platform/drawing/thread.ts";
/** Native workers realize command streams, never transferred browser canvases
 * or engine modules. The site root remains part of the shared request shape. */
export type NativeSurfaceRequest =
  | Exclude<SurfaceRequest, { readonly op: "attach" }>
  | (Omit<Extract<SurfaceRequest, { readonly op: "attach" }>, "target" | "kitModule"> & {
      readonly target: { readonly type: "drawing-command-stream"; readonly displayPaced: true };
    });
