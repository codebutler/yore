// The desktop's service workers as Bun module workers: the ones every desktop
// has (system-worker-factories.ts) and the worker an app's own code runs in.
// The drawing workers
// (Wren, painter) are the host's choice: the Bun desktop draws with
// CanvasKit (worker-factories.ts), the iOS desktop with its own Skia
// (desktop-ios.ts). Literal entries stay in closures so a compiled build
// finds each worker module (compiled-resource-paths.mjs).
import { webWorker } from "../../sdk/platform/web-worker.ts";
import type { DesktopWorkerFactories } from "../../shell/desktop-worker-factories.ts";
import { nativeSystemWorkerFactories } from "./system-worker-factories.ts";

export const nativeServiceWorkerFactories: Omit<DesktopWorkerFactories, "wren" | "painter"> = {
  ...nativeSystemWorkerFactories,
  app: () =>
    webWorker(
      new Worker(new URL("../../sdk/system/apps/internal/worker/app-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
};
