// yore6-addr.test.ts — golden vectors for the frozen pubkey ↔ IPv6 layout.
import { describe, expect, test } from "bun:test";
import {
  YORE6_PREFIX_BYTES,
  IDENTITY_NET_FS,
  IDENTITY_BUZZ,
  fromIpv6,
  isYore6Address,
  matches,
  normalizePubkeyHex,
  pubkeyFromDnsLabel,
  pubkeyFromSplitDnsRest,
  splitPubkeyDnsLabels,
  toIpv6,
} from "./yore6-addr.ts";
import { parseIpv6Text } from "./wan/codecs.ts";

/** Fixture: 32 hex chars. */
const KEY_A = "a1b2c3d4e5f6789012345678abcdef01";
const KEY_B = "ffffffffffffffffffffffffffffffff";
/** Fixture: 64 hex chars (buzz / Nostr x-only). */
const KEY_BUZZ = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";

describe("yore6-addr", () => {
  test("toIpv6 embeds /48 + identity + first 8 key bytes", () => {
    const addr = toIpv6(IDENTITY_NET_FS, KEY_A);
    const bytes = parseIpv6Text(addr);
    expect([...bytes.subarray(0, 6)]).toEqual([...YORE6_PREFIX_BYTES]);
    expect(bytes[6]).toBe(0x00);
    expect(bytes[7]).toBe(0x01);
    // a1b2c3d4e5f67890
    expect([...bytes.subarray(8, 16)]).toEqual([0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6, 0x78, 0x90]);
    // Golden compressed form (stable forever).
    expect(addr).toBe("fdcb:0:9:1:a1b2:c3d4:e5f6:7890");
  });

  test("fromIpv6 round-trips identity + hint", () => {
    const addr = toIpv6(IDENTITY_NET_FS, KEY_A);
    const dec = fromIpv6(addr);
    expect(dec).not.toBeNull();
    expect(dec!.identity).toBe(IDENTITY_NET_FS);
    expect(dec!.pubkeyHint).toBe("a1b2c3d4e5f67890");
  });

  test("matches is true for generating key, false for another", () => {
    const addr = toIpv6(IDENTITY_NET_FS, KEY_A);
    expect(matches(IDENTITY_NET_FS, KEY_A, addr)).toBe(true);
    expect(matches(IDENTITY_NET_FS, KEY_B, addr)).toBe(false);
  });

  test("LAN ULA is not yore6", () => {
    expect(isYore6Address("fdcb:0:0:2::1")).toBe(false);
    expect(isYore6Address("fdcb:0:0:2::100")).toBe(false);
    expect(fromIpv6("fdcb:0:0:2::1")).toBeNull();
  });

  test("unknown identity code rejects", () => {
    const bytes = parseIpv6Text(toIpv6(IDENTITY_NET_FS, KEY_A));
    bytes[6] = 0xff;
    bytes[7] = 0xff;
    expect(fromIpv6(bytes)).toBeNull();
  });

  test("normalizePubkeyHex lowercases and rejects bad input", () => {
    expect(normalizePubkeyHex(KEY_A.toUpperCase())).toBe(KEY_A);
    expect(() => normalizePubkeyHex("abc")).toThrow();
    expect(() => normalizePubkeyHex("gggggggggggggggggggggggggggggggg")).toThrow();
  });

  test("pubkeyFromDnsLabel extracts full key; ignores display", () => {
    expect(pubkeyFromDnsLabel(`alice-${KEY_A}`)).toBe(KEY_A);
    expect(pubkeyFromDnsLabel(`ALICE-${KEY_A.toUpperCase()}`)).toBe(KEY_A);
    expect(pubkeyFromDnsLabel(KEY_A)).toBe(KEY_A);
    expect(pubkeyFromDnsLabel("alice")).toBeNull();
    expect(pubkeyFromDnsLabel("alice-abcd")).toBeNull();
  });

  test("second key with same display still differs in address", () => {
    const a = toIpv6(IDENTITY_NET_FS, KEY_A);
    const b = toIpv6(IDENTITY_NET_FS, KEY_B);
    expect(a).not.toBe(b);
  });

  test("buzz identity embeds code 0x0002 + first 8 key bytes", () => {
    const addr = toIpv6(IDENTITY_BUZZ, KEY_BUZZ);
    const bytes = parseIpv6Text(addr);
    expect(bytes[6]).toBe(0x00);
    expect(bytes[7]).toBe(0x02);
    expect([...bytes.subarray(8, 16)]).toEqual([0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6, 0x78, 0x90]);
    expect(addr).toBe("fdcb:0:9:2:a1b2:c3d4:e5f6:7890");
    expect(matches(IDENTITY_BUZZ, KEY_BUZZ, addr)).toBe(true);
    expect(fromIpv6(addr)?.identity).toBe(IDENTITY_BUZZ);
  });

  test("split 64-hex DNS rest", () => {
    const { a, b } = splitPubkeyDnsLabels(KEY_BUZZ);
    expect(a + b).toBe(KEY_BUZZ);
    expect(pubkeyFromSplitDnsRest(`${a}.${b}`)).toBe(KEY_BUZZ);
    expect(pubkeyFromSplitDnsRest(`alice-${a}.${b}`)).toBe(KEY_BUZZ);
    expect(pubkeyFromSplitDnsRest(`${a}.${b}.pk`)).toBe(KEY_BUZZ);
  });

  test("normalizePubkeyHex accepts 64-hex", () => {
    expect(normalizePubkeyHex(KEY_BUZZ.toUpperCase())).toBe(KEY_BUZZ);
    expect(normalizePubkeyHex(KEY_BUZZ, 64)).toBe(KEY_BUZZ);
    expect(() => normalizePubkeyHex(KEY_A, 64)).toThrow();
  });
});
