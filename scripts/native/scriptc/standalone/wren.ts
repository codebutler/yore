import type { Worker } from "node:worker_threads";
import { fullGeneratedBindings } from "../../../../sdk/wren/full-generated-bindings.ts";
import { bindGeneratedBindingsSource } from "../../../../sdk/wren/generated-bindings-source.ts";
import { wrenWorkers } from "../../../../sdk/wren/worker-factory.ts";
import type { Request, Response } from "../../../../sdk/wren/worker-protocol.ts";
import { nodeWorker } from "../../node-worker.ts";

export function bindPackagedWren(createWorker: () => Worker) {
  const releaseBindings = bindGeneratedBindingsSource(fullGeneratedBindings);
  try {
    const stopWorkers = wrenWorkers.bind(() => {
      const raw = createWorker();
      return nodeWorker<Request, Response>(raw, (message, transfer) => {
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
