// cb6-addr.test.ts — golden vectors for the frozen pubkey ↔ IPv6 layout.
import { describe, expect, test } from "bun:test";
import {
  CB6_PREFIX_BYTES,
  IDENTITY_NET_FS,
  fromIpv6,
  isCb6Address,
  matches,
  normalizePubkeyHex,
  pubkeyFromDnsLabel,
  toIpv6,
} from "./cb6-addr.ts";
import { parseIpv6Text } from "./wan/codecs.ts";

/** Fixture: 32 hex chars. */
const KEY_A = "a1b2c3d4e5f6789012345678abcdef01";
const KEY_B = "ffffffffffffffffffffffffffffffff";

describe("cb6-addr", () => {
  test("toIpv6 embeds /48 + identity + first 8 key bytes", () => {
    const addr = toIpv6(IDENTITY_NET_FS, KEY_A);
    const bytes = parseIpv6Text(addr);
    expect([...bytes.subarray(0, 6)]).toEqual([...CB6_PREFIX_BYTES]);
    expect(bytes[6]).toBe(0x00);
    expect(bytes[7]).toBe(0x01);
    // a1b2c3d4e5f67890
    expect([...bytes.subarray(8, 16)]).toEqual([
      0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6, 0x78, 0x90,
    ]);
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

  test("LAN ULA is not cb6", () => {
    expect(isCb6Address("fdcb:0:0:2::1")).toBe(false);
    expect(isCb6Address("fdcb:0:0:2::100")).toBe(false);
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
});
