// Persistent cache bootstrap for BoxedWine's WASM JIT.
//
// The generated JIT glue reads Module.wasmJitCache synchronously and writes
// newly compiled blocks through Module.wasmJitDb. Hydrate both before loading
// boxedwine.js so a later Wine launch can reuse the previous launch's blocks.
(function (root) {
  "use strict";

  function addBlock(module, key, value) {
    if (typeof key !== "string" || !key.startsWith("v5-") || value == null) return false;
    const binary = value instanceof Uint8Array ? value : new Uint8Array(value);
    const parts = key.split("-");
    if (parts.length !== 3) return false;

    module.wasmJitCache.set(key, binary);
    module.wasmJitCacheEips.add(parts[1]);
    let hashes = module.wasmJitCacheEipHashes.get(parts[1]);
    if (!hashes) {
      hashes = [];
      module.wasmJitCacheEipHashes.set(parts[1], hashes);
    }
    if (hashes.length < 4 && !hashes.includes(parts[2])) hashes.push(parts[2]);
    return true;
  }

  function prepare(module) {
    module.wasmJitCache = new Map();
    module.wasmJitCacheEips = new Set();
    module.wasmJitCacheEipHashes = new Map();
  }

  async function open(module, options) {
    prepare(module);
    const indexedDB = options && options.indexedDB;
    const name = options && options.name;
    if (!indexedDB || !name) return { available: false, blocks: 0 };

    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      let request;
      try {
        request = indexedDB.open(name, 1);
      } catch (_) {
        finish({ available: false, blocks: 0 });
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("blocks")) db.createObjectStore("blocks");
      };
      request.onerror = () => finish({ available: false, blocks: 0 });
      request.onblocked = () => finish({ available: false, blocks: 0 });
      request.onsuccess = () => {
        const db = request.result;
        module.wasmJitDb = db;
        let blocks = 0;
        try {
          const tx = db.transaction("blocks", "readonly");
          const cursor = tx.objectStore("blocks").openCursor();
          cursor.onsuccess = () => {
            const row = cursor.result;
            if (!row) return;
            if (addBlock(module, row.key, row.value)) blocks++;
            row.continue();
          };
          cursor.onerror = () => finish({ available: true, blocks });
          tx.oncomplete = () => finish({ available: true, blocks });
          tx.onerror = () => finish({ available: true, blocks });
          tx.onabort = () => finish({ available: true, blocks });
        } catch (_) {
          finish({ available: true, blocks });
        }
      };
    });
  }

  root.BoxedWineJitCache = { addBlock, prepare, open };
})(globalThis);
