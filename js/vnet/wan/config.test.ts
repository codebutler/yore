import { test, expect, beforeEach } from "bun:test";
import {
  loadWanPrefs,
  saveWanPrefs,
  macBytes,
  ipBytes,
  WAN_ROUTER_IP,
  WAN_ROUTER_MAC,
  DEFAULT_WISP_URL,
} from "./config.ts";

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

test("loadWanPrefs defaults to disabled + the demo endpoint", () => {
  expect(loadWanPrefs()).toEqual({ enabled: false, url: DEFAULT_WISP_URL });
});

test("saveWanPrefs round-trips", () => {
  saveWanPrefs({ enabled: true, url: "wss://anura.pro/" });
  expect(loadWanPrefs()).toEqual({ enabled: true, url: "wss://anura.pro/" });
});

test("loadWanPrefs falls back to the demo URL when a stored url is blank", () => {
  store.set("cb.vnet.wan", JSON.stringify({ enabled: true, url: "" }));
  expect(loadWanPrefs()).toEqual({ enabled: true, url: DEFAULT_WISP_URL });
});
