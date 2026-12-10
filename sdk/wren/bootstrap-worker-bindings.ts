// Worker bootstrap module for apps declaring `manifest.workerWren: true` (#2703).
// Dynamically imported by `app-worker.ts` via the URL registered on main so
// `sdk/system` never statically imports `sdk/wren` and non-Wren apps never load
// the generated descriptor catalog or Wren VM worker factory.

import { fullGeneratedBindings } from "./full-generated-bindings.ts";
import {
  bindGeneratedBindingsSource,
  hasGeneratedBindingsSource,
} from "./generated-bindings-source.ts";
import { wrenDrawingWorker } from "./drawing-worker-adapter.ts";
import { wrenWorkers } from "./worker-factory.ts";

export function bootstrap(
  createWorker: (url: string | URL) => Worker = (url) => new Worker(url, { type: "module" }),
): () => Promise<void> {
  const releaseBindings = hasGeneratedBindingsSource()
    ? () => {}
    : bindGeneratedBindingsSource(fullGeneratedBindings);
  const releaseWrenWorkers = wrenWorkers.canBind()
    ? wrenWorkers.bind(() =>
        wrenDrawingWorker(createWorker(new URL("./vm-worker.ts", import.meta.url))),
      )
    : () => Promise.resolve();
  return async () => {
    releaseBindings();
    await releaseWrenWorkers();
  };
}
