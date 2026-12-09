// A Bun-built packaged app's Wren worker (build-app.ts bundles it as
// wren-worker.mjs and compiles it into the executable): YoreOS's worker composition
// (sdk/wren/vm-worker.ts; keep the two in step) on Bun's own WebAssembly and
// worker_threads, with neither the debugger (a packaged app only runs) nor a
// drawing surface. The worker's init says it draws nothing, so the page's
// drawing thread refuses a Wren Paint handler as the program wires it: a
// Wren runtime error, on the program's Run-time error sheet.
import { engineWasmHost } from "../../../../sdk/platform/engine-wasm.ts";
import { bindWasmHost } from "../../../../sdk/platform/wasm.ts";
import type { SurfaceMessage } from "../../../../sdk/platform/drawing/surface-host-contract.ts";
import { serveWrenWorker } from "../../../../sdk/wren/vm-worker-runtime.ts";
import type { Request, Response } from "../../../../sdk/wren/worker-protocol.ts";
import { nodeWorkerScope } from "../../node-worker.ts";

bindWasmHost(engineWasmHost);
serveWrenWorker(
  nodeWorkerScope<Exclude<Request, { type: "surface" }> | SurfaceMessage, Response>(),
  { unavailable: "Wren drawing is not available in a standalone app" },
);
