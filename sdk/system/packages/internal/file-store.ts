// Browser Cache API backend for "files"-kind packages (the FileStore dep
// files-install.js consumes). Kept in its own module so files-install.js
// stays importable headless under `bun test` — the tests inject a fake
// store and never touch `caches`.
//
// `scope` maps to a CacheStorage cache name. For Butler's model packages
// those are WebLLM's OWN scopes (webllm/model, webllm/wasm,
// webllm/config): the installer stores each artifact under the exact URL
// WebLLM requests, so its cache-first loader (ArtifactCache: match →
// only fetch on a miss) hits every key and never goes to the network.

/** Matches the `FileStore` JSDoc typedef in ./files-install.ts. */
export interface FileStore {
  has: (scope: string, key: string) => Promise<boolean>;
  put: (scope: string, key: string, blob: Blob) => Promise<void>;
  read: (scope: string, key: string) => Promise<Blob | null>;
  delete: (scope: string, key: string) => Promise<boolean>;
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
