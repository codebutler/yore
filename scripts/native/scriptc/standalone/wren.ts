// A packaged Wrench app's Wren: the bindings source the build reduced to the
// modules its program reaches (the emitted wren-bindings.ts), and its VMs'
// worker. Both toolchains bind it: the Bun launcher over its bundled worker
// (bun-wren-worker.ts, which draws nothing), a ScriptC entry over its own.
import type { Worker } from "node:worker_threads";
import {
  bindGeneratedBindingsSource,
  type GeneratedBindingsSource,
} from "../../../../sdk/wren/generated-bindings-source.ts";
import { wrenWorkers } from "../../../../sdk/wren/worker-factory.ts";
import type { Request, Response } from "../../../../sdk/wren/worker-protocol.ts";
import { nodeWorker } from "../../node-worker.ts";

/** Binds the package's bindings source and its Wren workers; the returned
 *  function terminates every worker, then releases the source. */
export function bindPackagedWren(createWorker: () => Worker, source: GeneratedBindingsSource) {
  const releaseBindings = bindGeneratedBindingsSource(source);
  try {
    const stopWorkers = wrenWorkers.bind(() => {
      const raw = createWorker();
      return nodeWorker<Request, Response>(raw, (message, transfer) => {
        // worker_threads carries no OffscreenCanvas: a worker that draws (the
        // ScriptC one) draws on a command stream. The Bun build's worker
        // draws nothing; its init says so, and no surface is handed over.
        if (
          message.type === "surface" &&
          message.op === "attach" &&
          (message.target.type !== "drawing-command-stream" || message.kitModule)
        )
          throw new Error("Native Wren workers require a command-stream drawing target");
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
