import type { SurfaceRequest } from "./thread.ts";

/** Browser/Bun wire after the owning adapter has resolved the drawing target.
 * The canvas and private frame port never enter the shared worker protocol. */
export type SurfaceWireRequest =
  | Exclude<SurfaceRequest, { readonly op: "attach" }>
  | (Omit<Extract<SurfaceRequest, { readonly op: "attach" }>, "target"> & {
      readonly canvas: OffscreenCanvas | null;
      /** CanvasKit as the page compiled it (kit-module.ts), when it has: the
       *  worker instantiates it rather than fetching and compiling its own.
       *  Only these CanvasKit workers get it (post-surface-wire.ts); a host
       *  whose workers draw with its own Skia never compiles it. */
      readonly kitModule?: WebAssembly.Module;
    });
