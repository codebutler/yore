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
