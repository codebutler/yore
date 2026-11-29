import type { SurfaceWireRequest } from "../platform/drawing/surface-wire.ts";
import type { Request } from "./worker-protocol.ts";

/** Concrete browser/Bun input after the factory resolves surface ownership. */
export type WrenWorkerWireRequest =
  | Exclude<Request, { readonly type: "surface" }>
  | SurfaceWireRequest;
