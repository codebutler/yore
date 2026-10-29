// Curated with `bun scripts/yorenet-relay-health.ts`. Keep this list identical
// on every desktop: Trystero initializes one relay set for all joined rooms.
export const YORENET_RELAYS: readonly string[] = [
  "wss://cdn.satellite.earth",
  "wss://0x-nostr-relay.fly.dev",
  "wss://bendernostur.duckdns.org:8443",
  "wss://nostr.chaima.info",
  "wss://nos.lol",
  "wss://nostr.christiansass.de",
  "wss://nostr.rblb.it",
  "wss://relay.agentry.com",
  "wss://relay.bullishbounty.com",
  "wss://relay.nostr.dev.br",
];

export function relayConfigFor(
  given: { relayConfig?: unknown },
  testRelay: string | null,
): unknown {
  if (given.relayConfig != null) return given.relayConfig;
  if (testRelay) return { urls: [testRelay], redundancy: 1 };
  return { urls: [...YORENET_RELAYS] };
}
