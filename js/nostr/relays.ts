// js/nostr/relays.ts — bootstrap relay + Blossom defaults (standard Nostr,
// not a pc-specific pool). Users' kind 10002 / 10063 override when known.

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

const RELAY_PREF_KEY = "yore.nostr.relays";

/** Local override of bootstrap relays (also published as kind 10002). */
export function userRelays(): string[] {
  try {
    const raw = localStorage.getItem(RELAY_PREF_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((x) => typeof x === "string") && parsed.length) {
        return parsed;
      }
    }
  } catch {
    /* defaults */
  }
  return [...DEFAULT_RELAYS];
}

export function setUserRelays(urls: string[]): void {
  const cleaned = urls.map((u) => String(u || "").trim()).filter(Boolean);
  localStorage.setItem(
    RELAY_PREF_KEY,
    JSON.stringify(cleaned.length ? cleaned : [...DEFAULT_RELAYS]),
  );
}
