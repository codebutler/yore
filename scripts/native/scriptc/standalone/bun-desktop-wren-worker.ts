// A compiled desktop's Wren worker (build-ios-desktop.ts bundles it as
// wren-worker.mjs): the packaged app's (bun-wren-worker.ts) with the
// debugger YoreOS's VMs carry (Wrench, Scribe), as sdk/wren/vm-worker.ts
// does. Keep the compositions in step. A program's Paint handlers draw as a
// command stream with the executable's own Skia.
import { engineWasmHost } from "../../../../sdk/platform/engine-wasm.ts";
import { bindWasmHost } from "../../../../sdk/platform/wasm.ts";
import { serveWrenWorker } from "../../../../sdk/wren/vm-worker-runtime.ts";
import { createDebugEngine } from "../../../../sdk/wren/debug-engine.ts";
import type { Request, Response } from "../../../../sdk/wren/worker-protocol.ts";
import type { NativeSurfaceRequest } from "../../command-surface-request.ts";
import { nodeWorkerScope } from "../../node-worker.ts";
import { packagedSurfaceHost } from "./bun-worker-skia.ts";

bindWasmHost(engineWasmHost);
serveWrenWorker(
  nodeWorkerScope<Exclude<Request, { type: "surface" }> | NativeSurfaceRequest, Response>(),
  packagedSurfaceHost,
  createDebugEngine,
);
