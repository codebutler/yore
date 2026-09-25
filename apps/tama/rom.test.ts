import { describe, expect, test } from "bun:test";
import { ROM_BYTES, isKnownRom, plausibleRomSize, sha1Hex } from "./rom.ts";

describe("plausibleRomSize", () => {
  test("accepts the canonical dump size", () => {
    expect(plausibleRomSize(ROM_BYTES)).toBe(true);
  });
  test("rejects tiny, odd, and oversized files", () => {
    expect(plausibleRomSize(0)).toBe(false);
    expect(plausibleRomSize(511)).toBe(false);
    expect(plausibleRomSize(12287)).toBe(false); // odd
    expect(plausibleRomSize(16386)).toBe(false);
  });
});

describe("sha1Hex", () => {
  test("matches the SHA-1 test vector for 'abc'", async () => {
    expect(await sha1Hex(new TextEncoder().encode("abc"))).toBe(
      "a9993e364706816aba3e25717850c26c9cd0d89d",
    );
  });
});

describe("isKnownRom", () => {
  test("rejects a right-sized but wrong-content dump", async () => {
    expect(await isKnownRom(new Uint8Array(ROM_BYTES))).toBe(false);
  });
  test("rejects a wrong-sized dump without hashing", async () => {
    expect(await isKnownRom(new Uint8Array(16))).toBe(false);
  });
});
