import { test, expect, beforeEach } from "bun:test";
import {
  loadWanPrefs,
  saveWanPrefs,
  looksLikeInternetName,
  macBytes,
  ipBytes,
  WAN_ROUTER_IP,
  WAN_ROUTER_MAC,
} from "./config.ts";
import { DEFAULT_PROVIDER_ID } from "./providers.ts";

// Minimal localStorage stub (bun test has no DOM).
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: () => null,
  length: 0,
} as Storage;

beforeEach(() => store.clear());

test("macBytes / ipBytes parse the wan addressing", () => {
  expect([...macBytes(WAN_ROUTER_MAC)]).toEqual([0x52, 0x54, 0x00, 0xcb, 0x00, 0x03]);
  expect([...ipBytes(WAN_ROUTER_IP)]).toEqual([10, 0, 2, 2]);
});

test("loadWanPrefs defaults to disabled + the default provider", () => {
  expect(loadWanPrefs()).toEqual({ enabled: false, provider: DEFAULT_PROVIDER_ID });
});

test("saveWanPrefs round-trips provider + credentials", () => {
  saveWanPrefs({
    enabled: true,
    provider: "puter",
    credentials: { username: "", password: "tok" },
  });
  expect(loadWanPrefs()).toEqual({
    enabled: true,
    provider: "puter",
    credentials: { username: "", password: "tok" },
  });
});

test("loadWanPrefs migrates the legacy { enabled, url } shape to a provider id", () => {
  store.set("cb.vnet.wan", JSON.stringify({ enabled: true, url: "wss://anura.pro/" }));
  expect(loadWanPrefs()).toEqual({ enabled: true, provider: "demo-anura" });
  store.clear();
  // An unknown legacy url falls back to the default provider.
  store.set("cb.vnet.wan", JSON.stringify({ enabled: true, url: "wss://wisp.mercurywork.shop/" }));
  expect(loadWanPrefs()).toEqual({ enabled: true, provider: DEFAULT_PROVIDER_ID });
});

test("looksLikeInternetName: multi-label public names are internet-bound", () => {
  expect(looksLikeInternetName("nix-wasm.cachix.org")).toBe(true);
  expect(looksLikeInternetName("example.com")).toBe(true);
  expect(looksLikeInternetName("Cache.Nixos.Org.")).toBe(true); // case + trailing dot
});

test("looksLikeInternetName: LAN / local names never trigger the uplink prompt", () => {
  expect(looksLikeInternetName("router")).toBe(false); // single-label
  expect(looksLikeInternetName("")).toBe(false);
  expect(looksLikeInternetName("server.cb")).toBe(false);
  expect(looksLikeInternetName("gateway.internal")).toBe(false);
  expect(looksLikeInternetName("printer.local")).toBe(false);
  expect(looksLikeInternetName("nas.lan")).toBe(false);
  expect(looksLikeInternetName("2.0.0.10.in-addr.arpa")).toBe(false); // reverse
});
