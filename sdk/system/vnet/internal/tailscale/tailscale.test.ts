import { describe, expect, test } from "bun:test";
import { isTailscaleMagicDnsName, resolveTailscaleDns } from "./dns.ts";
import { computeTailscaleRoutes } from "./routes.ts";
import {
  TailscaleNat,
  updateIpv4HeaderChecksum,
  updateIpv4L4Checksum,
  updateIpv6L4Checksum,
} from "./nat.ts";
import {
  IPV4_PROTO_ICMP,
  IPV4_PROTO_TCP,
  IPV4_PROTO_UDP,
  IPV6_NEXT_UDP,
  parseIp,
  parseIpv6Text,
} from "../wan/codecs.ts";
import type { TailscaleNetMap } from "./types.ts";

const SAMPLE_NETMAP: TailscaleNetMap = {
  tailnetName: "example.ts.net",
  magicDNSSuffix: "tail1234.ts.net",
  magicDNSEnabled: true,
  self: {
    name: "yore.tail1234.ts.net",
    hostName: "yore",
    addresses: ["100.64.1.10", "fd7a:115c:a1e0::10"],
    online: true,
    machineStatus: "MachineAuthorized",
  },
  peers: [
    {
      id: "101",
      name: "nas.tail1234.ts.net",
      hostName: "nas",
      os: "linux",
      addresses: ["100.64.1.20", "fd7a:115c:a1e0::20"],
      online: true,
    },
    {
      id: "102",
      name: "macbook.tail1234.ts.net",
      hostName: "macbook",
      os: "macOS",
      addresses: ["100.64.1.21"],
      online: false,
    },
  ],
  extraRecords: [{ name: "git.internal.example", type: "A", value: "100.64.1.20" }],
  subnetRoutes: [
    "192.168.50.0/24",
    "0.0.0.0/0", // exit node must be ignored
    "::/0", // exit node must be ignored
    "10.0.2.0/24", // collides with guest LAN
    "10.0.0.0/8", // swallows guest LAN
    "127.0.0.0/8", // loopback
  ],
};

function makeIpv4Udp(
  src: string,
  sport: number,
  dst: string,
  dport: number,
  payload: Uint8Array,
): Uint8Array {
  const totalLen = 20 + 8 + payload.length;
  const pkt = new Uint8Array(totalLen);
  pkt[0] = 0x45;
  pkt[2] = (totalLen >> 8) & 0xff;
  pkt[3] = totalLen & 0xff;
  pkt[8] = 64;
  pkt[9] = IPV4_PROTO_UDP;
  pkt.set(parseIp(src), 12);
  pkt.set(parseIp(dst), 16);
  pkt[20] = (sport >> 8) & 0xff;
  pkt[21] = sport & 0xff;
  pkt[22] = (dport >> 8) & 0xff;
  pkt[23] = dport & 0xff;
  const udpLen = 8 + payload.length;
  pkt[24] = (udpLen >> 8) & 0xff;
  pkt[25] = udpLen & 0xff;
  pkt.set(payload, 28);
  updateIpv4HeaderChecksum(pkt, 20);
  updateIpv4L4Checksum(pkt, 20, IPV4_PROTO_UDP);
  return pkt;
}

function makeIpv4Tcp(
  src: string,
  sport: number,
  dst: string,
  dport: number,
  flags: number,
): Uint8Array {
  const totalLen = 40;
  const pkt = new Uint8Array(totalLen);
  pkt[0] = 0x45;
  pkt[2] = 0;
  pkt[3] = totalLen;
  pkt[8] = 64;
  pkt[9] = IPV4_PROTO_TCP;
  pkt.set(parseIp(src), 12);
  pkt.set(parseIp(dst), 16);
  pkt[20] = (sport >> 8) & 0xff;
  pkt[21] = sport & 0xff;
  pkt[22] = (dport >> 8) & 0xff;
  pkt[23] = dport & 0xff;
  pkt[32] = 0x50; // data offset = 5 (20 bytes)
  pkt[33] = flags;
  updateIpv4HeaderChecksum(pkt, 20);
  updateIpv4L4Checksum(pkt, 20, IPV4_PROTO_TCP);
  return pkt;
}

function makeIpv4IcmpEcho(
  src: string,
  dst: string,
  type: number,
  id: number,
  seq: number,
): Uint8Array {
  const pkt = new Uint8Array(28);
  pkt[0] = 0x45;
  pkt[3] = 28;
  pkt[8] = 64;
  pkt[9] = IPV4_PROTO_ICMP;
  pkt.set(parseIp(src), 12);
  pkt.set(parseIp(dst), 16);
  pkt[20] = type;
  pkt[24] = (id >> 8) & 0xff;
  pkt[25] = id & 0xff;
  pkt[26] = (seq >> 8) & 0xff;
  pkt[27] = seq & 0xff;
  updateIpv4HeaderChecksum(pkt, 20);
  updateIpv4L4Checksum(pkt, 20, IPV4_PROTO_ICMP);
  return pkt;
}

function makeIpv6Udp(
  src: string,
  sport: number,
  dst: string,
  dport: number,
  payload: Uint8Array,
): Uint8Array {
  const payloadLen = 8 + payload.length;
  const pkt = new Uint8Array(40 + payloadLen);
  pkt[0] = 0x60;
  pkt[4] = (payloadLen >> 8) & 0xff;
  pkt[5] = payloadLen & 0xff;
  pkt[6] = IPV6_NEXT_UDP;
  pkt[7] = 64;
  pkt.set(parseIpv6Text(src), 8);
  pkt.set(parseIpv6Text(dst), 24);
  pkt[40] = (sport >> 8) & 0xff;
  pkt[41] = sport & 0xff;
  pkt[42] = (dport >> 8) & 0xff;
  pkt[43] = dport & 0xff;
  pkt[44] = (payloadLen >> 8) & 0xff;
  pkt[45] = payloadLen & 0xff;
  pkt.set(payload, 48);
  updateIpv6L4Checksum(pkt, IPV6_NEXT_UDP);
  return pkt;
}

function onesComplementVerify(bytes: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    sum += ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0);
  }
  if (bytes.length % 2 === 1) sum += (bytes[bytes.length - 1] ?? 0) << 8;
  while (sum >>> 16) sum = (sum & 0xffff) + (sum >>> 16);
  return ~sum & 0xffff;
}

describe("resolveTailscaleDns", () => {
  test("resolves peer FQDNs and short MagicDNS labels for A and AAAA", () => {
    expect(resolveTailscaleDns("nas.tail1234.ts.net", "A", SAMPLE_NETMAP)?.ip).toBe("100.64.1.20");
    expect(resolveTailscaleDns("NAS.TAIL1234.TS.NET.", "AAAA", SAMPLE_NETMAP)?.ip).toBe(
      "fd7a:115c:a1e0::20",
    );
    expect(resolveTailscaleDns("nas", "A", SAMPLE_NETMAP)?.ip).toBe("100.64.1.20");
    expect(resolveTailscaleDns("yore", "A", SAMPLE_NETMAP)?.ip).toBe("100.64.1.10");
    expect(resolveTailscaleDns("macbook", "AAAA", SAMPLE_NETMAP)).toBeNull();
    expect(resolveTailscaleDns("git.internal.example", "A", SAMPLE_NETMAP)?.ip).toBe("100.64.1.20");
    expect(resolveTailscaleDns("unknown", "A", SAMPLE_NETMAP)).toBeNull();
  });

  test("identifies MagicDNS suffix names", () => {
    expect(isTailscaleMagicDnsName("nas.tail1234.ts.net", SAMPLE_NETMAP)).toBe(true);
    expect(isTailscaleMagicDnsName("example.com", SAMPLE_NETMAP)).toBe(false);
  });
});

describe("computeTailscaleRoutes", () => {
  test("includes CGNAT, IPv6 ULA, and safe subnet routes while dropping /0 and LAN collisions", () => {
    const routes = computeTailscaleRoutes(SAMPLE_NETMAP, {
      gatewayCidr: "10.0.2.1/24",
      gatewayCidr6: "fdcb:0:0:2::1/64",
    });
    expect(routes).toEqual(["100.64.0.0/10", "fd7a:115c:a1e0::/48", "192.168.50.0/24"]);
  });
});

describe("TailscaleNat", () => {
  test("passes host-originated packets through untouched and permits their replies", () => {
    const nat = new TailscaleNat();
    nat.setSelfAddresses("100.64.1.10", "fd7a:115c:a1e0::10");
    const syn = makeIpv4Tcp("100.64.1.10", 51234, "100.64.1.20", 80, 0x02);
    const out = nat.outbound(syn);
    expect(out).toBe(syn);

    const synAck = makeIpv4Tcp("100.64.1.20", 80, "100.64.1.10", 51234, 0x12);
    const res = nat.inbound(synAck, () => false);
    expect(res.action).toBe("deliver");
    if (res.action === "deliver") {
      expect(res.kind).toBe("host-reply");
    }
  });

  test("SNATs guest IPv4 UDP/ICMP packets to node Tailscale IP and un-NATs replies with valid checksums", () => {
    const nat = new TailscaleNat();
    nat.setSelfAddresses("100.64.1.10", "fd7a:115c:a1e0::10");

    const guestUdp = makeIpv4Udp(
      "10.0.2.15",
      4000,
      "100.64.1.20",
      5353,
      new Uint8Array([1, 2, 3, 4]),
    );
    const snated = nat.outbound(guestUdp);
    expect(snated).not.toBeNull();
    if (!snated) throw new Error("expected SNATed UDP packet");
    expect(Array.from(snated.subarray(12, 16))).toEqual([100, 64, 1, 10]);
    expect(onesComplementVerify(snated.subarray(0, 20))).toBe(0);
    const mappedPort = ((snated[20] ?? 0) << 8) | (snated[21] ?? 0);
    expect(mappedPort).toBeGreaterThanOrEqual(49152);

    const peerReply = makeIpv4Udp(
      "100.64.1.20",
      5353,
      "100.64.1.10",
      mappedPort,
      new Uint8Array([9, 8]),
    );
    const inbound = nat.inbound(peerReply, () => false);
    expect(inbound.action).toBe("deliver");
    if (inbound.action === "deliver") {
      expect(inbound.kind).toBe("guest-reply");
      expect(Array.from(inbound.packet.subarray(16, 20))).toEqual([10, 0, 2, 15]);
      expect(((inbound.packet[22] ?? 0) << 8) | (inbound.packet[23] ?? 0)).toBe(4000);
      expect(onesComplementVerify(inbound.packet.subarray(0, 20))).toBe(0);
    }

    // ICMP echo masquerade
    const guestPing = makeIpv4IcmpEcho("10.0.2.15", "100.64.1.20", 8, 0x1234, 1);
    const snatPing = nat.outbound(guestPing);
    if (!snatPing) throw new Error("expected SNATed ICMP packet");
    const mappedId = ((snatPing[24] ?? 0) << 8) | (snatPing[25] ?? 0);
    const peerPong = makeIpv4IcmpEcho("100.64.1.20", "100.64.1.10", 0, mappedId, 1);
    const pongDecision = nat.inbound(peerPong, () => false);
    expect(pongDecision.action).toBe("deliver");
    if (pongDecision.action === "deliver") {
      expect(Array.from(pongDecision.packet.subarray(16, 20))).toEqual([10, 0, 2, 15]);
      expect(((pongDecision.packet[24] ?? 0) << 8) | (pongDecision.packet[25] ?? 0)).toBe(0x1234);
    }
  });

  test("SNATs guest IPv6 UDP packets to node Tailscale IPv6 and un-NATs replies", () => {
    const nat = new TailscaleNat();
    nat.setSelfAddresses("100.64.1.10", "fd7a:115c:a1e0::10");
    const guestV6 = makeIpv6Udp(
      "fdcb:0:0:2::15",
      5000,
      "fd7a:115c:a1e0::20",
      9000,
      new Uint8Array([7, 7]),
    );
    const out = nat.outbound(guestV6);
    if (!out) throw new Error("expected SNATed IPv6 packet");
    expect(Array.from(out.subarray(8, 24))).toEqual(
      Array.from(parseIpv6Text("fd7a:115c:a1e0::10")),
    );
    const mappedPort = ((out[40] ?? 0) << 8) | (out[41] ?? 0);

    const reply = makeIpv6Udp(
      "fd7a:115c:a1e0::20",
      9000,
      "fd7a:115c:a1e0::10",
      mappedPort,
      new Uint8Array([5]),
    );
    const decision = nat.inbound(reply, () => false);
    expect(decision.action).toBe("deliver");
    if (decision.action === "deliver") {
      expect(decision.kind).toBe("guest-reply");
      expect(Array.from(decision.packet.subarray(24, 40))).toEqual(
        Array.from(parseIpv6Text("fdcb:0:0:2::15")),
      );
      expect(((decision.packet[42] ?? 0) << 8) | (decision.packet[43] ?? 0)).toBe(5000);
    }
  });

  test("gates unsolicited inbound packets by openPort while allowing ICMP echo requests", () => {
    const nat = new TailscaleNat();
    nat.setSelfAddresses("100.64.1.10", "fd7a:115c:a1e0::10");

    const syn9p = makeIpv4Tcp("100.64.1.20", 40000, "100.64.1.10", 564, 0x02);
    expect(nat.inbound(syn9p, (_proto, port) => port === 80).action).toBe("drop");

    const synHttp = makeIpv4Tcp("100.64.1.20", 40001, "100.64.1.10", 80, 0x02);
    const allowed = nat.inbound(synHttp, (proto, port) => proto === "tcp" && port === 80);
    expect(allowed.action).toBe("deliver");
    if (allowed.action === "deliver") expect(allowed.kind).toBe("host-inbound");

    const ping = makeIpv4IcmpEcho("100.64.1.20", "100.64.1.10", 8, 99, 1);
    expect(nat.inbound(ping, () => false).action).toBe("deliver");
  });
});
