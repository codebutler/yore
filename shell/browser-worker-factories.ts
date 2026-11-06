import { createBrowserModuleWorker } from "../sdk/platform/browser-module-worker.ts";
import { webWorker } from "../sdk/platform/web-worker.ts";
import type { DesktopWorkerFactories } from "./desktop-worker-factories.ts";

export const browserWorkerFactories: DesktopWorkerFactories = {
  wren: () =>
    webWorker(createBrowserModuleWorker(new URL("../sdk/wren/vm-worker.ts", import.meta.url))),
  painter: () =>
    webWorker(
      createBrowserModuleWorker(
        new URL("../sdk/platform/drawing/painter-worker-entry.ts", import.meta.url),
      ),
    ),
};
