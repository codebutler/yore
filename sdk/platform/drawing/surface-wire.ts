import type { SurfaceRequest } from "./thread.ts";

/** Browser/Bun wire after the owning adapter has resolved the drawing target.
 * The canvas and private frame port never enter the shared worker protocol. */
export type SurfaceWireRequest =
  | Exclude<SurfaceRequest, { readonly op: "attach" }>
  | (Omit<Extract<SurfaceRequest, { readonly op: "attach" }>, "target"> & {
      readonly canvas: OffscreenCanvas | null;
    });
