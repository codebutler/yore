// nat.ts — L3 SNAT/masquerade and stateful return-flow filter at the Tailscale TUN.
//
// Host-originated packets (lwIP's hostConnect/hostUdpConnect/ping) already carry
// the node's Tailscale IP as their source address, so they pass through untouched
// (while recording a return-flow entry).
//
// Guest-originated packets (Linux/v86 VMs on 10.0.2.x or the keyed LAN /64) have
// a LAN source address that remote Tailscale peers cannot route back to without
// an approved subnet router. This module SNATs outbound guest TCP/UDP/ICMP(v6)
// packets to the node's Tailscale IP with an ephemeral port/identifier, and
// reverses the translation on returning packets.
//
// Pure and headless-safe: operates solely on raw IPv4/IPv6 Uint8Array packets.

import {
  IPV4_PROTO_ICMP,
  IPV4_PROTO_TCP,
  IPV4_PROTO_UDP,
  IPV6_NEXT_ICMPV6,
  IPV6_NEXT_TCP,
  IPV6_NEXT_UDP,
  ICMPV6_ECHO_REQUEST,
  ICMPV6_ECHO_REPLY,
  parseIp,
  parseIpv6Text,
} from "../wan/codecs.ts";

const ICMPV4_ECHO_REQUEST = 8;
const ICMPV4_ECHO_REPLY = 0;

const TCP_FIN = 0x01;
const TCP_RST = 0x04;

const NAT_PORT_MIN = 49152;
const NAT_PORT_MAX = 65535;
const NAT_PORT_SPAN = NAT_PORT_MAX - NAT_PORT_MIN + 1;

const TCP_TTL_MS = 5 * 60_000;
const TCP_CLOSING_TTL_MS = 30_000;
const UDP_TTL_MS = 60_000;
const ICMP_TTL_MS = 30_000;
const MAX_ENTRIES = 4096;

export type OpenPortCheck = (protocol: "tcp" | "udp", port: number) => boolean;

export type InboundDecision =
  | {
      readonly action: "deliver";
      readonly packet: Uint8Array;
      readonly kind: "guest-reply" | "host-reply" | "host-inbound";
    }
  | { readonly action: "drop"; readonly reason: string };

interface NatMapping {
  readonly version: 4 | 6;
  readonly proto: number;
  readonly guestIp: Uint8Array;
  readonly guestId: number; // source port (TCP/UDP) or echo identifier (ICMP)
  readonly mappedId: number;
  readonly peerIp: Uint8Array;
  readonly peerPort: number; // dest port (TCP/UDP) or 0 (ICMP)
  readonly forwardKey: string;
  readonly reverseKey: string;
  expiresAt: number;
}

interface HostFlow {
  expiresAt: number;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function ipKey(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

function readU16(buf: Uint8Array, off: number): number {
  return ((buf[off] ?? 0) << 8) | (buf[off + 1] ?? 0);
}

function writeU16(buf: Uint8Array, off: number, val: number): void {
  buf[off] = (val >>> 8) & 0xff;
  buf[off + 1] = val & 0xff;
}

function foldChecksum(sum: number): number {
  while (sum >>> 16) {
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  return ~sum & 0xffff;
}

function sumBytes(buf: Uint8Array, start: number, end: number): number {
  let sum = 0;
  let i = start;
  while (i + 1 < end) {
    sum += ((buf[i] ?? 0) << 8) | (buf[i + 1] ?? 0);
    i += 2;
  }
  if (i < end) {
    sum += (buf[i] ?? 0) << 8;
  }
  return sum;
}

/** Recompute IPv4 header checksum in place. */
export function updateIpv4HeaderChecksum(pkt: Uint8Array, ihl: number): void {
  writeU16(pkt, 10, 0);
  writeU16(pkt, 10, foldChecksum(sumBytes(pkt, 0, ihl)));
}

/** Recompute IPv4 L4 checksum (TCP/UDP/ICMP) in place. */
export function updateIpv4L4Checksum(pkt: Uint8Array, ihl: number, proto: number): void {
  const totalLen = Math.min(pkt.length, readU16(pkt, 2));
  const l4Len = totalLen - ihl;
  if (l4Len <= 0) return;

  if (proto === IPV4_PROTO_ICMP) {
    if (l4Len < 4) return;
    writeU16(pkt, ihl + 2, 0);
    writeU16(pkt, ihl + 2, foldChecksum(sumBytes(pkt, ihl, totalLen)));
    return;
  }

  if (proto === IPV4_PROTO_TCP) {
    if (l4Len < 20) return;
    writeU16(pkt, ihl + 16, 0);
    let sum = sumBytes(pkt, 12, 20) + proto + l4Len + sumBytes(pkt, ihl, totalLen);
    writeU16(pkt, ihl + 16, foldChecksum(sum));
    return;
  }

  if (proto === IPV4_PROTO_UDP) {
    if (l4Len < 8) return;
    writeU16(pkt, ihl + 6, 0);
    const sum = sumBytes(pkt, 12, 20) + proto + l4Len + sumBytes(pkt, ihl, totalLen);
    const csum = foldChecksum(sum);
    // RFC 768: 0x0000 means no checksum; transmit 0xFFFF instead.
    writeU16(pkt, ihl + 6, csum === 0 ? 0xffff : csum);
  }
}

/** Recompute IPv6 L4 checksum (TCP/UDP/ICMPv6) in place. */
export function updateIpv6L4Checksum(pkt: Uint8Array, nextHeader: number): void {
  const payloadLen = Math.min(pkt.length - 40, readU16(pkt, 4));
  if (payloadLen <= 0) return;
  const end = 40 + payloadLen;

  let csumOffset = -1;
  if (nextHeader === IPV6_NEXT_TCP && payloadLen >= 20) csumOffset = 40 + 16;
  else if (nextHeader === IPV6_NEXT_UDP && payloadLen >= 8) csumOffset = 40 + 6;
  else if (nextHeader === IPV6_NEXT_ICMPV6 && payloadLen >= 4) csumOffset = 40 + 2;
  if (csumOffset < 0) return;

  writeU16(pkt, csumOffset, 0);
  const pseudo =
    sumBytes(pkt, 8, 40) + ((payloadLen >>> 16) & 0xffff) + (payloadLen & 0xffff) + nextHeader;
  const csum = foldChecksum(pseudo + sumBytes(pkt, 40, end));
  writeU16(pkt, csumOffset, nextHeader === IPV6_NEXT_UDP && csum === 0 ? 0xffff : csum);
}

interface ParsedL3L4 {
  readonly version: 4 | 6;
  readonly ihl: number;
  readonly proto: number;
  readonly src: Uint8Array;
  readonly dest: Uint8Array;
  readonly srcId: number;
  readonly destId: number;
  readonly isIcmpRequest: boolean;
  readonly isIcmpReply: boolean;
  readonly tcpFlags: number;
}

function parsePacket(pkt: Uint8Array): ParsedL3L4 | null {
  if (pkt.length < 20) return null;
  const version = (pkt[0] ?? 0) >>> 4;

  if (version === 4) {
    const ihl = ((pkt[0] ?? 0) & 0x0f) * 4;
    if (ihl < 20 || pkt.length < ihl) return null;
    const totalLen = readU16(pkt, 2);
    if (totalLen < ihl || totalLen > pkt.length) return null;
    const proto = pkt[9] ?? 0;
    const src = pkt.subarray(12, 16);
    const dest = pkt.subarray(16, 20);
    const l4Len = totalLen - ihl;

    if (proto === IPV4_PROTO_TCP) {
      if (l4Len < 20) return null;
      return {
        version: 4,
        ihl,
        proto,
        src,
        dest,
        srcId: readU16(pkt, ihl),
        destId: readU16(pkt, ihl + 2),
        isIcmpRequest: false,
        isIcmpReply: false,
        tcpFlags: pkt[ihl + 13] ?? 0,
      };
    }
    if (proto === IPV4_PROTO_UDP) {
      if (l4Len < 8) return null;
      return {
        version: 4,
        ihl,
        proto,
        src,
        dest,
        srcId: readU16(pkt, ihl),
        destId: readU16(pkt, ihl + 2),
        isIcmpRequest: false,
        isIcmpReply: false,
        tcpFlags: 0,
      };
    }
    if (proto === IPV4_PROTO_ICMP) {
      if (l4Len < 8) return null;
      const type = pkt[ihl] ?? 0;
      const echoId = readU16(pkt, ihl + 4);
      return {
        version: 4,
        ihl,
        proto,
        src,
        dest,
        srcId: echoId,
        destId: echoId,
        isIcmpRequest: type === ICMPV4_ECHO_REQUEST,
        isIcmpReply: type === ICMPV4_ECHO_REPLY,
        tcpFlags: 0,
      };
    }
    return null;
  }

  if (version === 6) {
    if (pkt.length < 40) return null;
    const payloadLen = readU16(pkt, 4);
    if (40 + payloadLen > pkt.length) return null;
    const proto = pkt[6] ?? 0;
    const src = pkt.subarray(8, 24);
    const dest = pkt.subarray(24, 40);

    if (proto === IPV6_NEXT_TCP) {
      if (payloadLen < 20) return null;
      return {
        version: 6,
        ihl: 40,
        proto,
        src,
        dest,
        srcId: readU16(pkt, 40),
        destId: readU16(pkt, 42),
        isIcmpRequest: false,
        isIcmpReply: false,
        tcpFlags: pkt[40 + 13] ?? 0,
      };
    }
    if (proto === IPV6_NEXT_UDP) {
      if (payloadLen < 8) return null;
      return {
        version: 6,
        ihl: 40,
        proto,
        src,
        dest,
        srcId: readU16(pkt, 40),
        destId: readU16(pkt, 42),
        isIcmpRequest: false,
        isIcmpReply: false,
        tcpFlags: 0,
      };
    }
    if (proto === IPV6_NEXT_ICMPV6) {
      if (payloadLen < 8) return null;
      const type = pkt[40] ?? 0;
      const echoId = readU16(pkt, 44);
      return {
        version: 6,
        ihl: 40,
        proto,
        src,
        dest,
        srcId: echoId,
        destId: echoId,
        isIcmpRequest: type === ICMPV6_ECHO_REQUEST,
        isIcmpReply: type === ICMPV6_ECHO_REPLY,
        tcpFlags: 0,
      };
    }
    return null;
  }

  return null;
}

function ttlFor(proto: number, tcpFlags: number): number {
  if (proto === IPV4_PROTO_ICMP || proto === IPV6_NEXT_ICMPV6) return ICMP_TTL_MS;
  if (proto === IPV4_PROTO_UDP) return UDP_TTL_MS;
  return tcpFlags & TCP_FIN ? TCP_CLOSING_TTL_MS : TCP_TTL_MS;
}

export class TailscaleNat {
  private selfIp4: Uint8Array | null = null;
  private selfIp6: Uint8Array | null = null;
  private nextPort = NAT_PORT_MIN;
  private readonly byForward = new Map<string, NatMapping>();
  private readonly byReverse = new Map<string, NatMapping>();
  private readonly hostFlows = new Map<string, HostFlow>();

  constructor(private readonly options: { now?: () => number } = {}) {}

  setSelfAddresses(ipv4: string | null, ipv6: string | null): void {
    const next4 = ipv4 ? parseIp(ipv4) : null;
    const next6 = ipv6 ? parseIpv6Text(ipv6) : null;
    const changed4 =
      (this.selfIp4 === null) !== (next4 === null) ||
      (this.selfIp4 !== null && next4 !== null && !bytesEqual(this.selfIp4, next4));
    const changed6 =
      (this.selfIp6 === null) !== (next6 === null) ||
      (this.selfIp6 !== null && next6 !== null && !bytesEqual(this.selfIp6, next6));
    this.selfIp4 = next4;
    this.selfIp6 = next6;
    if (changed4 || changed6) {
      this.clear();
    }
  }

  /**
   * Process an outbound packet leaving lwIP's Tailscale TUN toward WireGuard.
   * Returns the packet to send (possibly SNATed), or null if dropped.
   */
  outbound(raw: Uint8Array): Uint8Array | null {
    const parsed = parsePacket(raw);
    if (!parsed) return null;
    const selfIp = parsed.version === 4 ? this.selfIp4 : this.selfIp6;
    if (!selfIp) return null;

    const now = this.now();
    this.prune(now);

    const isIcmp = parsed.proto === IPV4_PROTO_ICMP || parsed.proto === IPV6_NEXT_ICMPV6;

    // 1. Host-originated packet: already sourced from our Tailscale IP.
    if (bytesEqual(parsed.src, selfIp)) {
      const flowKey = this.hostReturnKey(
        parsed.version,
        parsed.proto,
        parsed.dest,
        isIcmp ? 0 : parsed.destId,
        parsed.srcId,
      );
      if (parsed.proto === IPV4_PROTO_TCP && parsed.tcpFlags & TCP_RST) {
        this.hostFlows.delete(flowKey);
      } else {
        this.hostFlows.delete(flowKey);
        this.hostFlows.set(flowKey, { expiresAt: now + ttlFor(parsed.proto, parsed.tcpFlags) });
        this.enforceHostFlowLimit();
      }
      return raw;
    }

    // 2. Guest-originated packet: SNAT source IP + port/echoId to our Tailscale IP.
    if (isIcmp && !parsed.isIcmpRequest) {
      // Only masquerade guest echo requests (drop unsolicited ICMP errors/replies).
      return null;
    }

    const peerPort = isIcmp ? 0 : parsed.destId;
    const fwdKey = `${String(parsed.version)}:${String(parsed.proto)}:${ipKey(parsed.src)}:${String(parsed.srcId)}:${ipKey(parsed.dest)}:${String(peerPort)}`;

    let mapping = this.byForward.get(fwdKey);
    if (!mapping) {
      const mappedId = this.allocatePort(parsed.version, parsed.proto, parsed.dest, peerPort);
      if (mappedId === null) return null;
      const revKey = this.natReverseKey(
        parsed.version,
        parsed.proto,
        parsed.dest,
        peerPort,
        mappedId,
      );
      mapping = {
        version: parsed.version,
        proto: parsed.proto,
        guestIp: new Uint8Array(parsed.src),
        guestId: parsed.srcId,
        mappedId,
        peerIp: new Uint8Array(parsed.dest),
        peerPort,
        forwardKey: fwdKey,
        reverseKey: revKey,
        expiresAt: now + ttlFor(parsed.proto, parsed.tcpFlags),
      };
      this.byForward.set(fwdKey, mapping);
      this.byReverse.set(revKey, mapping);
      this.enforceNatLimit();
    } else if (parsed.proto === IPV4_PROTO_TCP && parsed.tcpFlags & TCP_RST) {
      this.deleteMapping(mapping);
    } else {
      mapping.expiresAt = now + ttlFor(parsed.proto, parsed.tcpFlags);
    }

    const out = new Uint8Array(raw);
    if (parsed.version === 4) {
      out.set(selfIp, 12);
      if (isIcmp) {
        writeU16(out, parsed.ihl + 4, mapping.mappedId);
      } else {
        writeU16(out, parsed.ihl, mapping.mappedId);
      }
      updateIpv4HeaderChecksum(out, parsed.ihl);
      updateIpv4L4Checksum(out, parsed.ihl, parsed.proto);
    } else {
      out.set(selfIp, 8);
      if (isIcmp) {
        writeU16(out, 44, mapping.mappedId);
      } else {
        writeU16(out, 40, mapping.mappedId);
      }
      updateIpv6L4Checksum(out, parsed.proto);
    }
    return out;
  }

  /**
   * Process an inbound decrypted packet arriving from WireGuard toward lwIP.
   */
  inbound(raw: Uint8Array, openPort: OpenPortCheck): InboundDecision {
    const parsed = parsePacket(raw);
    if (!parsed) return { action: "drop", reason: "unsupported or malformed packet" };
    const selfIp = parsed.version === 4 ? this.selfIp4 : this.selfIp6;
    if (!selfIp) return { action: "drop", reason: "no tailscale address" };

    // Only accept packets addressed to our own Tailscale IP.
    if (!bytesEqual(parsed.dest, selfIp)) {
      return { action: "drop", reason: "destination is not this node" };
    }

    const now = this.now();
    this.prune(now);

    const isIcmp = parsed.proto === IPV4_PROTO_ICMP || parsed.proto === IPV6_NEXT_ICMPV6;

    // 1. Check guest NAT return mapping first.
    if (!isIcmp || parsed.isIcmpReply) {
      const peerPort = isIcmp ? 0 : parsed.srcId;
      const revKey = this.natReverseKey(
        parsed.version,
        parsed.proto,
        parsed.src,
        peerPort,
        parsed.destId,
      );
      const mapping = this.byReverse.get(revKey);
      if (mapping) {
        if (isIcmp || (parsed.proto === IPV4_PROTO_TCP && parsed.tcpFlags & TCP_RST)) {
          this.deleteMapping(mapping);
        } else {
          mapping.expiresAt = now + ttlFor(parsed.proto, parsed.tcpFlags);
        }
        const out = new Uint8Array(raw);
        if (parsed.version === 4) {
          out.set(mapping.guestIp, 16);
          if (isIcmp) {
            writeU16(out, parsed.ihl + 4, mapping.guestId);
          } else {
            writeU16(out, parsed.ihl + 2, mapping.guestId);
          }
          updateIpv4HeaderChecksum(out, parsed.ihl);
          updateIpv4L4Checksum(out, parsed.ihl, parsed.proto);
        } else {
          out.set(mapping.guestIp, 24);
          if (isIcmp) {
            writeU16(out, 44, mapping.guestId);
          } else {
            writeU16(out, 42, mapping.guestId);
          }
          updateIpv6L4Checksum(out, parsed.proto);
        }
        return { action: "deliver", packet: out, kind: "guest-reply" };
      }
    }

    // 2. Check host outbound return flow.
    if (!isIcmp || parsed.isIcmpReply) {
      const flowKey = this.hostReturnKey(
        parsed.version,
        parsed.proto,
        parsed.src,
        isIcmp ? 0 : parsed.srcId,
        parsed.destId,
      );
      const flow = this.hostFlows.get(flowKey);
      if (flow) {
        if (isIcmp || (parsed.proto === IPV4_PROTO_TCP && parsed.tcpFlags & TCP_RST)) {
          this.hostFlows.delete(flowKey);
        } else {
          flow.expiresAt = now + ttlFor(parsed.proto, parsed.tcpFlags);
        }
        return { action: "deliver", packet: raw, kind: "host-reply" };
      }
    }

    // 3. Unsolicited inbound to this node: permit ICMP echo request (ping) and
    //    ports explicitly allowed for the "tailnet" opener in reach.ts.
    if (isIcmp && parsed.isIcmpRequest) {
      return { action: "deliver", packet: raw, kind: "host-inbound" };
    }
    if (parsed.proto === IPV4_PROTO_TCP && openPort("tcp", parsed.destId)) {
      return { action: "deliver", packet: raw, kind: "host-inbound" };
    }
    if (parsed.proto === IPV4_PROTO_UDP && openPort("udp", parsed.destId)) {
      return { action: "deliver", packet: raw, kind: "host-inbound" };
    }

    return { action: "drop", reason: "port is not open to tailnet" };
  }

  clear(): void {
    this.byForward.clear();
    this.byReverse.clear();
    this.hostFlows.clear();
  }

  get natSize(): number {
    this.prune(this.now());
    return this.byForward.size;
  }

  get hostFlowSize(): number {
    this.prune(this.now());
    return this.hostFlows.size;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private natReverseKey(
    version: 4 | 6,
    proto: number,
    peerIp: Uint8Array,
    peerPort: number,
    mappedId: number,
  ): string {
    return `${String(version)}:${String(proto)}:${ipKey(peerIp)}:${String(peerPort)}:${String(mappedId)}`;
  }

  private hostReturnKey(
    version: 4 | 6,
    proto: number,
    peerIp: Uint8Array,
    peerPort: number,
    localId: number,
  ): string {
    return `${String(version)}:${String(proto)}:${ipKey(peerIp)}:${String(peerPort)}:${String(localId)}`;
  }

  private allocatePort(
    version: 4 | 6,
    proto: number,
    peerIp: Uint8Array,
    peerPort: number,
  ): number | null {
    for (let i = 0; i < NAT_PORT_SPAN; i++) {
      const candidate = this.nextPort;
      this.nextPort = candidate >= NAT_PORT_MAX ? NAT_PORT_MIN : candidate + 1;
      const revKey = this.natReverseKey(version, proto, peerIp, peerPort, candidate);
      const hostKey = this.hostReturnKey(version, proto, peerIp, peerPort, candidate);
      if (!this.byReverse.has(revKey) && !this.hostFlows.has(hostKey)) {
        return candidate;
      }
    }
    return null;
  }

  private deleteMapping(mapping: NatMapping): void {
    this.byForward.delete(mapping.forwardKey);
    this.byReverse.delete(mapping.reverseKey);
  }

  private prune(now: number): void {
    for (const mapping of this.byForward.values()) {
      if (mapping.expiresAt <= now) this.deleteMapping(mapping);
    }
    for (const [key, flow] of this.hostFlows) {
      if (flow.expiresAt <= now) this.hostFlows.delete(key);
    }
  }

  private enforceNatLimit(): void {
    while (this.byForward.size > MAX_ENTRIES) {
      const oldest = this.byForward.values().next().value;
      if (!oldest) return;
      this.deleteMapping(oldest);
    }
  }

  private enforceHostFlowLimit(): void {
    while (this.hostFlows.size > MAX_ENTRIES) {
      const oldest = this.hostFlows.keys().next().value;
      if (oldest === undefined) return;
      this.hostFlows.delete(oldest);
    }
  }
}
