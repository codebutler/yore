import { expect, test } from "bun:test";
import { relayConfigFor, testNetwork, withRelayConfig, YORENET_RELAYS } from "./relays.ts";

test("fabric configuration gives each app room the same relay URLs in either join order", () => {
  const rooms = [{ appId: "yore-shell" }, { appId: "yore-netfs" }, { appId: "yore-wrench" }];
  for (const order of [rooms, [...rooms].reverse()]) {
    const configured = order.map((config) => withRelayConfig(config, null));
    for (const room of configured) expect(room.relayConfig.urls).toEqual([...YORENET_RELAYS]);
  }
  expect(YORENET_RELAYS.length).toBeGreaterThan(0);
  expect(new Set(YORENET_RELAYS).size).toBe(YORENET_RELAYS.length);
  expect(YORENET_RELAYS.every((url) => url.startsWith("wss://"))).toBe(true);
  expect(YORENET_RELAYS).toContain("wss://relay.nostr.dev.br");
});

test("caller configuration wins, then loopback relay, then curated list", () => {
  const own = { urls: ["wss://example.org"] };
  const test = { relay: "ws://localhost:1234" };
  expect(relayConfigFor({ relayConfig: own }, test)).toBe(own);
  expect(relayConfigFor({}, test)).toEqual({ urls: ["ws://localhost:1234"], redundancy: 1 });
});

test("a test's desktop meets others at a relay on this computer, or nobody", () => {
  const local = "ws://127.0.0.1:8765/";
  const at = (relay: string) => `?user=a&mocknet=1&netrelay=${encodeURIComponent(relay)}`;
  expect(testNetwork(at(local))).toEqual({ relay: local });
  expect(testNetwork("", local)).toEqual({ relay: local });
  // No relay, one elsewhere or a slip: none at all, never the public ones.
  for (const search of ["?mocknet=1", at("wss://nos.lol"), at("127.0.0.1:8765"), at("")])
    expect([search, testNetwork(search)]).toEqual([search, { relay: null }]);
  expect(testNetwork("", "wss://nos.lol")).toEqual({ relay: null });
  // An ordinary desktop, which a stray `netrelay` does not turn into a test's.
  for (const search of ["", "?user=a", "?mocknet=0", "?netrelay=ws://127.0.0.1:8765/"])
    expect([search, testNetwork(search)]).toEqual([search, null]);

  const own = { urls: ["wss://example.org"] };
  expect(relayConfigFor({}, { relay: null })).toEqual({ urls: [] });
  expect(relayConfigFor({ relayConfig: own }, { relay: null })).toEqual({ urls: [] });
});
