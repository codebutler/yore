// auth-store.ts — in-memory OSCAR auth cookies (auth → BOS handoff).
// Cookie carries the ephemeral guest identity minted at login so the
// BOS reconnect speaks as the same Buzz keypair.

import {
  mintGuestIdentity,
  serializeGuestIdentity,
  restoreGuestIdentity,
  type GuestIdentity,
} from "../guest-identity.ts";

export interface OscarCookie {
  screenName: string;
  created: number;
  /** Serialized guest identity (privHex + pubkey). */
  identity: ReturnType<typeof serializeGuestIdentity>;
}

const cookies = new Map<string, OscarCookie>();
const TTL_MS = 5 * 60_000;

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Mint a cookie + fresh guest identity for this screen name. */
export function mintCookie(screenName: string): { cookie: Uint8Array; identity: GuestIdentity } {
  const identity = mintGuestIdentity(screenName);
  const bytes = new Uint8Array(256);
  crypto.getRandomValues(bytes);
  const key = toHex(bytes);
  cookies.set(key, {
    screenName: identity.screenName,
    created: Date.now(),
    identity: serializeGuestIdentity(identity),
  });
  // Opportunistic GC
  for (const [k, v] of cookies) {
    if (Date.now() - v.created > TTL_MS) cookies.delete(k);
  }
  return { cookie: bytes, identity };
}

export function takeCookie(
  cookie: Uint8Array,
): { screenName: string; identity: GuestIdentity } | null {
  const key = toHex(cookie);
  const rec = cookies.get(key);
  if (!rec) return null;
  cookies.delete(key);
  if (Date.now() - rec.created > TTL_MS) return null;
  const identity = restoreGuestIdentity(rec.identity);
  if (!identity) return null;
  return { screenName: rec.screenName, identity };
}

export function resetCookiesForTests(): void {
  cookies.clear();
}
