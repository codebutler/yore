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

/** A desktop under test: it meets others at the test's own relay, or nobody. */
export interface TestNetwork {
  /** The test's relay on this computer; null for no relay at all. */
  readonly relay: string | null;
}

/**
 * The test network a page address (`?mocknet=1`, with `netrelay=<url>` for a
 * relay) or a native test's `YORE_NET_TEST_RELAY` asks for; null for the real
 * YoreNet. A relay that is not on this computer, or not a relay's address, is
 * no relay: a test never ends up on the public ones by a slip.
 */
export function testNetwork(search: string, nativeRelay?: string): TestNetwork | null {
  const params = new URLSearchParams(search);
  const mock = params.get("mocknet") === "1";
  const asked = (mock && params.get("netrelay")) || nativeRelay;
  if (!mock && !asked) return null;
  return { relay: asked ? loopbackRelay(asked) : null };
}

/** The test network this desktop is on, or this program of one; null for the
 *  real YoreNet. */
export function ownTestNetwork(): TestNetwork | null {
  const { location, Bun } = globalThis as {
    readonly location?: { readonly search?: string };
    readonly Bun?: { readonly env?: { readonly YORE_NET_TEST_RELAY?: string } };
  };
  // Native hosts have no location.
  return testNetwork(location?.search ?? "", Bun?.env?.YORE_NET_TEST_RELAY);
}

function loopbackRelay(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return ["ws:", "wss:"].includes(url.protocol) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    ? url.href
    : null;
}

export function relayConfigFor(
  given: Pick<NostrRoomConfig, "relayConfig">,
  test: TestNetwork | null,
): RelayConfig {
  // Trystero takes an empty list as it is: such a room meets nobody.
  if (test && !test.relay) return { urls: [] };
  if (given.relayConfig != null) return given.relayConfig;
  if (test?.relay) return { urls: [test.relay], redundancy: 1 };
  return { urls: [...YORENET_RELAYS] };
}

/** Applied by the fabric's one joinRoom wrapper to every app's room. */
export function withRelayConfig<T extends NostrRoomConfig>(
  config: T,
  test: TestNetwork | null,
): T & { relayConfig: RelayConfig } {
  return { ...config, relayConfig: relayConfigFor(config, test) };
}
