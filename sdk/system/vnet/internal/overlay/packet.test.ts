import { describe, expect, test } from "bun:test";
import { parseIpv6Text } from "../wan/codecs.ts";
import { makeIpv6Packet, OVERLAY_MTU, parseIpv6Packet } from "./packet.ts";

describe("overlay IPv6 envelope", () => {
  const src = parseIpv6Text("fdcb:0:9:2::1");
  const dest = parseIpv6Text("fdcb:0:9:2::2");

  test("accepts one exact IPv6 packet", () => {
    const packet = makeIpv6Packet({ src, dest, nextHeader: 59, payload: Uint8Array.of(1, 2) });
    expect(parseIpv6Packet(packet)).toMatchObject({ nextHeader: 59, hopLimit: 64 });
  });

  test("rejects malformed lengths, non-IPv6, and oversized packets", () => {
    const valid = makeIpv6Packet({ src, dest, nextHeader: 59, payload: new Uint8Array() });
    expect(parseIpv6Packet(valid.subarray(0, valid.length - 1))).toBeNull();
    const wrongVersion = new Uint8Array(valid);
    wrongVersion[0] = 0x40;
    expect(parseIpv6Packet(wrongVersion)).toBeNull();
    const oversized = new Uint8Array(OVERLAY_MTU + 1);
    oversized[0] = 0x60;
    expect(parseIpv6Packet(oversized)).toBeNull();
  });
});
