import type { PainterWorkerRequest } from "./painter-worker-protocol.ts";
import type { SurfaceWireRequest } from "./surface-wire.ts";

/** Concrete input to the renderer-owned browser/Bun painter runtime. */
export type PainterWorkerWireRequest =
  | Exclude<PainterWorkerRequest, { readonly type: "surface" }>
  | SurfaceWireRequest;
