// A Bun-built packaged desktop's app worker (build-app.ts's `appWorkerEntry`
// bundles it as the entry of sdk/system/apps/internal/worker/app-worker.ts,
// so the URL the desktop starts its app workers by names it): the same app
// worker, with every app entry the desktop's manifests name compiled into its
// bundle (app-worker-entries.ts). An executable runs no code from disk, so the
// entry a URL names is looked up by its path under the packaged resource root,
// where the bundled manifest's `new URL("./index.ts", import.meta.url)` points
// (compiled-resource-paths.mjs).
import { bindAppEntryLoader } from "../../../../sdk/system/apps/internal/worker/app-entry-loader.ts";
import { modulePath } from "./painter-program-path.ts";

/** The packaged resource root every entry's prelude installs. */
function resourceRoot(): string {
  const root: unknown = Reflect.get(globalThis, Symbol.for("yore.packaged.resources"));
  if (typeof root !== "string") throw new Error("The packaged resource root is not installed");
  return root;
}

/** Binds the app worker's entry loader over `entries`: each app entry module
 *  the desktop can run in a worker, by its repo-relative path. A URL it does
 *  not carry rejects by name. */
export function servePackagedAppEntries(
  entries: Readonly<Record<string, () => Promise<unknown>>>,
): () => void {
  // Looked up in a Map: a path an object answers by inheritance
  // (`constructor`) is no entry.
  const compiled = new Map(Object.entries(entries));
  const root = resourceRoot();
  return bindAppEntryLoader((url) => {
    const target = new URL(url).href;
    const load = target.startsWith(root)
      ? compiled.get(modulePath(target.slice(root.length)))
      : undefined;
    if (!load)
      return Promise.reject(new Error(`The app entry ${target} is not compiled into this app`));
    return load();
  });
}
