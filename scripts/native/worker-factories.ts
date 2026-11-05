/** Bun desktop/test host. Literal entries stay in closures so a future
 * scriptc worker_threads implementation can use the same factory catalog. */
import { webWorker } from "../../sdk/platform/web-worker.ts";
import type { DesktopWorkerFactories } from "../../shell/desktop-worker-factories.ts";

export const nativeWorkerFactories: DesktopWorkerFactories = {
  wren: () =>
    webWorker(
      new Worker(new URL("../../sdk/wren/vm-worker.ts", import.meta.url), { type: "module" }),
    ),
  painter: () =>
    webWorker(
      new Worker(new URL("../../sdk/platform/drawing/painter-worker-entry.ts", import.meta.url), {
        type: "module",
      }),
    ),
};
