import { bindMeshHost } from "../sdk/gui/internal/mesh-host.ts";
import { createMeshHost } from "../sdk/platform/renderer/mesh-host.ts";
import { bindDesktopWorkerFactories } from "./desktop-worker-factories.ts";
import { browserWorkerFactories } from "./browser-worker-factories.ts";
import { browserWorkerHost } from "../sdk/platform/browser-worker-host.ts";
import { bindWorkerHost } from "../sdk/platform/worker-host.ts";
import { bindModuleWorkerFactory } from "../sdk/platform/make-worker.ts";
import {
  createBrowserModuleWorker,
  shouldUseBlobModuleWorkerShim,
} from "../sdk/platform/browser-module-worker.ts";
import { bindModuleWorkerBlobBoot } from "../sdk/platform/module-worker-boot.ts";

const releaseTypedWorkers = bindDesktopWorkerFactories(browserWorkerFactories);
const releaseModuleWorkerFactory = bindModuleWorkerFactory(createBrowserModuleWorker);
const releaseDesktopWorkers = bindWorkerHost(browserWorkerHost);
const releaseMeshHost = bindMeshHost(createMeshHost);
// An app worker starts its own module workers the way the page does.
const releaseModuleWorkerBoot = bindModuleWorkerBlobBoot(() => shouldUseBlobModuleWorkerShim());
export async function releaseBrowserWorkers(): Promise<void> {
  const results = await Promise.allSettled([
    releaseDesktopWorkers(),
    releaseTypedWorkers(),
    releaseModuleWorkerFactory(),
  ]);
  releaseMeshHost();
  releaseModuleWorkerBoot();
  const failures = results.filter((result) => result.status === "rejected");
  if (failures.length)
    throw new AggregateError(
      failures.map((result) => result.reason as unknown),
      "Browser worker teardown failed",
    );
}
