// What pdf.js needs of an engine that older ones lack, installed in each realm
// that loads it (the page, and the raster worker — a worker has its own Map).

// The TC39 "upsert" proposal method isn't in our configured lib target yet.
declare global {
  interface Map<K, V> {
    getOrInsertComputed(key: K, callback: (key: K) => V): V;
  }
}

/** pdf.js 5.x calls Map.prototype.getOrInsertComputed (the TC39 "upsert"
 *  proposal) on its render-intent cache, with no fallback; only very recent
 *  engines ship it, so a spec-minimal shim keeps older ones rendering. */
export function installPdfjsShims(): void {
  if (typeof Map.prototype.getOrInsertComputed === "function") return;
  Object.defineProperty(Map.prototype, "getOrInsertComputed", {
    value(this: Map<unknown, unknown>, key: unknown, callback: (key: unknown) => unknown) {
      if (this.has(key)) return this.get(key);
      const value = callback(key);
      this.set(key, value);
      return value;
    },
    writable: true,
    configurable: true,
  });
}
