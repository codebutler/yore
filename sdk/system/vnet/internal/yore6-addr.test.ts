import { required as requireFixture } from "../../../std/testing/required.ts";
// yore6-addr.test.ts — golden vectors for the frozen pubkey ↔ IPv6 layout.
import { describe, expect, test } from "bun:test";
import {
  YORE6_PREFIX_BYTES,
  IDENTITY_YORE,
  fromIpv6,
  isYore6Address,
  matches,
  normalizePubkeyHex,
  pubkeyFromDnsLabel,
  pubkeyFromSplitDnsRest,
  splitPubkeyDnsLabels,
  toIpv6,
  toLanPrefix,
  hostLanAddress,
  isKeyedLanAddress,
  fromLanAddress,
  matchesLanPrefix,
} from "./yore6-addr.ts";
import { parseIpv6Text } from "./wan/codecs.ts";

/**
 * Fixtures: 64 hex chars (the system Nostr x-only key — the only family).
 * KEY_A's first 16 hex are unchanged from the retired 32-hex net-fs fixture,
 * so the embedded-prefix vectors below stay readable against git history.
 */
const KEY_A = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";
const KEY_B = "f".repeat(64);
/** A 32-hex key: the retired net-fs shape, now rejected everywhere. */
const KEY_LEGACY_32 = "a1b2c3d4e5f6789012345678abcdef01";

describe("yore6-addr", () => {
  test("toIpv6 embeds /48 + identity + first 8 key bytes", () => {
    const addr = toIpv6(IDENTITY_YORE, KEY_A);
    const bytes = parseIpv6Text(addr);
    expect([...bytes.subarray(0, 6)]).toEqual([...YORE6_PREFIX_BYTES]);
    expect(bytes[6]).toBe(0x00);
    expect(bytes[7]).toBe(0x02);
    // a1b2c3d4e5f67890
    expect([...bytes.subarray(8, 16)]).toEqual([0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6, 0x78, 0x90]);
    // Golden compressed form (stable forever).
    expect(addr).toBe("fdcb:0:9:2:a1b2:c3d4:e5f6:7890");
  });

  test("fromIpv6 round-trips identity + hint", () => {
    const addr = toIpv6(IDENTITY_YORE, KEY_A);
    const dec = fromIpv6(addr);
    expect(dec).not.toBeNull();
    expect(requireFixture(dec, "yore6-addr.test.ts:49: expected dec").identity).toBe(IDENTITY_YORE);
    expect(requireFixture(dec, "yore6-addr.test.ts:50: expected dec").pubkeyHint).toBe(
      "a1b2c3d4e5f67890",
    );
  });

  test("matches is true for generating key, false for another", () => {
    const addr = toIpv6(IDENTITY_YORE, KEY_A);
    expect(matches(IDENTITY_YORE, KEY_A, addr)).toBe(true);
    expect(matches(IDENTITY_YORE, KEY_B, addr)).toBe(false);
  });

  test("LAN ULA is not yore6", () => {
    expect(isYore6Address("fdcb:0:0:2::1")).toBe(false);
    expect(isYore6Address("fdcb:0:0:2::100")).toBe(false);
    expect(fromIpv6("fdcb:0:0:2::1")).toBeNull();
  });

  test("unknown identity code rejects", () => {
    const bytes = parseIpv6Text(toIpv6(IDENTITY_YORE, KEY_A));
    bytes[6] = 0xff;
    bytes[7] = 0xff;
    expect(fromIpv6(bytes)).toBeNull();
  });

  // Code 0x0001 was `net-fs`, the retired per-instance random id. It must stay
  // unresolvable so a stale guest literal fails loudly instead of landing on
  // whatever machine now occupies that address.
  test("retired net-fs code 0x0001 no longer decodes", () => {
    const bytes = parseIpv6Text(toIpv6(IDENTITY_YORE, KEY_A));
    bytes[7] = 0x01;
    expect(fromIpv6(bytes)).toBeNull();
    expect(fromLanAddress("fdcb:a1a1:b2c3:d4e5::1")).toBeNull();
  });

  test("a 32-hex key is rejected for the yore family", () => {
    expect(() => toIpv6(IDENTITY_YORE, KEY_LEGACY_32)).toThrow();
    expect(() => toLanPrefix(IDENTITY_YORE, KEY_LEGACY_32)).toThrow();
    expect(matches(IDENTITY_YORE, KEY_LEGACY_32, toIpv6(IDENTITY_YORE, KEY_A))).toBe(false);
  });

  test("unknown identity family throws", () => {
    expect(() => toIpv6("net-fs", KEY_A)).toThrow();
    expect(() => toIpv6("buzz", KEY_A)).toThrow();
  });

  test("normalizePubkeyHex lowercases and rejects bad input", () => {
    expect(normalizePubkeyHex(KEY_A.toUpperCase())).toBe(KEY_A);
    expect(normalizePubkeyHex(KEY_A, 64)).toBe(KEY_A);
    expect(() => normalizePubkeyHex("abc")).toThrow();
    expect(() => normalizePubkeyHex("g".repeat(64))).toThrow();
    expect(() => normalizePubkeyHex(KEY_LEGACY_32, 64)).toThrow();
  });

  test("pubkeyFromDnsLabel extracts full key; ignores display", () => {
    expect(pubkeyFromDnsLabel(`alice-${KEY_A}`)).toBe(KEY_A);
    expect(pubkeyFromDnsLabel(`ALICE-${KEY_A.toUpperCase()}`)).toBe(KEY_A);
    expect(pubkeyFromDnsLabel(KEY_A)).toBe(KEY_A);
    expect(pubkeyFromDnsLabel("alice")).toBeNull();
    expect(pubkeyFromDnsLabel("alice-abcd")).toBeNull();
  });

  test("second key with same display still differs in address", () => {
    const a = toIpv6(IDENTITY_YORE, KEY_A);
    const b = toIpv6(IDENTITY_YORE, KEY_B);
    expect(a).not.toBe(b);
  });

  test("split 64-hex DNS rest", () => {
    const { a, b } = splitPubkeyDnsLabels(KEY_A);
    expect(a + b).toBe(KEY_A);
    expect(pubkeyFromSplitDnsRest(`${a}.${b}`)).toBe(KEY_A);
    expect(pubkeyFromSplitDnsRest(`alice-${a}.${b}`)).toBe(KEY_A);
    expect(pubkeyFromSplitDnsRest(`${a}.${b}.pk`)).toBe(KEY_A);
  });
});

describe("yore6-addr keyed LAN block (fdcb:a000::/20)", () => {
  test("toLanPrefix embeds block tag + identity nibble + first 5 key bytes", () => {
    const { bytes, cidr } = toLanPrefix(IDENTITY_YORE, KEY_A);
    expect(bytes.length).toBe(16);
    expect(bytes[0]).toBe(0xfd);
    expect(bytes[1]).toBe(0xcb);
    expect(bytes[2]).toBe(0xa2); // 0xa0 block tag | 0x2 yore
    // a1b2c3d4e5 — first 40 key bits
    expect([...bytes.subarray(3, 8)]).toEqual([0xa1, 0xb2, 0xc3, 0xd4, 0xe5]);
    // Interface id is zeroed in the prefix.
    expect([...bytes.subarray(8, 16)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    // Golden compressed form (stable forever).
    expect(cidr).toBe("fdcb:a2a1:b2c3:d4e5::/64");
  });

  test("toLanPrefix golden vector for all-ff key", () => {
    expect(toLanPrefix(IDENTITY_YORE, KEY_B).cidr).toBe("fdcb:a2ff:ffff:ffff::/64");
  });

  test("hostLanAddress is <prefix>::1", () => {
    // Golden compressed form (stable forever).
    expect(hostLanAddress(IDENTITY_YORE, KEY_A)).toBe("fdcb:a2a1:b2c3:d4e5::1");
  });

  test("isKeyedLanAddress accepts the block, rejects everything else", () => {
    expect(isKeyedLanAddress("fdcb:a2a1:b2c3:d4e5::1")).toBe(true);
    expect(isKeyedLanAddress("fdcb:a2a1:b2c3:d4e5::dead:beef")).toBe(true);
    expect(isKeyedLanAddress(toLanPrefix(IDENTITY_YORE, KEY_A).bytes)).toBe(true);
    // Legacy shared LAN and the sink are NOT keyed-LAN.
    expect(isKeyedLanAddress("fdcb:0:0:2::1")).toBe(false);
    expect(isKeyedLanAddress(toIpv6(IDENTITY_YORE, KEY_A))).toBe(false);
    // Wrong high nibble in byte 2, wrong leading bytes.
    expect(isKeyedLanAddress("fdcb:b2a1:b2c3:d4e5::1")).toBe(false);
    expect(isKeyedLanAddress("fdcc:a2a1:b2c3:d4e5::1")).toBe(false);
    expect(isKeyedLanAddress("not-an-address")).toBe(false);
  });

  test("keyed-LAN addresses are not sink addresses", () => {
    expect(isYore6Address(hostLanAddress(IDENTITY_YORE, KEY_A))).toBe(false);
    expect(fromIpv6(hostLanAddress(IDENTITY_YORE, KEY_A))).toBeNull();
  });

  test("fromLanAddress round-trips identity + keyHint40 + iid", () => {
    const dec = fromLanAddress("fdcb:a2a1:b2c3:d4e5::dead:beef");
    expect(dec).not.toBeNull();
    expect(requireFixture(dec, "yore6-addr.test.ts:169: expected dec").identity).toBe(
      IDENTITY_YORE,
    );
    expect(requireFixture(dec, "yore6-addr.test.ts:170: expected dec").keyHint40).toBe(
      "a1b2c3d4e5",
    );
    expect([...requireFixture(dec, "yore6-addr.test.ts:171: expected dec").iid]).toEqual([
      0, 0, 0, 0, 0xde, 0xad, 0xbe, 0xef,
    ]);
    const host = fromLanAddress(hostLanAddress(IDENTITY_YORE, KEY_A));
    expect(requireFixture(host, "yore6-addr.test.ts:173: expected host").identity).toBe(
      IDENTITY_YORE,
    );
    expect(requireFixture(host, "yore6-addr.test.ts:174: expected host").keyHint40).toBe(
      "a1b2c3d4e5",
    );
    expect([...requireFixture(host, "yore6-addr.test.ts:175: expected host").iid]).toEqual([
      0, 0, 0, 0, 0, 0, 0, 1,
    ]);
  });

  test("fromLanAddress rejects outside the block and unknown nibble", () => {
    expect(fromLanAddress("fdcb:0:0:2::1")).toBeNull();
    expect(fromLanAddress(toIpv6(IDENTITY_YORE, KEY_A))).toBeNull();
    const bytes = new Uint8Array(toLanPrefix(IDENTITY_YORE, KEY_A).bytes);
    bytes[2] = 0xaf; // unknown identity nibble 0xf
    expect(fromLanAddress(bytes)).toBeNull();
  });

  test("matchesLanPrefix accepts any iid under the key's /64, rejects others", () => {
    expect(matchesLanPrefix(IDENTITY_YORE, KEY_A, "fdcb:a2a1:b2c3:d4e5::1")).toBe(true);
    expect(matchesLanPrefix(IDENTITY_YORE, KEY_A, "fdcb:a2a1:b2c3:d4e5:8a2e:370:7334:1")).toBe(
      true,
    );
    expect(matchesLanPrefix(IDENTITY_YORE, KEY_B, "fdcb:a2a1:b2c3:d4e5::1")).toBe(false);
    expect(matchesLanPrefix(IDENTITY_YORE, KEY_A, "fdcb:0:0:2::1")).toBe(false);
    expect(matchesLanPrefix(IDENTITY_YORE, KEY_A, toIpv6(IDENTITY_YORE, KEY_A))).toBe(false);
    expect(matchesLanPrefix(IDENTITY_YORE, "nothex", "fdcb:a2a1:b2c3:d4e5::1")).toBe(false);
    expect(matchesLanPrefix(IDENTITY_YORE, KEY_A, "garbage")).toBe(false);
  });
});
