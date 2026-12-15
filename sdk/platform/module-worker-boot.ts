// Whether the module workers an app worker starts must boot through a Blob
// module that imports their script (browser-module-worker.ts: a
// service-worker-controlled Chromium page). The browser host binds its test
// at startup; a host that starts module workers from their URL binds nothing.
// Kept apart from browser-module-worker.ts so the app worker client, which
// every host runs, never reaches the browser's Navigator and Worker.

let blobBoot: (() => boolean) | null = null;

/** The browser host owns the binding for the page's life. */
export function bindModuleWorkerBlobBoot(test: () => boolean): () => void {
  if (blobBoot) throw new Error("Module worker boot is already bound");
  blobBoot = test;
  return () => {
    if (blobBoot === test) blobBoot = null;
  };
}

/** Whether this host's module workers boot through a Blob module: false
 *  unless a host that needs it has said so. */
export function moduleWorkersBootThroughBlob(): boolean {
  return blobBoot?.() ?? false;
}
