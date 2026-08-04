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
  toLanPrefix,
  hostLanAddress,
  isKeyedLanAddress,
  fromLanAddress,
  matchesLanPrefix,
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

describe("yore6-addr keyed LAN block (fdcb:a000::/20)", () => {
  test("toLanPrefix embeds block tag + identity nibble + first 5 key bytes", () => {
    const { bytes, cidr } = toLanPrefix(IDENTITY_NET_FS, KEY_A);
    expect(bytes.length).toBe(16);
    expect(bytes[0]).toBe(0xfd);
    expect(bytes[1]).toBe(0xcb);
    expect(bytes[2]).toBe(0xa1); // 0xa0 block tag | 0x1 net-fs
    // a1b2c3d4e5 — first 40 key bits
    expect([...bytes.subarray(3, 8)]).toEqual([0xa1, 0xb2, 0xc3, 0xd4, 0xe5]);
    // Interface id is zeroed in the prefix.
    expect([...bytes.subarray(8, 16)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    // Golden compressed form (stable forever).
    expect(cidr).toBe("fdcb:a1a1:b2c3:d4e5::/64");
  });

  test("toLanPrefix golden vector for all-ff key", () => {
    expect(toLanPrefix(IDENTITY_NET_FS, KEY_B).cidr).toBe("fdcb:a1ff:ffff:ffff::/64");
  });

  test("buzz identity uses nibble 0x2", () => {
    const { bytes, cidr } = toLanPrefix(IDENTITY_BUZZ, KEY_BUZZ);
    expect(bytes[2]).toBe(0xa2);
    expect(cidr).toBe("fdcb:a2a1:b2c3:d4e5::/64");
    expect(hostLanAddress(IDENTITY_BUZZ, KEY_BUZZ)).toBe("fdcb:a2a1:b2c3:d4e5::1");
  });

  test("hostLanAddress is <prefix>::1", () => {
    // Golden compressed form (stable forever).
    expect(hostLanAddress(IDENTITY_NET_FS, KEY_A)).toBe("fdcb:a1a1:b2c3:d4e5::1");
  });

  test("isKeyedLanAddress accepts the block, rejects everything else", () => {
    expect(isKeyedLanAddress("fdcb:a1a1:b2c3:d4e5::1")).toBe(true);
    expect(isKeyedLanAddress("fdcb:a2a1:b2c3:d4e5::dead:beef")).toBe(true);
    expect(isKeyedLanAddress(toLanPrefix(IDENTITY_NET_FS, KEY_A).bytes)).toBe(true);
    // Legacy shared LAN and the sink are NOT keyed-LAN.
    expect(isKeyedLanAddress("fdcb:0:0:2::1")).toBe(false);
    expect(isKeyedLanAddress(toIpv6(IDENTITY_NET_FS, KEY_A))).toBe(false);
    // Wrong high nibble in byte 2, wrong leading bytes.
    expect(isKeyedLanAddress("fdcb:b1a1:b2c3:d4e5::1")).toBe(false);
    expect(isKeyedLanAddress("fdcc:a1a1:b2c3:d4e5::1")).toBe(false);
    expect(isKeyedLanAddress("not-an-address")).toBe(false);
  });

  test("keyed-LAN addresses are not sink addresses", () => {
    expect(isYore6Address(hostLanAddress(IDENTITY_NET_FS, KEY_A))).toBe(false);
    expect(fromIpv6(hostLanAddress(IDENTITY_NET_FS, KEY_A))).toBeNull();
  });

  test("fromLanAddress round-trips identity + keyHint40 + iid", () => {
    const dec = fromLanAddress("fdcb:a1a1:b2c3:d4e5::dead:beef");
    expect(dec).not.toBeNull();
    expect(dec!.identity).toBe(IDENTITY_NET_FS);
    expect(dec!.keyHint40).toBe("a1b2c3d4e5");
    expect([...dec!.iid]).toEqual([0, 0, 0, 0, 0xde, 0xad, 0xbe, 0xef]);
    const buzz = fromLanAddress(hostLanAddress(IDENTITY_BUZZ, KEY_BUZZ));
    expect(buzz!.identity).toBe(IDENTITY_BUZZ);
    expect(buzz!.keyHint40).toBe("a1b2c3d4e5");
    expect([...buzz!.iid]).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
  });

  test("fromLanAddress rejects outside the block and unknown nibble", () => {
    expect(fromLanAddress("fdcb:0:0:2::1")).toBeNull();
    expect(fromLanAddress(toIpv6(IDENTITY_NET_FS, KEY_A))).toBeNull();
    const bytes = new Uint8Array(toLanPrefix(IDENTITY_NET_FS, KEY_A).bytes);
    bytes[2] = 0xaf; // unknown identity nibble 0xf
    expect(fromLanAddress(bytes)).toBeNull();
  });

  test("matchesLanPrefix accepts any iid under the key's /64, rejects others", () => {
    expect(matchesLanPrefix(IDENTITY_NET_FS, KEY_A, "fdcb:a1a1:b2c3:d4e5::1")).toBe(true);
    expect(matchesLanPrefix(IDENTITY_NET_FS, KEY_A, "fdcb:a1a1:b2c3:d4e5:8a2e:370:7334:1")).toBe(
      true,
    );
    expect(matchesLanPrefix(IDENTITY_NET_FS, KEY_B, "fdcb:a1a1:b2c3:d4e5::1")).toBe(false);
    expect(matchesLanPrefix(IDENTITY_BUZZ, KEY_BUZZ, "fdcb:a1a1:b2c3:d4e5::1")).toBe(false);
    expect(matchesLanPrefix(IDENTITY_NET_FS, KEY_A, "fdcb:0:0:2::1")).toBe(false);
    expect(matchesLanPrefix(IDENTITY_NET_FS, KEY_A, toIpv6(IDENTITY_NET_FS, KEY_A))).toBe(false);
    expect(matchesLanPrefix(IDENTITY_NET_FS, "nothex", "fdcb:a1a1:b2c3:d4e5::1")).toBe(false);
    expect(matchesLanPrefix(IDENTITY_NET_FS, KEY_A, "garbage")).toBe(false);
  });
});
