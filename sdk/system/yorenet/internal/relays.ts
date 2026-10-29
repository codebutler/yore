// Curated with `bun scripts/yorenet-relay-health.ts`. Keep this list identical
// on every desktop: Trystero initializes one relay set for all joined rooms.
import type { NostrRoomConfig, RelayConfig } from "../../../../vendor/trystero/trystero.mjs";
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
  given: Pick<NostrRoomConfig, "relayConfig">,
  testRelay: string | null,
): RelayConfig {
  if (given.relayConfig != null) return given.relayConfig;
  if (testRelay) return { urls: [testRelay], redundancy: 1 };
  return { urls: [...YORENET_RELAYS] };
}

/** Applied by the fabric's one joinRoom wrapper to every app's room. */
export function withRelayConfig<T extends NostrRoomConfig>(
  config: T,
  testRelay: string | null,
): T & { relayConfig: RelayConfig } {
  return { ...config, relayConfig: relayConfigFor(config, testRelay) };
}
