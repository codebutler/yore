// apps/atlas/tiger/promise-lru.ts
// A cache of promised values, most recently used last, bounded by count and
// by bytes. A value's bytes are known once it resolves, and are counted
// from then; the newest entry always stays. A rejected read is forgotten
// (unless a newer read of the key replaced it), so the next ask reads again.
// Headless.

import { must } from "../must.ts";

export interface PromiseLru<K, V> {
  /** The cached promise for `key`, or `make()`'s, kept. */
  get(key: K, make: () => Promise<V>): Promise<V>;
  /** Whether `key` is held (its use order unchanged). */
  has(key: K): boolean;
  /** Entries and resolved bytes held (tests, debug). */
  readonly stats: { entries: number; bytes: number };
}

export function promiseLru<K, V>(o: {
  count: number;
  bytes: number;
  sizeOf: (v: V) => number;
}): PromiseLru<K, V> {
  const cache = new Map<K, { p: Promise<V>; bytes: number }>();
  let held = 0;
  const drop = (k: K) => {
    const e = cache.get(k);
    if (!e) return;
    cache.delete(k);
    held -= e.bytes;
  };
  const trim = () => {
    while (cache.size > 1 && (cache.size > o.count || held > o.bytes))
      drop(must(cache.keys().next().value, "cache key"));
  };
  return {
    get(key, make) {
      const have = cache.get(key);
      if (have) {
        cache.delete(key);
        cache.set(key, have);
        return have.p;
      }
      const entry = { p: make(), bytes: 0 };
      cache.set(key, entry);
      entry.p.then(
        (v) => {
          if (cache.get(key) !== entry) return;
          entry.bytes = o.sizeOf(v);
          held += entry.bytes;
          trim();
        },
        () => {
          if (cache.get(key) === entry) drop(key);
        },
      );
      trim();
      return entry.p;
    },
    has(key) {
      return cache.has(key);
    },
    get stats() {
      return { entries: cache.size, bytes: held };
    },
  };
}
