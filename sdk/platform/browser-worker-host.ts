import { createBrowserModuleWorker } from "./browser-module-worker.ts";
import type { WorkerHost } from "./worker-host.ts";

/** Preserve the service-worker-controlled page's module loading path. */
export const browserWorkerHost: WorkerHost = { createModuleWorker: createBrowserModuleWorker };
