// sdk/system/nostr/internal/relays.ts — bootstrap relay + Blossom defaults (standard Nostr,
// not a pc-specific pool). Users' kind 10002 / 10063 override when known.

import { systemPreference } from "../../../platform/system-preferences.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

/** Public relays NDK connects to until NIP-65 outbox takes over. */
export const DEFAULT_RELAYS: readonly string[] = [
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://relay.nostr.band",
  "wss://relay.primal.net",
];

/** Public Blossom hosts for BUD-02 upload (swappable in settings later). */
export const DEFAULT_BLOSSOM_SERVERS: readonly string[] = [
  "https://cdn.satellite.earth",
  "https://blossom.primal.net",
];

const RELAY_PREF_KEY = systemPreference("yore.nostr.relays");

/** The relays the user's account reads and publishes through (Chirp also publishes them as a kind-10002 list). */
export function userRelays(): string[] {
  try {
    const raw = readLocalStorage(RELAY_PREF_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((x) => typeof x === "string") && parsed.length) {
        return parsed;
      }
    }
  } catch {
    /* defaults */
  }
  return [...DEFAULT_RELAYS];
}

/** Sets the relays the user's account reads and publishes through (the defaults when empty). */
export function setUserRelays(urls: string[]): void {
  const cleaned = urls.map((u) => (u || "").trim()).filter(Boolean);
  writeLocalStorage(RELAY_PREF_KEY, JSON.stringify(cleaned.length ? cleaned : [...DEFAULT_RELAYS]));
}

/**
 * A relay address as typed, made usable: a bare host gets `wss://`; null when it is not a ws(s):// URL.
 *
 * @example
 * ```wren
 * import "system/nostr" for Nostr
 * System.print(Nostr.normalizeRelayUrl("relay.example.com")) //> wss://relay.example.com
 * ```
 */
export function normalizeRelayUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : "wss://" + s;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "wss:" && u.protocol !== "ws:") return null;
    if (!u.hostname) return null;
    return u.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}
