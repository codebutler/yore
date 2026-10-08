import type { WorkerHost } from "../worker-host.ts";

/** Bun loads the same relative module URLs directly from the checkout. */
export const nativeWorkerHost: WorkerHost = {
  createModuleWorker: (url) => new Worker(url, { type: "module" }),
};
