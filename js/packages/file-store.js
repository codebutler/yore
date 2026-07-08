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

/** @returns {import('./files-install.js').FileStore} */
export function cacheFileStore() {
  return {
    async has(scope, key) {
      const cache = await caches.open(scope);
      return (await cache.match(key)) !== undefined;
    },
    async put(scope, key, blob) {
      const cache = await caches.open(scope);
      await cache.put(key, new Response(blob));
    },
    async read(scope, key) {
      const cache = await caches.open(scope);
      const resp = await cache.match(key);
      return resp ? await resp.blob() : null;
    },
    async delete(scope, key) {
      const cache = await caches.open(scope);
      return cache.delete(key);
    },
  };
}
