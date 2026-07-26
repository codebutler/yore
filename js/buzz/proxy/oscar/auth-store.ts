// auth-store.ts — in-memory OSCAR auth cookies (auth → BOS handoff).

export interface OscarCookie {
  screenName: string;
  created: number;
  /** Host Buzz identity is always the signer; screenName is cosmetic. */
}

const cookies = new Map<string, OscarCookie>();
const TTL_MS = 5 * 60_000;

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function mintCookie(screenName: string): Uint8Array {
  const bytes = new Uint8Array(256);
  crypto.getRandomValues(bytes);
  const key = toHex(bytes);
  cookies.set(key, { screenName, created: Date.now() });
  // Opportunistic GC
  for (const [k, v] of cookies) {
    if (Date.now() - v.created > TTL_MS) cookies.delete(k);
  }
  return bytes;
}

export function takeCookie(cookie: Uint8Array): OscarCookie | null {
  const key = toHex(cookie);
  const rec = cookies.get(key);
  if (!rec) return null;
  cookies.delete(key);
  if (Date.now() - rec.created > TTL_MS) return null;
  return rec;
}

export function resetCookiesForTests(): void {
  cookies.clear();
}
