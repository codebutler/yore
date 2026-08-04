// prefix-cache.ts — TTL-bound `keyed-LAN /64 prefix → full pubkey` cache.
//
// The keyed LAN block embeds only 40 bits of the pubkey (see yore6-addr.ts),
// so a /64 prefix alone cannot select a peer: two keys sharing their first 40
// bits derive the identical prefix. Routing therefore carries the FULL
// DNS-selected key: whenever something resolves a `<host>-<fullkey>` name (the
// proxy DNS resolver) or a peer announces itself (the net-fs lobby hello),
// the prefix → fullkey mapping is seeded here, and the keyed-LAN divert
// (lan-divert.ts) routes on it. Entries expire so a renumbered/rotated key
// can't be routed to forever.
//
// Pure leaf: no DOM, no storage. Bun-tested (prefix-cache.test.ts).

/** Default entry lifetime. Refreshed on every seed (hellos re-seed each heartbeat). */
export const PREFIX_CACHE_TTL_MS = 10 * 60 * 1000;

/** Canonical cache key for a keyed-LAN /64: first 8 address bytes as hex. */
export function prefixKey(addrOrPrefix: Uint8Array): string {
  let out = "";
  for (let i = 0; i < 8; i++) out += (addrOrPrefix[i] ?? 0).toString(16).padStart(2, "0");
  return out;
}

export interface PrefixCache {
  /** Record `prefix → fullkey` (refreshes the TTL). */
  seed(prefixBytes: Uint8Array, fullKeyHex: string): void;
  /** The cached full key for this prefix, or null (missing / expired). */
  get(prefixBytes: Uint8Array): string | null;
  /** Drop one entry (e.g. after a verification mismatch). */
  drop(prefixBytes: Uint8Array): void;
  clear(): void;
  size(): number;
}

export function createPrefixCache(opts: { ttlMs?: number; now?: () => number } = {}): PrefixCache {
  const ttl = opts.ttlMs ?? PREFIX_CACHE_TTL_MS;
  const now = opts.now ?? Date.now;
  const map = new Map<string, { key: string; expiresAt: number }>();
  return {
    seed(prefixBytes, fullKeyHex) {
      map.set(prefixKey(prefixBytes), { key: fullKeyHex.toLowerCase(), expiresAt: now() + ttl });
    },
    get(prefixBytes) {
      const k = prefixKey(prefixBytes);
      const e = map.get(k);
      if (!e) return null;
      if (e.expiresAt <= now()) {
        map.delete(k);
        return null;
      }
      return e.key;
    },
    drop(prefixBytes) {
      map.delete(prefixKey(prefixBytes));
    },
    clear() {
      map.clear();
    },
    size() {
      return map.size;
    },
  };
}

// The shared live instance every seeder/consumer uses (DNS resolutions,
// lobby hellos → lan-divert). Module-level by design: a cross-app service
// registry that outlives any one app, like mail's preview-renderers.
export const lanPrefixCache: PrefixCache = createPrefixCache();
