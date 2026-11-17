import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { beforeEach as beforeStorageTest, afterEach as afterStorageTest } from "bun:test";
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
import { DEFAULT_PROVIDER_ID } from "../internal/wan/providers.ts";

// Minimal localStorage stub (bun test has no DOM).
const store = new Map<string, string>();
let releaseStorage = () => {};
beforeStorageTest(() => {
  releaseStorage = bindTestStorage(store);
});
afterStorageTest(() => {
  releaseStorage();
});

beforeEach(() => {
  store.clear();
});

test("macBytes / ipBytes parse the wan addressing", () => {
  expect([...macBytes(WAN_ROUTER_MAC)]).toEqual([0x52, 0x54, 0x00, 0xcb, 0x00, 0x03]);
  expect([...ipBytes(WAN_ROUTER_IP)]).toEqual([10, 0, 2, 2]);
});

test("loadWanPrefs defaults to enabled + the default provider", () => {
  expect(loadWanPrefs()).toEqual({ enabled: true, provider: DEFAULT_PROVIDER_ID });
});

test("loadWanPrefs keeps an earlier 'Not now' to the consent prompt", () => {
  store.set("yore.vnet.uplinkOffered", "1");
  expect(loadWanPrefs()).toEqual({ enabled: false, provider: DEFAULT_PROVIDER_ID });
});

test("loadWanPrefs keeps an explicit disable", () => {
  saveWanPrefs({ enabled: false, provider: DEFAULT_PROVIDER_ID });
  expect(loadWanPrefs().enabled).toBe(false);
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
  store.set("yore.vnet.wan", JSON.stringify({ enabled: true, url: "wss://anura.pro/" }));
  expect(loadWanPrefs()).toEqual({ enabled: true, provider: "demo-anura" });
  store.clear();
  // The other known demo maps to the default provider.
  store.set(
    "yore.vnet.wan",
    JSON.stringify({ enabled: true, url: "wss://wisp.mercurywork.shop/" }),
  );
  expect(loadWanPrefs()).toEqual({ enabled: true, provider: DEFAULT_PROVIDER_ID });
  store.clear();
  // Junk that was never a relay URL also falls back to the default.
  store.set("yore.vnet.wan", JSON.stringify({ enabled: true, url: "garbage" }));
  expect(loadWanPrefs()).toEqual({ enabled: true, provider: DEFAULT_PROVIDER_ID });
});

test("a legacy SELF-HOSTED url migrates onto the custom provider, not the default", () => {
  // Before pc#799 an unrecognised legacy endpoint was silently rewritten to the
  // default demo relay — the regression that ticket is about.
  store.set("yore.vnet.wan", JSON.stringify({ enabled: true, url: "wss://relay.example.com/" }));
  expect(loadWanPrefs()).toEqual({
    enabled: true,
    provider: "custom",
    custom: { url: "wss://relay.example.com/", wispVersion: 1 },
  });
});

test("saveWanPrefs round-trips a custom relay endpoint", () => {
  saveWanPrefs({
    enabled: true,
    provider: "custom",
    custom: { url: "ws://127.0.0.1:8080/", wispVersion: 2 },
  });
  expect(loadWanPrefs()).toEqual({
    enabled: true,
    provider: "custom",
    custom: { url: "ws://127.0.0.1:8080/", wispVersion: 2 },
  });
});

test("the custom endpoint is kept while another provider is selected", () => {
  // Switching away and back must not make the user retype their relay.
  saveWanPrefs({
    enabled: true,
    provider: "demo-anura",
    custom: { url: "wss://relay.example.com/", wispVersion: 1 },
  });
  expect(loadWanPrefs().custom).toEqual({ url: "wss://relay.example.com/", wispVersion: 1 });
});

test("a malformed stored wispVersion falls back to v1", () => {
  store.set(
    "yore.vnet.wan",
    JSON.stringify({
      enabled: true,
      provider: "custom",
      custom: { url: "wss://r/", wispVersion: 9 },
    }),
  );
  expect(loadWanPrefs().custom?.wispVersion).toBe(1);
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
