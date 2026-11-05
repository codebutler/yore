import { bindDesktopWorkerFactories } from "./desktop-worker-factories.ts";
import { browserWorkerFactories } from "./browser-worker-factories.ts";
import { browserWorkerHost } from "../sdk/platform/browser-worker-host.ts";
import { bindWorkerHost } from "../sdk/platform/worker-host.ts";
import { bindModuleWorkerFactory } from "../sdk/platform/make-worker.ts";
import { createBrowserModuleWorker } from "../sdk/platform/browser-module-worker.ts";

const releaseTypedWorkers = bindDesktopWorkerFactories(browserWorkerFactories);
const releaseModuleWorkerFactory = bindModuleWorkerFactory(createBrowserModuleWorker);
const releaseDesktopWorkers = bindWorkerHost(browserWorkerHost);
export async function releaseBrowserWorkers(): Promise<void> {
  const results = await Promise.allSettled([releaseDesktopWorkers(), releaseTypedWorkers()]);
  releaseModuleWorkerFactory();
  const failures = results.filter((result) => result.status === "rejected");
  if (failures.length)
    throw new AggregateError(
      failures.map((result) => result.reason),
      "Browser worker teardown failed",
    );
}
