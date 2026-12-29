// Module-worker creation shared by browser, native and headless services.
// The browser host installs its service-worker loading workaround at startup.
import { bindRendererWebWorkers } from "./renderer/renderer-worker-web-bindings.ts";

/** Hosts may report asynchronous termination; browser workers return immediately. */
export type ModuleWorker = Omit<Worker, "terminate"> & {
  terminate(): void | Promise<void>;
};

export type ModuleWorkerFactory = (url: string | URL) => ModuleWorker;

let selectedFactory: ModuleWorkerFactory | null = null;

/** A page binds its worker loader at bootstrap. Native and isolated worker
 * runtimes leave it unbound and can run small raster jobs in-process. */
export function hasModuleWorkerFactory(): boolean {
  return selectedFactory !== null;
}

export function bindModuleWorkerFactory(factory: ModuleWorkerFactory): () => Promise<void> {
  if (selectedFactory) throw new Error("Module worker factory is already bound");
  const releaseRendererWorkers = bindRendererWebWorkers(factory);
  selectedFactory = factory;
  let released: Promise<void> | null = null;
  return () => {
    if (released) return released;
    released = releaseRendererWorkers().then(() => {
      if (selectedFactory === factory) selectedFactory = null;
    });
    return released;
  };
}

/** Terminates `worker`; settles once its thread has exited. A browser frees a
 * terminated worker at once. Bun (whose Worker has a `threadId`) tears one
 * down after `terminate()` returns and fires "close" when it is done. */
export function terminateWorker(worker: Worker): Promise<void> {
  const exited =
    "threadId" in worker
      ? new Promise<void>((resolve) => {
          worker.addEventListener(
            "close",
            () => {
              resolve();
            },
            { once: true },
          );
        })
      : Promise.resolve();
  worker.terminate();
  return exited;
}

/** The address of a module a running worker imports: a host's own way of doing
 * something, which it names to the worker. A build that carries every worker's
 * program carries this module beside them. */
export function workerModule(url: URL): string {
  return url.href;
}

export function createModuleWorker(url: string | URL): ModuleWorker {
  return selectedFactory ? selectedFactory(url) : new Worker(url, { type: "module" });
}
