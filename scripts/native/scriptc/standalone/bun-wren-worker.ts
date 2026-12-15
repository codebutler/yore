// A Bun-built packaged app's Wren worker (build-app.ts bundles it as
// wren-worker.mjs and compiles it into the executable): YoreOS's worker composition
// (sdk/wren/vm-worker.ts; keep the two in step) on Bun's own WebAssembly and
// worker_threads, without the debugger (a packaged app only runs). A
// program's Paint handlers draw as a command stream with the bundle's own
// Skia, like a painter worker's (bun-worker-skia.ts).
import { engineWasmHost } from "../../../../sdk/platform/engine-wasm.ts";
import { bindWasmHost } from "../../../../sdk/platform/wasm.ts";
import { serveWrenWorker } from "../../../../sdk/wren/vm-worker-runtime.ts";
import type { Request, Response } from "../../../../sdk/wren/worker-protocol.ts";
import type { NativeSurfaceRequest } from "../../command-surface-request.ts";
import { nodeWorkerScope } from "../../node-worker.ts";
import { packagedSurfaceHost } from "./bun-worker-skia.ts";

bindWasmHost(engineWasmHost);
serveWrenWorker(
  nodeWorkerScope<Exclude<Request, { type: "surface" }> | NativeSurfaceRequest, Response>(),
  packagedSurfaceHost,
);
