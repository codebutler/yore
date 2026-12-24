// slirp.ts — the userspace L4 terminator for the wan0 uplink. It receives raw
// Ethernet frames the guest routes to its default gateway (10.0.2.2), answers
// ARP for that gateway IP, terminates each guest TCP connection with a full
// state machine, and extracts guest UDP datagrams — handing both up to the
// Wisp client (via the WanCtx seams) as connection-level flows.
//
// Pure and headless-safe: no DOM, no WebSocket. `bun test` imports it directly
// with a fake WanCtx.
//
// PORTED FROM v86 (BSD-2-Clause, © 2012 The v86 contributors),
// src/browser/fake_network.js — TCPConnection, handle_fake_tcp, arp_whohas.
// Converted to strict TypeScript. Trimmed vs. upstream: the DHCP/DNS/NTP/echo
// handlers are gone (lwIP owns the LAN); ICMP is dropped (Wisp carries no
// ICMP); the ARP responder proxies ONLY our gateway IP instead of masquerading
// a whole subnet — because wan0 is one bridged host advertised as the DHCP
// default route, not v86's proxy-ARP edge. Added: the UDP-extract path.
// Upstream: https://github.com/copy/v86 — full provenance in ./PORT.md.

import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  ipToLong,
  formatIp,
  GrowableRingbuffer,
  ETHERTYPE_IPV4,
  ETHERTYPE_IPV6,
  ETHERTYPE_ARP,
  IPV4_PROTO_TCP,
  IPV4_PROTO_UDP,
  IPV4_HEADER_SIZE,
  IPV6_HEADER_SIZE,
  IPV6_NEXT_TCP,
  IPV6_NEXT_UDP,
  IPV6_NEXT_ICMPV6,
  ICMPV6_NEIGHBOR_SOLICIT,
  ICMPV6_NEIGHBOR_ADVERT,
  TCP_HEADER_SIZE,
  MTU_DEFAULT,
  type EthEncoderBuf,
  type PacketSpec,
  type TcpSpec,
  type ParsedPacket,
} from "./codecs.ts";

/** Protocol-specific handlers only consume layers admitted by the frame dispatcher. */
function packetLayer<K extends "arp" | "eth" | "icmp" | "ipv6" | "ipv4" | "udp" | "tcp">(
  packet: ParsedPacket,
  name: K,
): NonNullable<ParsedPacket[K]> {
  const layer = packet[name];
  if (!layer) throw new TypeError(`Packet is missing its ${name} layer`);
  return layer;
}

function byteAt(bytes: Uint8Array, offset: number): number {
  const byte = bytes[offset];
  if (byte === undefined) throw new RangeError(`IP address byte ${String(offset)} is missing`);
  return byte;
}

/* For the complete TCP state diagram see:
 *   https://en.wikipedia.org/wiki/File:Tcp_state_diagram_fixed_new.svg
 * TIME_WAIT is skipped — we transition directly to CLOSED instead.
 */
export const TCP_STATE_CLOSED = "closed";
export const TCP_STATE_SYN_RECEIVED = "syn-received";
export const TCP_STATE_SYN_SENT = "syn-sent";
export const TCP_STATE_SYN_PROBE = "syn-probe";
export const TCP_STATE_ESTABLISHED = "established";
export const TCP_STATE_FIN_WAIT_1 = "fin-wait-1";
export const TCP_STATE_CLOSE_WAIT = "close-wait";
export const TCP_STATE_FIN_WAIT_2 = "fin-wait-2";
export const TCP_STATE_LAST_ACK = "last-ack";
export const TCP_STATE_CLOSING = "closing";

export type TcpState = string;

const EMPTY = new Uint8Array(0);

/** A guest UDP datagram bound off-LAN — the unit the conntrack maps to a Wisp stream. */
export interface UdpDatagram {
  guestMac: Uint8Array;
  guestIp: Uint8Array;
  guestPort: number;
  remoteIp: Uint8Array;
  remotePort: number;
  data: Uint8Array;
}

/**
 * The outward-facing seams the terminator drives. wan.ts supplies these,
 * wiring TCP/UDP flows to the Wisp client. The terminator OWNS the connection
 * table and the encoder buffer; the ctx only carries config + the flow hooks.
 */
export interface WanCtx {
  routerMac: Uint8Array;
  routerIp: Uint8Array;
  /** IPv6 address of the wan router (16 bytes). When set, NDP + IPv6 flows work. */
  routerIp6?: Uint8Array;
  mtu?: number;
  /** The guest LAN subnet — traffic to it (or its broadcast) is NOT uplinked. */
  lan?: { network: Uint8Array; mask: Uint8Array };
  /**
   * Optional IPv6 LAN prefix (network + prefix length). Destinations inside it
   * stay local — never uplinked over Wisp.
   */
  lan6?: { network: Uint8Array; prefixLen: number };
  /** Deliver a finished frame back to the guest (write to the tap). */
  receive(frame: Uint8Array): void;
  /**
   * A guest opened a TCP connection to (destIp:destPort). The handler wires the
   * conn's onData/onClose/onShutdown to a Wisp stream and MUST call conn.accept()
   * synchronously (that registers the conn + sends SYN/ACK).
   */
  onTcpConnect(conn: TCPConnection, destIp: Uint8Array, destPort: number): void;
  /** A guest sent a UDP datagram to an off-LAN destination. */
  onUdpDatagram(dg: UdpDatagram): void;
}

export class Slirp {
  ctx: WanCtx;
  mtu: number;
  ethEncoderBuf: EthEncoderBuf;
  tcpConn: Map<string, TCPConnection> = new Map();

  constructor(ctx: WanCtx) {
    this.ctx = ctx;
    this.mtu = ctx.mtu || MTU_DEFAULT;
    this.ethEncoderBuf = createEthEncoderBuf(this.mtu);
  }

  /** Deliver a serialized frame to the guest. Copies out of the shared scratch buffer. */
  receive(frame: Uint8Array): void {
    this.ctx.receive(new Uint8Array(frame));
  }

  /** Guest → wan: parse a frame off the tap and dispatch it. */
  handleFrame(frame: Uint8Array): void {
    const packet = parseEthernet(frame);
    if (packet.ipv4) {
      if (packet.tcp) {
        this.handleTcp(packet);
      } else if (packet.udp) {
        this.handleUdp(packet);
      }
      // ICMP intentionally dropped: Wisp carries no ICMP (see PORT.md).
    } else if (packet.ipv6) {
      if (packet.tcp) {
        this.handleTcp6(packet);
      } else if (packet.udp) {
        this.handleUdp6(packet);
      } else if (packet.icmp) {
        this.handleIcmp6(packet);
      }
    } else if (packet.arp && packet.arp.oper === 1 && packet.arp.ptype === ETHERTYPE_IPV4) {
      this.handleArp(packet);
    }
  }

  /** wan → guest: inject a UDP reply for a tracked flow (IPv4 or IPv6). */
  deliverUdp(dg: UdpDatagram, replyData: Uint8Array): void {
    const v6 = dg.guestIp.length === 16;
    const reply: PacketSpec = v6
      ? {
          eth: { ethertype: ETHERTYPE_IPV6, src: this.ctx.routerMac, dest: dg.guestMac },
          ipv6: { nextHeader: IPV6_NEXT_UDP, src: dg.remoteIp, dest: dg.guestIp },
          udp: { sport: dg.remotePort, dport: dg.guestPort, data: replyData },
        }
      : {
          eth: { ethertype: ETHERTYPE_IPV4, src: this.ctx.routerMac, dest: dg.guestMac },
          ipv4: { proto: IPV4_PROTO_UDP, src: dg.remoteIp, dest: dg.guestIp },
          udp: { sport: dg.remotePort, dport: dg.guestPort, data: replyData },
        };
    this.receive(makePacket(this.ethEncoderBuf, reply));
  }

  /**
   * True only for off-LAN unicast — the traffic a default gateway forwards.
   * Drops 0.0.0.0/8, multicast/reserved/limited-broadcast (first octet ≥ 224,
   * which includes 255.255.255.255), and anything on the guest LAN subnet
   * (including its directed broadcast). Keeps DHCP/mDNS/link-local local — the
   * bridge floods those to this tap, but they must not be re-originated over
   * Wisp (relays refuse a "connection" to a broadcast address anyway).
   */
  private isForwardable(ip: Uint8Array): boolean {
    if (ip.length !== 4) return false;
    if (byteAt(ip, 0) === 0 || byteAt(ip, 0) >= 224) return false;
    const lan = this.ctx.lan;
    if (lan) {
      if (lan.mask.length !== 4 || lan.network.length !== 4)
        throw new Error("WAN IPv4 LAN configuration must contain four bytes");
      let onLan = true;
      for (let i = 0; i < 4; i++) {
        if (
          (byteAt(ip, i) & byteAt(lan.mask, i)) !==
          (byteAt(lan.network, i) & byteAt(lan.mask, i))
        ) {
          onLan = false;
          break;
        }
      }
      if (onLan) return false;
    }
    return true;
  }

  /**
   * IPv6 analogue of isForwardable. Drops the unspecified address, loopback,
   * link-local, and multicast (NDP is handled separately before this check);
   * also drops destinations inside the configured LAN ULA prefix.
   */
  private isForwardable6(ip: Uint8Array): boolean {
    if (ip.length !== 16) return false;
    // ::/128 unspecified, ::1/128 loopback
    let nonzero = false;
    for (let i = 0; i < 15; i++) if (byteAt(ip, i) !== 0) nonzero = true;
    if (!nonzero && (byteAt(ip, 15) === 0 || byteAt(ip, 15) === 1)) return false;
    // fe80::/10 link-local
    if (byteAt(ip, 0) === 0xfe && (byteAt(ip, 1) & 0xc0) === 0x80) return false;
    // ff00::/8 multicast
    if (byteAt(ip, 0) === 0xff) return false;
    const lan6 = this.ctx.lan6;
    if (lan6 && lan6.network.length === 16) {
      const bytes = lan6.prefixLen >> 3;
      const rem = lan6.prefixLen & 7;
      let onLan = true;
      for (let i = 0; i < bytes; i++) {
        if (byteAt(ip, i) !== byteAt(lan6.network, i)) {
          onLan = false;
          break;
        }
      }
      if (onLan && rem) {
        const mask = (0xff << (8 - rem)) & 0xff;
        if ((byteAt(ip, bytes) & mask) !== (byteAt(lan6.network, bytes) & mask)) onLan = false;
      }
      if (onLan) return false;
    }
    return true;
  }

  private handleArp(packet: ParsedPacket): void {
    const arp = packetLayer(packet, "arp");
    // Answer ONLY for our own gateway IP (10.0.2.2). lwIP owns 10.0.2.1 and
    // other guests own 10.0.2.100+ — proxying those would poison the bridge.
    if (ipToLong(arp.tpa) !== ipToLong(this.ctx.routerIp)) return;

    const reply: PacketSpec = {
      eth: {
        ethertype: ETHERTYPE_ARP,
        src: this.ctx.routerMac,
        dest: packetLayer(packet, "eth").src,
      },
      arp: {
        htype: 1,
        ptype: ETHERTYPE_IPV4,
        oper: 2,
        sha: this.ctx.routerMac,
        spa: arp.tpa,
        tha: packetLayer(packet, "eth").src,
        tpa: arp.spa,
      },
    };
    this.receive(makePacket(this.ethEncoderBuf, reply));
  }

  /** ICMPv6: answer Neighbor Solicitation for our router IPv6; drop the rest. */
  private handleIcmp6(packet: ParsedPacket): void {
    const icmp = packetLayer(packet, "icmp");
    const routerIp6 = this.ctx.routerIp6;
    if (!routerIp6 || icmp.type !== ICMPV6_NEIGHBOR_SOLICIT) return;
    // NS body: 4 reserved + 16 target address (+ optional SLLAO we ignore).
    if (icmp.data.length < 20) return;
    const target = icmp.data.subarray(4, 20);
    for (let i = 0; i < 16; i++) if (target[i] !== routerIp6[i]) return;

    // NA: R+S+O flags, target = our address, TLLAO = our MAC.
    const naBody = new Uint8Array(28);
    naBody[0] = 0xe0; // Router | Solicited | Override
    naBody.set(routerIp6, 4);
    naBody[20] = 2; // Target Link-Layer Address
    naBody[21] = 1; // length in units of 8 octets
    naBody.set(this.ctx.routerMac, 22);

    const reply: PacketSpec = {
      eth: {
        ethertype: ETHERTYPE_IPV6,
        src: this.ctx.routerMac,
        dest: packetLayer(packet, "eth").src,
      },
      ipv6: {
        nextHeader: IPV6_NEXT_ICMPV6,
        src: routerIp6,
        dest: packetLayer(packet, "ipv6").src,
        hopLimit: 255,
      },
      icmp: { type: ICMPV6_NEIGHBOR_ADVERT, code: 0, data: naBody },
    };
    this.receive(makePacket(this.ethEncoderBuf, reply));
  }

  private handleUdp(packet: ParsedPacket): void {
    const ip = packetLayer(packet, "ipv4");
    // Broadcast/multicast/on-LAN UDP (DHCP, mDNS, …) is flooded here by the
    // bridge but stays local — never uplinked.
    if (!this.isForwardable(ip.dest)) return;
    const udp = packetLayer(packet, "udp");
    // Copy every field — the parsed subarrays alias the transient tap frame.
    this.ctx.onUdpDatagram({
      guestMac: new Uint8Array(packetLayer(packet, "eth").src),
      guestIp: new Uint8Array(ip.src),
      guestPort: udp.sport,
      remoteIp: new Uint8Array(ip.dest),
      remotePort: udp.dport,
      data: new Uint8Array(udp.data),
    });
  }

  private handleUdp6(packet: ParsedPacket): void {
    const ip = packetLayer(packet, "ipv6");
    if (!this.isForwardable6(ip.dest)) return;
    const udp = packetLayer(packet, "udp");
    this.ctx.onUdpDatagram({
      guestMac: new Uint8Array(packetLayer(packet, "eth").src),
      guestIp: new Uint8Array(ip.src),
      guestPort: udp.sport,
      remoteIp: new Uint8Array(ip.dest),
      remotePort: udp.dport,
      data: new Uint8Array(udp.data),
    });
  }

  private handleTcp(packet: ParsedPacket): void {
    this.dispatchTcp(
      packet,
      packetLayer(packet, "ipv4").src,
      packetLayer(packet, "ipv4").dest,
      /*v6*/ false,
    );
  }

  private handleTcp6(packet: ParsedPacket): void {
    this.dispatchTcp(
      packet,
      packetLayer(packet, "ipv6").src,
      packetLayer(packet, "ipv6").dest,
      /*v6*/ true,
    );
  }

  private dispatchTcp(packet: ParsedPacket, src: Uint8Array, dest: Uint8Array, v6: boolean): void {
    if (v6 ? !this.isForwardable6(dest) : !this.isForwardable(dest)) return;
    const tcp = packetLayer(packet, "tcp");
    const tuple = `${formatIp(src)}:${String(tcp.sport)}:${formatIp(dest)}:${String(tcp.dport)}`;

    if (tcp.syn && !tcp.ack) {
      // A fresh SYN for a tuple we still hold means the old conn is stale.
      const stale = this.tcpConn.get(tuple);
      stale?.release();
      stale?.onClose();

      const conn = new TCPConnection(this, v6 ? 6 : 4);
      conn.state = TCP_STATE_SYN_RECEIVED;
      conn.tuple = tuple;
      conn.last = packet;

      // Copy the address fields — they alias the NIC TX buffer, so later guest
      // TX would otherwise silently retarget our replies (v86's own warning).
      conn.hsrc = new Uint8Array(packetLayer(packet, "eth").dest);
      conn.psrc = new Uint8Array(dest);
      conn.sport = tcp.dport;
      conn.hdest = new Uint8Array(packetLayer(packet, "eth").src);
      conn.dport = tcp.sport;
      conn.pdest = new Uint8Array(src);

      // The ctx wires the Wisp stream and calls conn.accept() (which registers
      // the conn + sends SYN/ACK), so the tuple is present when we re-check.
      this.ctx.onTcpConnect(conn, conn.psrc, conn.sport);
      if (this.tcpConn.has(tuple)) return;
    }

    if (!this.tcpConn.has(tuple)) {
      // Unknown tuple → reset, mirroring v86's RST construction.
      let bop = tcp.ackn;
      if (tcp.fin || tcp.syn) bop += 1;
      const reply: PacketSpec = v6
        ? {
            eth: {
              ethertype: ETHERTYPE_IPV6,
              src: this.ctx.routerMac,
              dest: packetLayer(packet, "eth").src,
            },
            ipv6: { nextHeader: IPV6_NEXT_TCP, src: dest, dest: src },
            tcp: {
              sport: tcp.dport,
              dport: tcp.sport,
              seq: bop,
              ackn: tcp.seq + (tcp.syn ? 1 : 0),
              winsize: tcp.winsize,
              rst: true,
              ack: tcp.syn,
            },
          }
        : {
            eth: {
              ethertype: ETHERTYPE_IPV4,
              src: this.ctx.routerMac,
              dest: packetLayer(packet, "eth").src,
            },
            ipv4: { proto: IPV4_PROTO_TCP, src: dest, dest: src },
            tcp: {
              sport: tcp.dport,
              dport: tcp.sport,
              seq: bop,
              ackn: tcp.seq + (tcp.syn ? 1 : 0),
              winsize: tcp.winsize,
              rst: true,
              ack: tcp.syn,
            },
          };
      this.receive(makePacket(this.ethEncoderBuf, reply));
      return;
    }

    const connection = this.tcpConn.get(tuple);
    if (!connection) throw new Error("TCP connection disappeared before dispatch");
    connection.process(packet);
  }
}

/**
 * One terminated TCP connection. Ported verbatim in behavior from v86's
 * TCPConnection; the outbound connect()/SYN_PROBE paths are retained for
 * fidelity even though the inbound-only uplink never drives them.
 */
export class TCPConnection {
  net: Slirp;
  mtu: number;
  /** 4 or 6 — selects ethertype + IP header shape for replies. */
  ipVersion: 4 | 6;
  state: TcpState = TCP_STATE_CLOSED;
  send_buffer: GrowableRingbuffer;
  send_chunk_buf: Uint8Array;
  in_active_close = false;
  delayed_send_fin = false;
  delayed_state: TcpState | undefined = undefined;

  // Connection identity + addressing (set by the dispatcher right after new).
  tuple!: string;
  hsrc!: Uint8Array;
  psrc!: Uint8Array;
  sport!: number;
  hdest!: Uint8Array;
  dport!: number;
  pdest!: Uint8Array;

  // Sequence state.
  seq = 0;
  ack = 0;
  start_seq = 0;
  winsize = 0;
  last_received_ackn: number | undefined = undefined;
  pending = false;
  last!: ParsedPacket;

  // Adapter-owned hooks — wan.ts assigns these to bridge the Wisp stream.
  onData: ((data: Uint8Array) => void) | null = null;
  onConnect: (() => void) | null = null;
  onProbe: ((ok: boolean) => void) | null = null;
  onClose: () => void = () => {};
  onShutdown: () => void = () => {};

  constructor(net: Slirp, ipVersion: 4 | 6 = 4) {
    this.net = net;
    this.mtu = net.mtu;
    this.ipVersion = ipVersion;
    const ipHdr = ipVersion === 6 ? IPV6_HEADER_SIZE : IPV4_HEADER_SIZE;
    const IP_PAYLOAD_SIZE = this.mtu - ipHdr;
    const TCP_PAYLOAD_SIZE = IP_PAYLOAD_SIZE - TCP_HEADER_SIZE;
    this.send_buffer = new GrowableRingbuffer(2048, 0);
    this.send_chunk_buf = new Uint8Array(TCP_PAYLOAD_SIZE);
  }

  private ipReply(): PacketSpec & { tcp: TcpSpec } {
    if (this.ipVersion === 6) {
      return {
        eth: { ethertype: ETHERTYPE_IPV6, src: this.hsrc, dest: this.hdest },
        ipv6: { nextHeader: IPV6_NEXT_TCP, src: this.psrc, dest: this.pdest },
        tcp: {
          sport: this.sport,
          dport: this.dport,
          winsize: this.winsize,
          ackn: this.ack,
          seq: this.seq,
          ack: true,
        },
      };
    }
    return {
      eth: { ethertype: ETHERTYPE_IPV4, src: this.hsrc, dest: this.hdest },
      ipv4: { proto: IPV4_PROTO_TCP, src: this.psrc, dest: this.pdest },
      tcp: {
        sport: this.sport,
        dport: this.dport,
        winsize: this.winsize,
        ackn: this.ack,
        seq: this.seq,
        ack: true,
      },
    };
  }

  private packetReply(
    packet: ParsedPacket,
    tcpOptions: Partial<TcpSpec>,
  ): PacketSpec & { tcp: TcpSpec } {
    const tcp = packetLayer(packet, "tcp");
    const replyTcp: TcpSpec = {
      sport: tcp.dport,
      dport: tcp.sport,
      winsize: tcp.winsize,
      ackn: this.ack,
      seq: this.seq,
    };
    Object.assign(replyTcp, tcpOptions);
    const reply = this.ipReply();
    reply.tcp = replyTcp;
    return reply;
  }

  /** Outbound open (unused on the inbound uplink; kept for fidelity). */
  connect(): void {
    this.seq = 1338;
    this.ack = 1;
    this.start_seq = 0;
    this.winsize = 64240;
    if (this.state !== TCP_STATE_SYN_PROBE) {
      this.state = TCP_STATE_SYN_SENT;
    }
    const reply = this.ipReply();
    if (reply.ipv4) reply.ipv4.id = 2345;
    reply.tcp = { sport: this.sport, dport: this.dport, seq: 1337, ackn: 0, winsize: 0, syn: true };
    this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
  }

  /** Complete the inbound handshake: register + reply SYN/ACK, go ESTABLISHED. */
  accept(packet?: ParsedPacket): void {
    packet = packet ?? this.last;
    const tcp = packetLayer(packet, "tcp");
    this.net.tcpConn.set(this.tuple, this);
    this.seq = 1338;
    this.ack = tcp.seq + 1;
    this.start_seq = tcp.seq;
    this.winsize = tcp.winsize;

    const ipHdr = this.ipVersion === 6 ? IPV6_HEADER_SIZE : IPV4_HEADER_SIZE;
    const reply = this.ipReply();
    reply.tcp = {
      sport: this.sport,
      dport: this.dport,
      seq: 1337,
      ackn: this.ack,
      winsize: tcp.winsize,
      syn: true,
      ack: true,
      options: { mss: this.mtu - TCP_HEADER_SIZE - ipHdr },
    };
    this.state = TCP_STATE_ESTABLISHED;
    this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
  }

  process(packet: ParsedPacket): void {
    const tcp = packetLayer(packet, "tcp");
    const tcpData = packet.tcp_data ?? EMPTY;
    this.last = packet;

    if (this.state === TCP_STATE_CLOSED) {
      const reply = this.packetReply(packet, { rst: true });
      this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
      return;
    } else if (tcp.rst) {
      if (this.state === TCP_STATE_SYN_PROBE) {
        this.onProbe?.(false);
        this.release();
        return;
      }
      this.onClose();
      this.release();
      return;
    } else if (tcp.syn) {
      if (this.state === TCP_STATE_SYN_SENT && tcp.ack) {
        this.ack = tcp.seq + 1;
        this.start_seq = tcp.seq;
        this.last_received_ackn = tcp.ackn;

        const reply = this.ipReply();
        this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
        this.state = TCP_STATE_ESTABLISHED;
        this.onConnect?.();
      } else if (this.state === TCP_STATE_SYN_PROBE && tcp.ack) {
        this.onProbe?.(true);
        const reply = this.packetReply(packet, { rst: true });
        this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
        this.release();
      }
      // An unexpected SYN (or SYN payload) is dropped silently.
      return;
    }

    if (tcp.ack) {
      if (this.state === TCP_STATE_SYN_RECEIVED) {
        this.state = TCP_STATE_ESTABLISHED;
      } else if (this.state === TCP_STATE_FIN_WAIT_1) {
        if (!tcp.fin) {
          // FIN+ACK in FIN_WAIT_1 is handled in the FIN block below.
          this.state = TCP_STATE_FIN_WAIT_2;
        }
      } else if (this.state === TCP_STATE_CLOSING || this.state === TCP_STATE_LAST_ACK) {
        this.release();
        return;
      }
    }

    if (this.last_received_ackn === undefined) {
      this.last_received_ackn = tcp.ackn;
    } else {
      const n_ack = tcp.ackn - this.last_received_ackn;
      if (n_ack > 0) {
        this.last_received_ackn = tcp.ackn;
        this.send_buffer.remove(n_ack);
        this.seq += n_ack;
        this.pending = false;

        if (this.delayed_send_fin && !this.send_buffer.length) {
          this.delayed_send_fin = false;
          if (this.delayed_state === undefined) throw new Error("Delayed FIN has no target state");
          this.state = this.delayed_state;
          const reply = this.ipReply();
          reply.tcp.fin = true;
          this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
          return;
        }
      } else if (n_ack < 0) {
        // ack underflow → reset (matches v86; not a 32-bit wrap in practice).
        const reply = this.packetReply(packet, { rst: true });
        this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
        this.onClose();
        this.release();
        return;
      }
    }

    if (tcp.fin && this.ack !== tcp.seq) {
      // A retransmitted FIN must not consume sequence space or close the
      // receive side again while the connection is in CLOSE_WAIT.
      const reply = this.packetReply(packet, { ack: true });
      this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
    } else if (tcp.fin) {
      if (this.state === TCP_STATE_ESTABLISHED && tcpData.length > 0) {
        this.ack += tcpData.length;
        this.onData?.(tcpData);
      }
      ++this.ack; // FIN consumes one sequence number
      const reply = this.packetReply(packet, {});
      if (this.state === TCP_STATE_ESTABLISHED) {
        reply.tcp.ack = true;
        this.state = TCP_STATE_CLOSE_WAIT;
        this.onShutdown();
      } else if (this.state === TCP_STATE_FIN_WAIT_1) {
        if (tcp.ack) {
          this.release();
        } else {
          this.state = TCP_STATE_CLOSING;
        }
        reply.tcp.ack = true;
      } else if (this.state === TCP_STATE_FIN_WAIT_2) {
        this.release();
        reply.tcp.ack = true;
      } else {
        this.release();
        this.onClose();
        reply.tcp.rst = true;
      }
      this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
    } else if (this.ack !== tcp.seq) {
      // Wrong seq (incl. TCP keep-alives, SEG.SEQ = SND.NXT-1) → bare ACK.
      const reply = this.packetReply(packet, { ack: true });
      this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
    } else if (tcp.ack && tcpData.length > 0) {
      this.ack += tcpData.length;
      const reply = this.ipReply();
      this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
      this.onData?.(tcpData);
    }

    this.pump();
  }

  write(data: Uint8Array): void {
    if (!this.in_active_close) {
      this.send_buffer.write(data);
    }
    this.pump();
  }

  writev(data_array: Uint8Array[]): void {
    if (!this.in_active_close) {
      for (const data of data_array) {
        this.send_buffer.write(data);
      }
    }
    this.pump();
  }

  close(): void {
    if (!this.in_active_close) {
      this.in_active_close = true;
      let next_state: TcpState;
      if (this.state === TCP_STATE_ESTABLISHED || this.state === TCP_STATE_SYN_RECEIVED) {
        next_state = TCP_STATE_FIN_WAIT_1;
      } else if (this.state === TCP_STATE_CLOSE_WAIT) {
        next_state = TCP_STATE_LAST_ACK;
      } else {
        this.release();
        return;
      }

      if (this.send_buffer.length || this.pending) {
        this.delayed_send_fin = true;
        this.delayed_state = next_state;
      } else {
        this.state = next_state;
        const reply = this.ipReply();
        reply.tcp.fin = true;
        this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
      }
    }
    this.pump();
  }

  release(): void {
    this.state = TCP_STATE_CLOSED;
    // A new connection may have the same two ends by now
    if (this.net.tcpConn.get(this.tuple) === this) this.net.tcpConn.delete(this.tuple);
  }

  private pump(): void {
    if (this.send_buffer.length && !this.pending) {
      const data = this.send_chunk_buf;
      const n_ready = this.send_buffer.peek(data);
      const reply = this.ipReply();
      reply.tcp.psh = true;
      reply.tcp_data = data.subarray(0, n_ready);
      this.net.receive(makePacket(this.net.ethEncoderBuf, reply));
      this.pending = true;
    }
  }
}
