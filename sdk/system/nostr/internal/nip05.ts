// sdk/system/nostr/internal/nip05.ts — NIP-05 verification via SW media-proxy (COEP-safe).
// Public Blossom/well-known hosts rarely stamp CORP; the proxy does.

import { mediaProxyUrl } from "./media-url.ts";
import { isMockNostrEnabled } from "./mock.ts";

const NIP05_RE = /^(?:([\w.+-]+)@)?([\w_-]+(?:\.[\w_-]+)+)$/;

/** A NIP-05 address split in two. */
export interface Nip05Address {
  /** The name before the "@" ("_" for a bare domain). */
  readonly name: string;
  /** The domain. */
  readonly domain: string;
}

/**
 * A NIP-05 address ("ada@example.com", or a bare domain) split into its name and domain, or null when it is not one.
 *
 * @example
 * ```wren
 * import "system/nostr" for Nostr
 * System.print(Nostr.parseNip05("ada@example.com").domain) //> example.com
 * ```
 */
export function parseNip05(fullname: string): Nip05Address | null {
  const m = String(fullname || "")
    .trim()
    .match(NIP05_RE);
  if (!m) return null;
  const name = m[1],
    domain = m[2];
  if (!domain) return null;
  return { name: name || "_", domain };
}

/** Whether a NIP-05 address checked out. */
export type Nip05Status = "unknown" | "verified" | "failed";

const cache = new Map<string, { status: Nip05Status; at: number }>();
const TTL_MS = 10 * 60 * 1000;

function cacheKey(pubkey: string, nip05: string): string {
  return pubkey.toLowerCase() + "|" + nip05.toLowerCase();
}

/** Clear verification cache (tests). */
export function clearNip05Cache(): void {
  cache.clear();
}

/**
 * Whether the NIP-05 address `nip05` names `pubkey`, checked at `https://<domain>/.well-known/nostr.json`.
 *
 * On the in-memory network (?mocknostr=1) any well-formed address is
 * verified.
 */
export async function verifyNip05(pubkey: string, nip05: string): Promise<Nip05Status> {
  const parsed = parseNip05(nip05);
  if (!parsed || !/^[0-9a-f]{64}$/i.test(pubkey)) return "failed";
  const key = cacheKey(pubkey, nip05);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.status;

  if (isMockNostrEnabled()) {
    const status: Nip05Status = "verified";
    cache.set(key, { status, at: Date.now() });
    return status;
  }

  try {
    const upstream = `https://${parsed.domain}/.well-known/nostr.json?name=${encodeURIComponent(parsed.name)}`;
    const res = await fetch(mediaProxyUrl(upstream), { redirect: "follow" });
    if (!res.ok) {
      cache.set(key, { status: "failed", at: Date.now() });
      return "failed";
    }
    const json = (await res.json()) as { names?: Record<string, string> };
    const resolved = json?.names?.[parsed.name];
    const status: Nip05Status =
      typeof resolved === "string" && resolved.toLowerCase() === pubkey.toLowerCase()
        ? "verified"
        : "failed";
    cache.set(key, { status, at: Date.now() });
    return status;
  } catch {
    cache.set(key, { status: "failed", at: Date.now() });
    return "failed";
  }
}
