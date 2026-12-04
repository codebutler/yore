// A Bun-built packaged app's Wren worker (build-app.ts bundles it as
// Resources/app/wren-worker.mjs): YoreOS's worker composition
// (sdk/wren/vm-worker.ts) on Bun's own WebAssembly and worker_threads, with
// neither the debugger (a packaged app only runs) nor a drawing surface
// (wren.ts refuses a Canvas's surface on the page, and this round has no
// native Skia in the worker).
import { engineWasmHost } from "../../../../sdk/platform/engine-wasm.ts";
import { bindWasmHost } from "../../../../sdk/platform/wasm.ts";
import type {
  SurfaceHost,
  SurfaceHostEvents,
  SurfaceMessage,
} from "../../../../sdk/platform/drawing/surface-host-contract.ts";
import { serveWrenWorker } from "../../../../sdk/wren/vm-worker-runtime.ts";
import type { Request, Response } from "../../../../sdk/wren/worker-protocol.ts";
import { nodeWorkerScope } from "../../node-worker.ts";

/** No surface is ever drawn here: a request that reaches the worker anyway
 *  says why it was not. */
function noDrawing(events: SurfaceHostEvents): SurfaceHost<SurfaceMessage> {
  return {
    handle(request) {
      if (request.op === "attach")
        events.failed("Wren drawing is not available in a standalone app");
    },
    ready: () => Promise.resolve(),
    flush: () => Promise.resolve([]),
  };
}

bindWasmHost(engineWasmHost);
serveWrenWorker(
  nodeWorkerScope<Exclude<Request, { type: "surface" }> | SurfaceMessage, Response>(),
  noDrawing,
);
