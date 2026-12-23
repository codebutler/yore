import { describe, expect, test } from "bun:test";
import { parseIpv6Text } from "../wan/codecs.ts";
import { FlowTable, allowsUnsolicitedGuestPacket } from "./firewall.ts";
import { makeIpv6Packet } from "./packet.ts";

const guest = parseIpv6Text("fdcb:a111:2222:3333::10");
const remote = parseIpv6Text("fdcb:a444:5555:6666::20");

function udp(src: Uint8Array, dest: Uint8Array, sport: number, dport: number) {
  const payload = new Uint8Array(8);
  payload[0] = sport >> 8;
  payload[1] = sport;
  payload[2] = dport >> 8;
  payload[3] = dport;
  payload[4] = 0;
  payload[5] = 8;
  return makeIpv6Packet({ src, dest, nextHeader: 17, payload });
}

describe("guest overlay firewall", () => {
  test("allows return UDP and expires stale flows", () => {
    let now = 1;
    const table = new FlowTable({ now: () => now });
    table.observeOutbound(udp(guest, remote, 40000, 53));
    expect(table.allowsReturn(udp(remote, guest, 53, 40000))).toBe(true);
    now += 60_001;
    expect(table.allowsReturn(udp(remote, guest, 53, 40000))).toBe(false);
  });

  test("keeps an idle connection as long as it is told to", () => {
    let now = 1;
    const table = new FlowTable({ now: () => now, udpTtl: 300_000 });
    table.observeOutbound(udp(guest, remote, 40000, 53));
    now += 299_000;
    expect(table.allowsReturn(udp(remote, guest, 53, 40000))).toBe(true);
    now += 300_001;
    expect(table.allowsReturn(udp(remote, guest, 53, 40000))).toBe(false);
  });

  test("caps the table by evicting the oldest flow", () => {
    const table = new FlowTable({ maxEntries: 2 });
    table.observeOutbound(udp(guest, remote, 40000, 1));
    table.observeOutbound(udp(guest, remote, 40001, 2));
    table.observeOutbound(udp(guest, remote, 40002, 3));
    expect(table.size).toBe(2);
    expect(table.allowsReturn(udp(remote, guest, 1, 40000))).toBe(false);
    expect(table.allowsReturn(udp(remote, guest, 2, 40001))).toBe(true);
  });

  test("uses one TCP/UDP port allowlist for unsolicited inbound", () => {
    const policy = { reachable: true, ports: [80] };
    expect(allowsUnsolicitedGuestPacket(udp(remote, guest, 50000, 80), policy)).toBe(true);
    expect(allowsUnsolicitedGuestPacket(udp(remote, guest, 50000, 53), policy)).toBe(false);
    expect(
      allowsUnsolicitedGuestPacket(udp(remote, guest, 50000, 80), {
        reachable: false,
        ports: [],
      }),
    ).toBe(false);
  });
});
