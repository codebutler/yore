// A packaged Wrench app's Wren: the bindings source the build reduced to the
// modules its program reaches (the emitted wren-bindings.ts), and its VMs'
// worker. Both toolchains bind it: the Bun launcher over its bundled worker,
// a ScriptC entry over its own.
import type { Worker } from "node:worker_threads";
import {
  bindGeneratedBindingsSource,
  type GeneratedBindingsSource,
} from "../../../../sdk/wren/generated-bindings-source.ts";
import { wrenWorkers } from "../../../../sdk/wren/worker-factory.ts";
import type { Request, Response } from "../../../../sdk/wren/worker-protocol.ts";
import { nodeWorker } from "../../node-worker.ts";

/** What a packaged program that paints a Canvas from Wren is told: its
 *  worker has no drawing surface this round. */
export const WREN_DRAWING_UNAVAILABLE = "Wren drawing is not available in a standalone app";

/** Binds the package's bindings source and its Wren workers; the returned
 *  function terminates every worker, then releases the source. */
export function bindPackagedWren(createWorker: () => Worker, source: GeneratedBindingsSource) {
  const releaseBindings = bindGeneratedBindingsSource(source);
  try {
    const stopWorkers = wrenWorkers.bind(() => {
      const raw = createWorker();
      return nodeWorker<Request, Response>(raw, (message, transfer) => {
        // A Canvas handing its surface over: refused here, where the page
        // asks, so the canvas says why instead of staying blank.
        if (message.type === "surface" && message.op === "attach")
          throw new Error(WREN_DRAWING_UNAVAILABLE);
        raw.postMessage(message, [...transfer]);
      });
    });
    return async () => {
      try {
        await stopWorkers();
      } finally {
        releaseBindings();
      }
    };
  } catch (error) {
    releaseBindings();
    throw error;
  }
}
