import { expect, test } from "bun:test";
import { relayConfigFor, YORENET_RELAYS } from "./relays.ts";

test("one fixed relay set for every room and join order", () => {
  const a = relayConfigFor({ relayConfig: undefined }, null);
  const b = relayConfigFor({ relayConfig: undefined }, null);
  expect(a).toEqual(b);
  expect(a).toEqual({ urls: [...YORENET_RELAYS] });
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
