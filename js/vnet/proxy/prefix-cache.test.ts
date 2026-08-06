import { describe, expect, test } from "bun:test";
import { createPrefixCache, prefixKey } from "./prefix-cache.ts";
import { toLanPrefix, IDENTITY_YORE } from "../yore6-addr.ts";

const KEY = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const PREFIX = toLanPrefix(IDENTITY_YORE, KEY).bytes;

describe("prefix cache", () => {
  test("seed then get returns the full key", () => {
    const c = createPrefixCache();
    c.seed(PREFIX, KEY);
    expect(c.get(PREFIX)).toBe(KEY);
  });

  test("keys on the first 8 bytes only (a full address with an IID still hits)", () => {
    const c = createPrefixCache();
    c.seed(PREFIX, KEY);
    const addr = new Uint8Array(PREFIX);
    addr[15] = 0x42; // some guest IID
    expect(c.get(addr)).toBe(KEY);
    expect(prefixKey(addr)).toBe(prefixKey(PREFIX));
  });

  test("entries expire after the TTL", () => {
    let t = 1000;
    const c = createPrefixCache({ ttlMs: 500, now: () => t });
    c.seed(PREFIX, KEY);
    t = 1499;
    expect(c.get(PREFIX)).toBe(KEY);
    t = 1500;
    expect(c.get(PREFIX)).toBeNull();
    expect(c.size()).toBe(0);
  });

  test("re-seed refreshes the TTL; drop removes", () => {
    let t = 0;
    const c = createPrefixCache({ ttlMs: 100, now: () => t });
    c.seed(PREFIX, KEY);
    t = 90;
    c.seed(PREFIX, KEY);
    t = 150;
    expect(c.get(PREFIX)).toBe(KEY);
    c.drop(PREFIX);
    expect(c.get(PREFIX)).toBeNull();
  });
});
