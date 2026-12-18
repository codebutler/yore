import { wrenDrawingWorker } from "../../sdk/wren/drawing-worker-adapter.ts";
import { painterDrawingWorker } from "../../sdk/platform/drawing/painter-worker-adapter.ts";
/** Bun desktop/test host: the service workers, and the drawing workers on
 * CanvasKit. Literal entries stay in closures so a future scriptc
 * worker_threads implementation can use the same factory catalog. */
import type { DesktopWorkerFactories } from "../../shell/desktop-worker-factories.ts";
import { nativeServiceWorkerFactories } from "./service-worker-factories.ts";

export const nativeWorkerFactories: DesktopWorkerFactories = {
  ...nativeServiceWorkerFactories,
  wren: () =>
    wrenDrawingWorker(
      new Worker(new URL("../../sdk/wren/vm-worker.ts", import.meta.url), { type: "module" }),
    ),
  painter: () =>
    painterDrawingWorker(
      new Worker(new URL("../../sdk/platform/drawing/painter-worker-entry.ts", import.meta.url), {
        type: "module",
      }),
    ),
};
