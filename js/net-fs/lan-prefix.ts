// lan-prefix.ts — resolve a keyed-LAN /64 prefix back to a peer pubkey by
// scanning a roster (plan L7's `resolvePeerByLanPrefix` seam, pure core).
//
// The 40-bit key hint embedded in a keyed-LAN address cannot disambiguate two
// keys sharing their first 40 bits (both derive the identical /64), so a
// roster scan that finds 2+ candidates with no DNS-selected cache entry MUST
// fail closed (a connection failure, never an arbitrary pick — see the plan's
// Address plan section). Pure leaf: imports only yore6-addr; bun-tested.
// The live wrapper over the lobby roster is in guest-connect.ts.

import { toLanPrefix, IDENTITY_NET_FS } from "../vnet/yore6-addr.ts";

export type PrefixResolution = { pubkey: string } | { ambiguous: true } | null;

/**
 * Scan `pubkeys` (32-hex net-fs keys) for ones whose keyed-LAN /64 equals
 * `prefixBytes` (first 8 bytes compared). Exactly one match → that key;
 * 2+ → `{ ambiguous: true }` (fail closed); none → null. Malformed keys are
 * skipped.
 */
export function resolveByLanPrefixIn(
  pubkeys: Iterable<string>,
  prefixBytes: Uint8Array,
): PrefixResolution {
  let found: string | null = null;
  const seen = new Set<string>();
  for (const pk of pubkeys) {
    if (seen.has(pk)) continue;
    seen.add(pk);
    let prefix: Uint8Array;
    try {
      prefix = toLanPrefix(IDENTITY_NET_FS, pk).bytes;
    } catch {
      continue; // malformed roster key
    }
    let match = true;
    for (let i = 0; i < 8; i++) {
      if (prefix[i] !== prefixBytes[i]) {
        match = false;
        break;
      }
    }
    if (!match) continue;
    if (found !== null && found !== pk) return { ambiguous: true };
    found = pk;
  }
  return found ? { pubkey: found } : null;
}
