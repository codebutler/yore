/** The browser uses NDK's Dexie cache. A native host can provide a compatible
 * cache without making the shared Nostr service depend on SQLite or Bun. */
let nativeCache: unknown = null;

export function bindNativeNostrCache(cache: unknown): () => void {
  const previous = nativeCache;
  nativeCache = cache;
  return () => {
    if (nativeCache === cache) nativeCache = previous;
  };
}

export function nativeNostrCache(): unknown {
  return nativeCache;
}
