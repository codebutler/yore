import { Worker } from "node:worker_threads";
import { nodeWorker } from "../../node-worker.ts";
import { editorBidiWorkers } from "../../../../sdk/gui/internal/editor-worker-factories.ts";

/** Plain toolkit text controls request the shared editor's real bidi service. */
export function bindSingleAppWorkers(): () => Promise<void> {
  return editorBidiWorkers.bind(() =>
    nodeWorker(new Worker(new URL("../standalone/bidi-worker.ts", import.meta.url))),
  );
}
