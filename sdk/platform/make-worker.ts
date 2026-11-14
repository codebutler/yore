// Module-worker creation shared by browser, native and headless services.
// The browser host installs its service-worker loading workaround at startup.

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

export function bindModuleWorkerFactory(factory: ModuleWorkerFactory): () => void {
  if (selectedFactory) throw new Error("Module worker factory is already bound");
  selectedFactory = factory;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (selectedFactory === factory) selectedFactory = null;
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

export function createModuleWorker(url: string | URL): ModuleWorker {
  return selectedFactory ? selectedFactory(url) : new Worker(url, { type: "module" });
}
