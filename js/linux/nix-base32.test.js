// @ts-nocheck
// Tests for the real Nix base32 codec (Phase E/N2). Headless (bun): pure logic.
import { test, expect, describe } from "bun:test";
import { nixBase32Encode, nixBase32Decode, encodedLen } from "./nix-base32.js";

const sha256 = async (s) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

describe("nix-base32 (real Nix scheme)", () => {
  test("encoded length matches Nix: 32-byte SHA-256 → 52 chars, 20-byte → 32", () => {
    expect(encodedLen(32)).toBe(52);
    expect(encodedLen(20)).toBe(32);
  });

  test("matches a known vector: sha256('') → the canonical nixbase32 string", async () => {
    // `nix-hash --type sha256 --to-base32 $(printf '' | sha256sum)` — the most
    // widely published nixbase32 test vector.
    expect(nixBase32Encode(await sha256(""))).toBe(
      "0mdqa9w1p6cmli6976v4wi0sw9r4p5prkj7lzfd1877wk11c9c73",
    );
  });

  test("all-zero digest encodes to all-'0'", () => {
    expect(nixBase32Encode(new Uint8Array(32))).toBe("0".repeat(52));
  });

  test("uses the Nix alphabet (never e, o, t, u)", async () => {
    for (const s of ["hello", "cbhello", "nix", "the quick brown fox"]) {
      expect(nixBase32Encode(await sha256(s))).not.toMatch(/[eotu]/);
    }
  });

  test("decode inverts encode for arbitrary 32-byte digests", () => {
    for (let i = 0; i < 200; i++) {
      const h = crypto.getRandomValues(new Uint8Array(32));
      expect(nixBase32Decode(nixBase32Encode(h))).toEqual(h);
    }
  });

  test("decode of the empty-sha256 vector recovers the digest", async () => {
    const d = await sha256("");
    expect(nixBase32Decode("0mdqa9w1p6cmli6976v4wi0sw9r4p5prkj7lzfd1877wk11c9c73")).toEqual(d);
  });

  test("rejects characters outside the alphabet", () => {
    expect(() => nixBase32Decode("eotu" + "0".repeat(48))).toThrow();
  });
});
