// Where "files"-kind packages are kept (the FileStore dep files-install.ts
// consumes): the browser's Cache API here, a folder of the user's on Linux
// (shell/platforms/linux-app/package-folder.ts). Kept in its own module so files-install.js
// stays importable headless under `bun test` — the tests inject a fake
// store and never touch `caches`.
//
// `scope` maps to a CacheStorage cache name. For Butler's model packages
// those are WebLLM's OWN scopes (webllm/model, webllm/wasm,
// webllm/config): the installer stores each artifact under the exact URL
// WebLLM requests, so its cache-first loader (ArtifactCache: match →
// only fetch on a miss) hits every key and never goes to the network.

import type { FileStore as PackageFiles, FilesStoreKind } from "./files-install.ts";
import type { AdoptDisc, StageDisc } from "./staged-disc.ts";

export interface FileStore extends PackageFiles {
  /** What it is; the browser's cache when it does not say. Only packages made
   *  for that kind are offered (`isForStore`, status.ts). */
  readonly keeps?: FilesStoreKind;
  stageDisc?: StageDisc;
  adoptDisc?: AdoptDisc;
}

/** Why a host without a package file store refuses "files" packages. */
export const NO_FILE_STORE =
  "This desktop has no store for downloaded package files (the browser's Cache API).";

let bound: FileStore | null = null;

/** The host binds its store for "files" packages: the browser its Cache API
 *  (`shell/bootstrap-packages.ts`). The Linux apps bind a
 *  folder. The macOS desktop binds none and reports those packages as
 *  unavailable rather than reaching for a missing global. Returns the unbind. */
export function bindPackageFileStore(store: FileStore): () => void {
  bound = store;
  return () => {
    if (bound === store) bound = null;
  };
}

/** The bound store, or null when this host has none. */
export function packageFileStore(): FileStore | null {
  return bound;
}

/** The bound store; throws, naming the gap, when this host has none. */
export function requirePackageFileStore(): FileStore {
  if (!bound) throw new Error(NO_FILE_STORE);
  return bound;
}

export function cacheFileStore(): FileStore {
  return {
    async has(scope: string, key: string) {
      const cache = await caches.open(scope);
      return (await cache.match(key)) !== undefined;
    },
    async put(scope: string, key: string, blob: Blob) {
      const cache = await caches.open(scope);
      await cache.put(key, new Response(blob));
    },
    async read(scope: string, key: string) {
      const cache = await caches.open(scope);
      const resp = await cache.match(key);
      return resp ? await resp.blob() : null;
    },
    async delete(scope: string, key: string) {
      const cache = await caches.open(scope);
      return cache.delete(key);
    },
  };
}
