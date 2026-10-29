import { expect, test } from "bun:test";
import { relayConfigFor, withRelayConfig, YORENET_RELAYS } from "./relays.ts";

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
  expect(relayConfigFor({ relayConfig: own }, "ws://localhost:1234")).toBe(own);
  expect(relayConfigFor({}, "ws://localhost:1234")).toEqual({
    urls: ["ws://localhost:1234"],
    redundancy: 1,
  });
});
