import { describe, expect, test } from "bun:test";
import { parseIpv6Text } from "../wan/codecs.ts";
import { IDENTITY_YORE, toIpv6, toLanPrefix } from "../yore6-addr.ts";
import { resolveOverlayDestination, sourceMatchesPeer } from "./routing.ts";

const OWN = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const PEER = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";

describe("overlay ownership", () => {
  test("resolves node and guest destinations using full roster keys", () => {
    expect(
      resolveOverlayDestination(parseIpv6Text(toIpv6(IDENTITY_YORE, PEER)), OWN, [PEER]),
    ).toMatchObject({ kind: "node", pubkey: PEER, local: false });
    const guest = parseIpv6Text(toLanPrefix(IDENTITY_YORE, PEER).cidr.replace("::/64", "::42"));
    expect(resolveOverlayDestination(guest, OWN, [PEER])).toMatchObject({
      kind: "guest",
      pubkey: PEER,
      local: false,
    });
  });

  test("fails closed when truncated address material is ambiguous", () => {
    const sameNodeHint = `${PEER.slice(0, 16)}${"f".repeat(48)}`;
    expect(
      resolveOverlayDestination(parseIpv6Text(toIpv6(IDENTITY_YORE, PEER)), OWN, [
        PEER,
        sameNodeHint,
      ]),
    ).toEqual({ kind: "drop", reason: "ambiguous owner" });

    const sameLanHint = `${PEER.slice(0, 10)}${"e".repeat(54)}`;
    const guest = parseIpv6Text(toLanPrefix(IDENTITY_YORE, PEER).cidr.replace("::/64", "::2"));
    expect(resolveOverlayDestination(guest, OWN, [PEER, sameLanHint])).toEqual({
      kind: "drop",
      reason: "ambiguous prefix",
    });
  });

  test("treats duplicate connections for one full key as one owner", () => {
    expect(
      resolveOverlayDestination(parseIpv6Text(toIpv6(IDENTITY_YORE, PEER)), OWN, [PEER, PEER]),
    ).toMatchObject({ kind: "node", pubkey: PEER, local: false });

    const guest = parseIpv6Text(toLanPrefix(IDENTITY_YORE, PEER).cidr.replace("::/64", "::2"));
    expect(resolveOverlayDestination(guest, OWN, [PEER, PEER])).toMatchObject({
      kind: "guest",
      pubkey: PEER,
      local: false,
    });
  });

  test("rejects a source that does not belong to the authenticated sender", () => {
    expect(sourceMatchesPeer(parseIpv6Text(toIpv6(IDENTITY_YORE, PEER)), PEER)).toBe(true);
    expect(sourceMatchesPeer(parseIpv6Text(toIpv6(IDENTITY_YORE, PEER)), OWN)).toBe(false);
  });
});
