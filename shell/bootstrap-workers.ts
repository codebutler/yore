import { browserWorkerHost } from "../sdk/platform/browser-worker-host.ts";
import { bindWorkerHost } from "../sdk/platform/worker-host.ts";
import { bindModuleWorkerFactory } from "../sdk/platform/make-worker.ts";
import { createBrowserModuleWorker } from "../sdk/platform/browser-module-worker.ts";

const releaseModuleWorkerFactory = bindModuleWorkerFactory(createBrowserModuleWorker);
const releaseDesktopWorkers = bindWorkerHost(browserWorkerHost);
export async function releaseBrowserWorkers(): Promise<void> {
  try {
    await releaseDesktopWorkers();
  } finally {
    releaseModuleWorkerFactory();
  }
}
