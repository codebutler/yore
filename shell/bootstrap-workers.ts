import { browserWorkerHost } from "../sdk/platform/browser-worker-host.ts";
import { bindWorkerHost } from "../sdk/platform/worker-host.ts";

export const releaseBrowserWorkers = bindWorkerHost(browserWorkerHost);
