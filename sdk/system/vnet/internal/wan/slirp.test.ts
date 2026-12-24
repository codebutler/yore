import { required as requireFixture } from "../../../../std/testing/required.ts";
import { test, expect } from "bun:test";
import {
  Slirp,
  TCPConnection,
  TCP_STATE_ESTABLISHED,
  TCP_STATE_CLOSE_WAIT,
  TCP_STATE_CLOSED,
  type WanCtx,
  type UdpDatagram,
} from "./slirp.ts";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  ETHERTYPE_IPV4,
  ETHERTYPE_IPV6,
  IPV4_PROTO_TCP,
  IPV4_PROTO_UDP,
  IPV6_NEXT_TCP,
  IPV6_NEXT_UDP,
  IPV6_NEXT_ICMPV6,
  ICMPV6_NEIGHBOR_SOLICIT,
  ICMPV6_NEIGHBOR_ADVERT,
  parseIpv6Text,
  formatIp,
  type ParsedPacket,
  type PacketSpec,
} from "./codecs.ts";

const mac = (s: string) => new Uint8Array(s.split(":").map((x) => parseInt(x, 16)));
const ip = (s: string) => new Uint8Array(s.split(".").map((x) => parseInt(x, 10)));
const ip6 = (s: string) => parseIpv6Text(s);

const VM_MAC = mac("52:54:00:cb:01:01");
const GW_MAC = mac("52:54:00:cb:00:03");
const VM_IP = ip("10.0.2.100");
const GW_IP = ip("10.0.2.2");
const DEST_IP = ip("93.184.216.34");
const GUEST_PORT = 51000;
const VM_IP6 = ip6("fdcb:0:0:2::100");
const GW_IP6 = ip6("fdcb:0:0:2::2");
const DEST_IP6 = ip6("2001:db8::53");

/** A test harness: records rx frames + flow events, auto-accepts TCP connects. */
function harness(opts: { autoAccept?: boolean } = {}) {
  const autoAccept = opts.autoAccept ?? true;
  const rx: ParsedPacket[] = [];
  const events = {
    connects: [] as { destIp: string; destPort: number; conn: TCPConnection }[],
    data: [] as Uint8Array[],
    udp: [] as UdpDatagram[],
    closed: 0,
    shutdown: 0,
  };
  const ctx: WanCtx = {
    routerMac: GW_MAC,
    routerIp: GW_IP,
    lan: { network: ip("10.0.2.0"), mask: ip("255.255.255.0") },
    receive(frame) {
      rx.push(parseEthernet(frame));
    },
    onTcpConnect(conn, destIp, destPort) {
      events.connects.push({ destIp: [...destIp].join("."), destPort, conn });
      conn.onData = (d) => events.data.push(new Uint8Array(d));
      conn.onClose = () => events.closed++;
      conn.onShutdown = () => events.shutdown++;
      if (autoAccept) conn.accept();
    },
    onUdpDatagram(dg) {
      events.udp.push(dg);
    },
  };
  return { slirp: new Slirp(ctx), rx, events };
}

const enc = createEthEncoderBuf();
function tcpFrame(o: {
  seq: number;
  ackn: number;
  syn?: boolean;
  ack?: boolean;
  fin?: boolean;
  psh?: boolean;
  rst?: boolean;
  data?: Uint8Array;
}): Uint8Array {
  const spec: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV4, src: VM_MAC, dest: GW_MAC },
    ipv4: { proto: IPV4_PROTO_TCP, src: VM_IP, dest: DEST_IP },
    tcp: {
      sport: GUEST_PORT,
      dport: 80,
      seq: o.seq,
      ackn: o.ackn,
      winsize: 64240,
      syn: o.syn,
      ack: o.ack,
      fin: o.fin,
      psh: o.psh,
      rst: o.rst,
    },
    tcp_data: o.data,
  };
  return new Uint8Array(makePacket(enc, spec));
}

const lastTcp = (rx: ParsedPacket[]) =>
  requireFixture(
    rx.filter((p) => p.tcp).at(-1),
    "slirp.test.ts:106: expected rx.filter((p) => p.tcp).at(-1)",
  );

test("TCP handshake: SYN → SYN/ACK, then guest ACK confirms ESTABLISHED", () => {
  const { slirp, rx, events } = harness();

  slirp.handleFrame(tcpFrame({ seq: 1000, ackn: 0, syn: true }));

  // onTcpConnect fired with the remote endpoint the guest is dialing.
  expect(events.connects.length).toBe(1);
  expect(events.connects[0].destIp).toBe("93.184.216.34");
  expect(events.connects[0].destPort).toBe(80);

  // accept() emitted a SYN/ACK back to the guest.
  const synack = lastTcp(rx);
  expect(synack.tcp?.syn).toBe(true);
  expect(synack.tcp?.ack).toBe(true);
  expect(synack.tcp?.seq).toBe(1337);
  expect(synack.tcp?.ackn).toBe(1001); // guest seq + 1
  // Reply is addressed FROM the server, TO the guest.
  expect([...(synack.ipv4?.src ?? [])]).toEqual([...DEST_IP]);
  expect([...(synack.ipv4?.dest ?? [])]).toEqual([...VM_IP]);
  expect([...(synack.eth?.src ?? [])]).toEqual([...GW_MAC]);

  const conn = events.connects[0].conn;
  const rxBefore = rx.length;
  // Third handshake ACK — no payload, so no reply is generated.
  slirp.handleFrame(tcpFrame({ seq: 1001, ackn: 1338, ack: true }));
  expect(conn.state).toBe(TCP_STATE_ESTABLISHED);
  expect(rx.length).toBe(rxBefore);
});

test("data in emits onData + a bare ACK; server data pumps out to the guest", () => {
  const { slirp, rx, events } = harness();
  slirp.handleFrame(tcpFrame({ seq: 1000, ackn: 0, syn: true }));
  slirp.handleFrame(tcpFrame({ seq: 1001, ackn: 1338, ack: true }));
  const conn = events.connects[0].conn;

  const payload = new TextEncoder().encode("GET / HTTP/1.0\r\n\r\n");
  slirp.handleFrame(tcpFrame({ seq: 1001, ackn: 1338, ack: true, psh: true, data: payload }));

  // The terminator surfaced the guest bytes and ACKed them.
  expect(events.data.length).toBe(1);
  expect([...events.data[0]]).toEqual([...payload]);
  const dataAck = lastTcp(rx);
  expect(dataAck.tcp?.ack).toBe(true);
  expect(dataAck.tcp?.ackn).toBe(1001 + payload.length);

  // Server → guest: conn.write() pushes a PSH segment carrying the bytes.
  const reply = new TextEncoder().encode("HTTP/1.0 200 OK\r\n\r\nhi");
  conn.write(reply);
  const pushed = lastTcp(rx);
  expect(pushed.tcp?.psh).toBe(true);
  expect([...(pushed.tcp_data ?? [])]).toEqual([...reply]);
  expect([...(pushed.ipv4?.src ?? [])]).toEqual([...DEST_IP]);
});

test("guest FIN → CLOSE_WAIT + onShutdown; active close → LAST_ACK → released", () => {
  const { slirp, rx, events } = harness();
  slirp.handleFrame(tcpFrame({ seq: 1000, ackn: 0, syn: true }));
  slirp.handleFrame(tcpFrame({ seq: 1001, ackn: 1338, ack: true }));
  const conn = events.connects[0].conn;

  // Guest closes its half.
  slirp.handleFrame(tcpFrame({ seq: 1001, ackn: 1338, ack: true, fin: true }));
  expect(events.shutdown).toBe(1);
  expect(conn.state).toBe(TCP_STATE_CLOSE_WAIT);
  const finAck = lastTcp(rx);
  expect(finAck.tcp?.ack).toBe(true);
  expect(finAck.tcp?.ackn).toBe(1002); // FIN consumed one sequence number

  // Terminator closes its half (e.g. the Wisp stream ended).
  conn.close();
  const ourFin = lastTcp(rx);
  expect(ourFin.tcp?.fin).toBe(true);
  expect(slirp.tcpConn.size).toBe(1);

  // Guest ACKs our FIN → the tuple is released.
  slirp.handleFrame(tcpFrame({ seq: 1002, ackn: 1339, ack: true }));
  expect(slirp.tcpConn.size).toBe(0);
});

test("a connection replaced by a new one of the same ends is over, and leaves that one alone", () => {
  const { slirp, rx, events } = harness();
  slirp.handleFrame(tcpFrame({ seq: 1000, ackn: 0, syn: true }));
  slirp.handleFrame(tcpFrame({ seq: 1001, ackn: 1338, ack: true }));
  slirp.handleFrame(tcpFrame({ seq: 9000, ackn: 0, syn: true }));
  const [old, fresh] = events.connects.map(({ conn }) => conn);
  expect(events.closed).toBe(1);
  expect(old.state).toBe(TCP_STATE_CLOSED);

  // Its other side closes late.
  const before = rx.length;
  old.close();
  old.release();
  expect(rx.length).toBe(before);
  slirp.handleFrame(tcpFrame({ seq: 9001, ackn: 1338, ack: true }));
  expect(fresh.state).toBe(TCP_STATE_ESTABLISHED);
  expect(rx.length).toBe(before);
});

test("a non-SYN packet for an unknown tuple is reset", () => {
  const { slirp, rx } = harness();
  slirp.handleFrame(tcpFrame({ seq: 5000, ackn: 9000, ack: true }));
  const reset = lastTcp(rx);
  expect(reset.tcp?.rst).toBe(true);
  expect(slirp.tcpConn.size).toBe(0);
});

test("if the ctx declines to accept, the SYN is reset (fail fast)", () => {
  const { slirp, rx } = harness({ autoAccept: false });
  slirp.handleFrame(tcpFrame({ seq: 1000, ackn: 0, syn: true }));
  // No accept() → the tuple never registers, so the SYN falls through to RST.
  const reset = lastTcp(rx);
  expect(reset.tcp?.rst).toBe(true);
  expect(reset.tcp?.syn).toBe(false);
  expect(slirp.tcpConn.size).toBe(0);
});

test("UDP datagram is extracted, and a reply is delivered back to the guest", () => {
  const { slirp, rx, events } = harness();
  const query = new Uint8Array([0x12, 0x34, 0x01, 0x00]);
  const spec: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV4, src: VM_MAC, dest: GW_MAC },
    ipv4: { proto: IPV4_PROTO_UDP, src: VM_IP, dest: DEST_IP },
    udp: { sport: 40000, dport: 53, data: query },
  };
  slirp.handleFrame(new Uint8Array(makePacket(enc, spec)));

  expect(events.udp.length).toBe(1);
  const dg = events.udp[0];
  expect(dg.remotePort).toBe(53);
  expect(dg.guestPort).toBe(40000);
  expect([...dg.remoteIp]).toEqual([...DEST_IP]);
  expect([...dg.data]).toEqual([...query]);

  const answer = new Uint8Array([0x12, 0x34, 0x81, 0x80]);
  slirp.deliverUdp(dg, answer);
  const reply = requireFixture(
    rx.filter((p) => p.udp).at(-1),
    "slirp.test.ts:224: expected rx.filter((p) => p.udp).at(-1)",
  );
  expect(reply.udp?.sport).toBe(53); // from the remote
  expect(reply.udp?.dport).toBe(40000); // back to the guest port
  expect([...(reply.udp?.data ?? [])]).toEqual([...answer]);
  expect([...(reply.ipv4?.dest ?? [])]).toEqual([...VM_IP]);
});

test("broadcast / on-LAN UDP is not uplinked; off-LAN is", () => {
  const { slirp, events } = harness();
  const udpTo = (dstIp: Uint8Array, dport: number): Uint8Array => {
    const spec: PacketSpec = {
      eth: { ethertype: ETHERTYPE_IPV4, src: VM_MAC, dest: GW_MAC },
      ipv4: { proto: IPV4_PROTO_UDP, src: VM_IP, dest: dstIp },
      udp: { sport: 68, dport, data: new Uint8Array([0]) },
    };
    return new Uint8Array(makePacket(enc, spec));
  };

  slirp.handleFrame(udpTo(ip("255.255.255.255"), 67)); // DHCP broadcast
  slirp.handleFrame(udpTo(ip("10.0.2.255"), 5353)); // subnet broadcast
  slirp.handleFrame(udpTo(ip("10.0.2.5"), 5353)); // on-LAN unicast
  slirp.handleFrame(udpTo(ip("224.0.0.251"), 5353)); // multicast (mDNS)
  expect(events.udp.length).toBe(0);

  slirp.handleFrame(udpTo(DEST_IP, 53)); // off-LAN → forwarded
  expect(events.udp.length).toBe(1);
  expect([...events.udp[0].remoteIp]).toEqual([...DEST_IP]);
});

test("ARP for the gateway IP is answered; other IPs are ignored", () => {
  const { slirp, rx } = harness();
  const arpFor = (target: Uint8Array): Uint8Array => {
    const spec: PacketSpec = {
      eth: { ethertype: 0x0806, src: VM_MAC, dest: mac("ff:ff:ff:ff:ff:ff") },
      arp: {
        htype: 1,
        ptype: ETHERTYPE_IPV4,
        oper: 1,
        sha: VM_MAC,
        spa: VM_IP,
        tha: mac("00:00:00:00:00:00"),
        tpa: target,
      },
    };
    return new Uint8Array(makePacket(enc, spec));
  };

  slirp.handleFrame(arpFor(GW_IP));
  const reply = requireFixture(
    rx.filter((p) => p.arp).at(-1),
    "slirp.test.ts:272: expected rx.filter((p) => p.arp).at(-1)",
  );
  expect(reply.arp?.oper).toBe(2);
  expect([...(reply.arp?.spa ?? [])]).toEqual([...GW_IP]); // "10.0.2.2 is at GW_MAC"
  expect([...(reply.arp?.sha ?? [])]).toEqual([...GW_MAC]);

  const before = rx.length;
  slirp.handleFrame(arpFor(ip("10.0.2.1"))); // lwIP's IP — not ours
  slirp.handleFrame(arpFor(ip("10.0.2.150"))); // another guest
  expect(rx.length).toBe(before);
});

function harness6(opts: { autoAccept?: boolean } = {}) {
  const autoAccept = opts.autoAccept ?? true;
  const rx: ParsedPacket[] = [];
  const events = {
    connects: [] as { destIp: string; destPort: number; conn: TCPConnection }[],
    udp: [] as UdpDatagram[],
  };
  const ctx: WanCtx = {
    routerMac: GW_MAC,
    routerIp: GW_IP,
    routerIp6: GW_IP6,
    lan: { network: ip("10.0.2.0"), mask: ip("255.255.255.0") },
    lan6: { network: ip6("fdcb:0:0:2::"), prefixLen: 64 },
    receive(frame) {
      rx.push(parseEthernet(frame));
    },
    onTcpConnect(conn, destIp, destPort) {
      events.connects.push({ destIp: formatIp(destIp), destPort, conn });
      if (autoAccept) conn.accept();
    },
    onUdpDatagram(dg) {
      events.udp.push(dg);
    },
  };
  return { slirp: new Slirp(ctx), rx, events };
}

test("IPv6 TCP handshake: SYN → SYN/ACK over ethertype 0x86DD", () => {
  const { slirp, rx, events } = harness6();
  const syn: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV6, src: VM_MAC, dest: GW_MAC },
    ipv6: { nextHeader: IPV6_NEXT_TCP, src: VM_IP6, dest: DEST_IP6 },
    tcp: { sport: GUEST_PORT, dport: 443, seq: 1000, ackn: 0, winsize: 64240, syn: true },
  };
  slirp.handleFrame(new Uint8Array(makePacket(enc, syn)));
  expect(events.connects).toHaveLength(1);
  expect(events.connects[0].destIp).toBe("2001:db8::53");
  expect(events.connects[0].destPort).toBe(443);
  const reply = requireFixture(
    rx.filter((p) => p.tcp).at(-1),
    "slirp.test.ts:321: expected rx.filter((p) => p.tcp).at(-1)",
  );
  expect(reply.eth?.ethertype).toBe(ETHERTYPE_IPV6);
  expect(reply.tcp?.syn).toBe(true);
  expect(reply.tcp?.ack).toBe(true);
  expect(reply.ipv6?.nextHeader).toBe(IPV6_NEXT_TCP);
});

test("IPv6 UDP off-LAN is extracted; on-LAN ULA is not", () => {
  const { slirp, events } = harness6();
  const offLan: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV6, src: VM_MAC, dest: GW_MAC },
    ipv6: { nextHeader: IPV6_NEXT_UDP, src: VM_IP6, dest: DEST_IP6 },
    udp: { sport: 40000, dport: 53, data: new Uint8Array([9, 9]) },
  };
  slirp.handleFrame(new Uint8Array(makePacket(enc, offLan)));
  expect(events.udp).toHaveLength(1);
  expect(formatIp(events.udp[0].remoteIp)).toBe("2001:db8::53");

  const onLan: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV6, src: VM_MAC, dest: GW_MAC },
    ipv6: { nextHeader: IPV6_NEXT_UDP, src: VM_IP6, dest: ip6("fdcb:0:0:2::1") },
    udp: { sport: 40000, dport: 53, data: new Uint8Array([1]) },
  };
  slirp.handleFrame(new Uint8Array(makePacket(enc, onLan)));
  expect(events.udp).toHaveLength(1); // unchanged
});

test("NDP Neighbor Solicitation for the router is answered", () => {
  const { slirp, rx } = harness6();
  const nsBody = new Uint8Array(20);
  nsBody.set(GW_IP6, 4); // target address
  const ns: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV6, src: VM_MAC, dest: mac("33:33:ff:00:00:02") },
    ipv6: {
      nextHeader: IPV6_NEXT_ICMPV6,
      src: VM_IP6,
      dest: ip6("ff02::1:ff00:2"),
      hopLimit: 255,
    },
    icmp: { type: ICMPV6_NEIGHBOR_SOLICIT, code: 0, data: nsBody },
  };
  slirp.handleFrame(new Uint8Array(makePacket(enc, ns)));
  const na = requireFixture(
    rx.filter((p) => p.icmp).at(-1),
    "slirp.test.ts:363: expected rx.filter((p) => p.icmp).at(-1)",
  );
  expect(na.icmp?.type).toBe(ICMPV6_NEIGHBOR_ADVERT);
  expect([...(na.icmp?.data.subarray(4, 20) ?? [])]).toEqual([...GW_IP6]);
  expect([...(na.icmp?.data.subarray(22, 28) ?? [])]).toEqual([...GW_MAC]);
});
