// codecs.ts — Ethernet/IPv4/IPv6/TCP/UDP/ARP/ICMP(v6) frame parse+write, the
// internet checksum, and a growable ring buffer. Pure and headless-safe: no DOM,
// no WebSocket, nothing touched at module load beyond TextEncoder/DataView — so
// `bun test` imports it directly.
//
// PORTED FROM v86 (BSD-2-Clause, © 2012 The v86 contributors),
// src/browser/fake_network.js. Behavior is preserved; the port drops the
// DHCP/DNS/NTP sub-protocol codecs (lwIP owns those on the LAN — see
// ./PORT.md), converts to strict TypeScript, and renames to camelCase.
// IPv6 (+ ICMPv6 NDP) is net-new over upstream, which only logged
// "Unimplemented: ipv6". Upstream: https://github.com/copy/v86 — full
// provenance in ./PORT.md.

// https://www.iana.org/assignments/ieee-802-numbers/ieee-802-numbers.xhtml
export const ETHERTYPE_IPV4 = 0x0800;
export const ETHERTYPE_ARP = 0x0806;
export const ETHERTYPE_IPV6 = 0x86dd;

function byteAt(bytes: Uint8Array, index: number): number {
  const byte = bytes[index];
  if (byte === undefined) throw new RangeError(`Packet byte ${String(index)} is missing`);
  return byte;
}

function requiredAt<T>(values: ArrayLike<T>, index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return value;
}

export const IPV4_PROTO_ICMP = 1;
export const IPV4_PROTO_TCP = 6;
export const IPV4_PROTO_UDP = 17;

/** IPv6 Next Header values that share the IPv4 protocol number space. */
export const IPV6_NEXT_TCP = 6;
export const IPV6_NEXT_UDP = 17;
export const IPV6_NEXT_ICMPV6 = 58;

export const ICMPV6_ECHO_REQUEST = 128;
export const ICMPV6_ECHO_REPLY = 129;
export const ICMPV6_ROUTER_SOLICIT = 133;
export const ICMPV6_ROUTER_ADVERT = 134;
export const ICMPV6_NEIGHBOR_SOLICIT = 135;
export const ICMPV6_NEIGHBOR_ADVERT = 136;

export const ETH_HEADER_SIZE = 14;
const ETH_PAYLOAD_OFFSET = ETH_HEADER_SIZE;
export const MTU_DEFAULT = 1500;
const ETH_TRAILER_SIZE = 4;
export const IPV4_HEADER_SIZE = 20;
export const IPV6_HEADER_SIZE = 40;
const IPV4_PAYLOAD_OFFSET = ETH_PAYLOAD_OFFSET + IPV4_HEADER_SIZE;
const IPV6_PAYLOAD_OFFSET = ETH_PAYLOAD_OFFSET + IPV6_HEADER_SIZE;
const UDP_HEADER_SIZE = 8;
const UDP_PAYLOAD_OFFSET = IPV4_PAYLOAD_OFFSET + UDP_HEADER_SIZE;
export const TCP_HEADER_SIZE = 20;
const ICMP_HEADER_SIZE = 4;

// ---------------------------------------------------------------------------
// Parsed-header shapes (subarrays alias the source frame; copy before reuse).
// ---------------------------------------------------------------------------

export interface EthHeader {
  ethertype: number;
  dest: Uint8Array;
  src: Uint8Array;
}

export interface ArpHeader {
  htype: number;
  ptype: number;
  oper: number;
  sha: Uint8Array;
  spa: Uint8Array;
  tha: Uint8Array;
  tpa: Uint8Array;
}

export interface Ipv4Header {
  version: number;
  ihl: number;
  tos: number;
  len: number;
  ttl: number;
  proto: number;
  ip_checksum: number;
  src: Uint8Array;
  dest: Uint8Array;
}

export interface Ipv6Header {
  version: number;
  trafficClass: number;
  flowLabel: number;
  payloadLength: number;
  nextHeader: number;
  hopLimit: number;
  src: Uint8Array;
  dest: Uint8Array;
}

export interface TcpHeader {
  sport: number;
  dport: number;
  seq: number;
  ackn: number;
  doff: number;
  winsize: number;
  checksum: number;
  urgent: number;
  fin: boolean;
  syn: boolean;
  rst: boolean;
  psh: boolean;
  ack: boolean;
  urg: boolean;
  ece: boolean;
  cwr: boolean;
}

export interface UdpHeader {
  sport: number;
  dport: number;
  len: number;
  checksum: number;
  data: Uint8Array;
}

export interface IcmpHeader {
  type: number;
  code: number;
  checksum: number;
  data: Uint8Array;
}

export interface ParsedPacket {
  eth?: EthHeader;
  arp?: ArpHeader;
  ipv4?: Ipv4Header;
  ipv6?: Ipv6Header;
  tcp?: TcpHeader;
  tcp_data?: Uint8Array;
  udp?: UdpHeader;
  icmp?: IcmpHeader;
}

// ---------------------------------------------------------------------------
// Write specs (what makePacket serializes).
// ---------------------------------------------------------------------------

export interface EthSpec {
  ethertype: number;
  src: Uint8Array;
  dest: Uint8Array;
}

export interface ArpSpec {
  htype: number;
  ptype: number;
  oper: number;
  sha: Uint8Array;
  spa: Uint8Array;
  tha: Uint8Array;
  tpa: Uint8Array;
}

export interface Ipv4Spec {
  proto: number;
  src: Uint8Array;
  dest: Uint8Array;
  id?: number;
  tos?: number;
  ttl?: number;
}

export interface Ipv6Spec {
  nextHeader: number;
  src: Uint8Array;
  dest: Uint8Array;
  hopLimit?: number;
  trafficClass?: number;
  flowLabel?: number;
}

export interface TcpSpec {
  sport: number;
  dport: number;
  seq: number;
  ackn: number;
  winsize: number;
  fin?: boolean;
  syn?: boolean;
  rst?: boolean;
  psh?: boolean;
  ack?: boolean;
  urg?: boolean;
  ece?: boolean;
  cwr?: boolean;
  urgent?: number;
  options?: { mss?: number };
}

export interface UdpSpec {
  sport: number;
  dport: number;
  data: Uint8Array;
}

export interface IcmpSpec {
  type: number;
  code: number;
  data: Uint8Array;
}

export interface PacketSpec {
  eth: EthSpec;
  arp?: ArpSpec;
  ipv4?: Ipv4Spec;
  ipv6?: Ipv6Spec;
  tcp?: TcpSpec;
  tcp_data?: Uint8Array;
  udp?: UdpSpec;
  icmp?: IcmpSpec;
}

// ---------------------------------------------------------------------------
// GrowableRingbuffer — the TCP send buffer's backing store.
// ---------------------------------------------------------------------------

export class GrowableRingbuffer {
  maximum_capacity: number;
  tail: number;
  head: number;
  length: number;
  buffer: Uint8Array;

  constructor(initial_capacity: number, maximum_capacity: number) {
    initial_capacity = Math.min(initial_capacity, 16);
    this.maximum_capacity = maximum_capacity ? Math.max(maximum_capacity, initial_capacity) : 0;
    this.tail = 0;
    this.head = 0;
    this.length = 0;
    this.buffer = new Uint8Array(initial_capacity);
  }

  write(src_array: Uint8Array) {
    const src_length = src_array.length;
    const total_length = this.length + src_length;
    let capacity = this.buffer.length;
    if (capacity < total_length) {
      while (capacity < total_length) {
        capacity *= 2;
      }
      if (this.maximum_capacity && capacity > this.maximum_capacity) {
        throw new Error("stream capacity overflow in GrowableRingbuffer.write(), package dropped");
      }
      const new_buffer = new Uint8Array(capacity);
      this.peek(new_buffer);
      this.tail = 0;
      this.head = this.length;
      this.buffer = new_buffer;
    }
    const buffer = this.buffer;

    const new_head = this.head + src_length;
    if (new_head > capacity) {
      const i_split = capacity - this.head;
      buffer.set(src_array.subarray(0, i_split), this.head);
      buffer.set(src_array.subarray(i_split));
    } else {
      buffer.set(src_array, this.head);
    }
    this.head = new_head % capacity;
    this.length += src_length;
  }

  peek(dst_array: Uint8Array) {
    const length = Math.min(this.length, dst_array.length);
    if (length) {
      const buffer = this.buffer;
      const capacity = buffer.length;
      const new_tail = this.tail + length;
      if (new_tail > capacity) {
        const buf_len_left = new_tail % capacity;
        const buf_len_right = capacity - this.tail;
        dst_array.set(buffer.subarray(this.tail));
        dst_array.set(buffer.subarray(0, buf_len_left), buf_len_right);
      } else {
        dst_array.set(buffer.subarray(this.tail, new_tail));
      }
    }
    return length;
  }

  remove(length: number) {
    if (length > this.length) {
      length = this.length;
    }
    if (length) {
      this.tail = (this.tail + length) % this.buffer.length;
      this.length -= length;
    }
    return length;
  }
}

// ---------------------------------------------------------------------------
// Encoder scratch buffer — one reusable frame with pre-sliced DataViews.
// The frame returned by makePacket aliases this buffer, so a caller must COPY
// it (e.g. `new Uint8Array(frame)`) before the next makePacket call.
// ---------------------------------------------------------------------------

export interface EthEncoderBuf {
  eth_frame: Uint8Array;
  eth_frame_view: DataView;
  eth_payload_view: DataView;
  ipv4_payload_view: DataView;
  ipv6_payload_view: DataView;
  udp_payload_view: DataView;
  text_encoder: TextEncoder;
}

export function createEthEncoderBuf(mtu: number = MTU_DEFAULT): EthEncoderBuf {
  const ETH_FRAME_SIZE = ETH_HEADER_SIZE + mtu + ETH_TRAILER_SIZE;
  const IPV4_PAYLOAD_SIZE = mtu - IPV4_HEADER_SIZE;
  const IPV6_PAYLOAD_SIZE = mtu - IPV6_HEADER_SIZE;
  const UDP_PAYLOAD_SIZE = IPV4_PAYLOAD_SIZE - UDP_HEADER_SIZE;

  const eth_frame = new Uint8Array(ETH_FRAME_SIZE);
  const buffer = eth_frame.buffer;
  const offset = eth_frame.byteOffset;
  return {
    eth_frame,
    eth_frame_view: new DataView(buffer),
    eth_payload_view: new DataView(buffer, offset + ETH_PAYLOAD_OFFSET, mtu),
    ipv4_payload_view: new DataView(buffer, offset + IPV4_PAYLOAD_OFFSET, IPV4_PAYLOAD_SIZE),
    ipv6_payload_view: new DataView(buffer, offset + IPV6_PAYLOAD_OFFSET, IPV6_PAYLOAD_SIZE),
    udp_payload_view: new DataView(buffer, offset + UDP_PAYLOAD_OFFSET, UDP_PAYLOAD_SIZE),
    text_encoder: new TextEncoder(),
  };
}

/** Copy `data` into `out.eth_frame` at `view.byteOffset + offset`; return bytes written. */
function viewSetArray(
  offset: number,
  data: Uint8Array,
  view: DataView,
  out: EthEncoderBuf,
): number {
  out.eth_frame.set(data, view.byteOffset + offset);
  return data.length;
}

/** Zero `length` bytes of `out.eth_frame` starting at `view.byteOffset + offset`. */
function viewSetZeros(offset: number, length: number, view: DataView, out: EthEncoderBuf): void {
  out.eth_frame.fill(0, view.byteOffset + offset, view.byteOffset + offset + length);
}

/**
 * Internet checksum over out.eth_frame[view.byteOffset : +length], 16-bit
 * result. Source: RFC768 and RFC1071 (chapter 4.1).
 */
function calcInetChecksum(
  length: number,
  checksum: number,
  view: DataView,
  out: EthEncoderBuf,
): number {
  const uint16_end = view.byteOffset + (length & ~1);
  const eth_frame = out.eth_frame;
  for (let i = view.byteOffset; i < uint16_end; i += 2) {
    checksum += (byteAt(eth_frame, i) << 8) | byteAt(eth_frame, i + 1);
  }
  if (length & 1) {
    checksum += byteAt(eth_frame, uint16_end) << 8;
  }
  while (checksum >>> 16) {
    checksum = (checksum & 0xffff) + (checksum >>> 16);
  }
  return ~checksum & 0xffff;
}

/** Serialize `spec` into `out`'s scratch frame; return the framed subarray (aliases `out`). */
export function makePacket(out: EthEncoderBuf, spec: PacketSpec): Uint8Array {
  out.eth_frame.fill(0);
  return out.eth_frame.subarray(0, writeEth(spec, out));
}

/** Dotted-quad IPv4 (as a 4-byte array) → signed 32-bit long, matching v86's iptolong. */
export function ipToLong(parts: Uint8Array | number[]): number {
  if (parts.length !== 4) throw new Error("IPv4 address must contain four bytes");
  return (
    (requiredAt(parts, 0, "IPv4 byte") << 24) |
    (requiredAt(parts, 1, "IPv4 byte") << 16) |
    (requiredAt(parts, 2, "IPv4 byte") << 8) |
    requiredAt(parts, 3, "IPv4 byte")
  );
}

/**
 * Format a 4-byte IPv4 or 16-byte IPv6 address for Wisp CONNECT hostnames and
 * tuple keys. IPv6 is compressed (RFC 5952-ish: longest zero run → `::`).
 */
export function formatIp(addr: Uint8Array): string {
  if (addr.length === 4)
    return `${String(byteAt(addr, 0))}.${String(byteAt(addr, 1))}.${String(byteAt(addr, 2))}.${String(byteAt(addr, 3))}`;
  if (addr.length !== 16)
    throw new Error(`formatIp: expected 4 or 16 bytes, got ${String(addr.length)}`);
  const groups: number[] = [];
  for (let i = 0; i < 16; i += 2) groups.push((byteAt(addr, i) << 8) | byteAt(addr, i + 1));

  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (requiredAt(groups, i, "IPv6 group") === 0) {
      if (curStart < 0) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }

  const hextets = groups.map((g) => g.toString(16));
  if (bestLen >= 2) {
    const left = hextets.slice(0, bestStart).join(":");
    const right = hextets.slice(bestStart + bestLen).join(":");
    if (!left && !right) return "::";
    if (!left) return `::${right}`;
    if (!right) return `${left}::`;
    return `${left}::${right}`;
  }
  return hextets.join(":");
}

/** Parse dotted-quad or IPv6 text into 4 or 16 bytes. */
export function parseIp(text: string): Uint8Array {
  if (text.includes(":")) return parseIpv6Text(text);
  const parts = text.split(".");
  if (parts.length !== 4) throw new Error(`bad ip: ${text}`);
  return new Uint8Array(
    parts.map((p) => {
      const n = Number(p);
      if (!Number.isInteger(n) || n < 0 || n > 255) throw new Error(`bad ip: ${text}`);
      return n;
    }),
  );
}

/** Expand / serialize an IPv6 literal (`2001:db8::1`, `::1`, …) to 16 bytes. */
export function parseIpv6Text(ip: string): Uint8Array {
  const s = ip.trim().toLowerCase();
  if (!s) throw new Error(`invalid IPv6 address: ${ip}`);
  const sides = s.split("::");
  if (sides.length > 2) throw new Error(`invalid IPv6 address: ${ip}`);
  const parseSide = (side: string): number[] => {
    if (!side) return [];
    return side.split(":").map((g) => {
      if (!g || g.length > 4 || /[^0-9a-f]/.test(g)) throw new Error(`invalid IPv6 address: ${ip}`);
      return parseInt(g, 16);
    });
  };
  let groups: number[];
  if (sides.length === 1) {
    groups = parseSide(requiredAt(sides, 0, "IPv6 side"));
    if (groups.length !== 8) throw new Error(`invalid IPv6 address: ${ip}`);
  } else {
    const left = parseSide(requiredAt(sides, 0, "IPv6 left side"));
    const right = parseSide(requiredAt(sides, 1, "IPv6 right side"));
    const missing = 8 - left.length - right.length;
    if (missing < 0) throw new Error(`invalid IPv6 address: ${ip}`);
    groups = [...left, ...Array.from({ length: missing }, () => 0), ...right];
  }
  const out = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    const group = requiredAt(groups, i, "IPv6 group");
    out[i * 2] = group >> 8;
    out[i * 2 + 1] = group & 0xff;
  }
  return out;
}

/** Solicited-node multicast address for an IPv6 unicast (ff02::1:ffXX:XXXX). */
export function solicitedNodeMulticast(unicast: Uint8Array): Uint8Array {
  if (unicast.length !== 16) throw new Error("IPv6 unicast address must contain 16 bytes");
  const out = new Uint8Array(16);
  out[0] = 0xff;
  out[1] = 0x02;
  out[11] = 0x01;
  out[12] = 0xff;
  out[13] = byteAt(unicast, 13);
  out[14] = byteAt(unicast, 14);
  out[15] = byteAt(unicast, 15);
  return out;
}

// ---------------------------------------------------------------------------
// Parse — a single entry point that fills a fresh ParsedPacket.
// ---------------------------------------------------------------------------

export function parseEthernet(data: Uint8Array): ParsedPacket {
  const o: ParsedPacket = {};
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  const ethertype = view.getUint16(12);
  o.eth = {
    ethertype,
    dest: data.subarray(0, 6),
    src: data.subarray(6, 12),
  };

  const payload = data.subarray(ETH_HEADER_SIZE, data.length);
  if (ethertype === ETHERTYPE_IPV4) {
    parseIpv4(payload, o);
  } else if (ethertype === ETHERTYPE_IPV6) {
    parseIpv6(payload, o);
  } else if (ethertype === ETHERTYPE_ARP) {
    parseArp(payload, o);
  }
  return o;
}

function parseArp(data: Uint8Array, o: ParsedPacket): void {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  o.arp = {
    htype: view.getUint16(0),
    ptype: view.getUint16(2),
    oper: view.getUint16(6),
    sha: data.subarray(8, 14),
    spa: data.subarray(14, 18),
    tha: data.subarray(18, 24),
    tpa: data.subarray(24, 28),
  };
}

function parseIpv4(data: Uint8Array, o: ParsedPacket): void {
  if (data.length < IPV4_HEADER_SIZE) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  const ihl = byteAt(data, 0) & 0x0f;
  const len = view.getUint16(2);
  const proto = view.getUint8(9);

  o.ipv4 = {
    version: (byteAt(data, 0) >> 4) & 0x0f,
    ihl,
    tos: view.getUint8(1),
    len,
    ttl: view.getUint8(8),
    proto,
    ip_checksum: view.getUint16(10),
    src: data.subarray(12, 12 + 4),
    dest: data.subarray(16, 16 + 4),
  };

  const ipdata = data.subarray(ihl * 4, len);
  if (proto === IPV4_PROTO_ICMP) {
    parseIcmp(ipdata, o);
  } else if (proto === IPV4_PROTO_TCP) {
    parseTcp(ipdata, o);
  } else if (proto === IPV4_PROTO_UDP) {
    parseUdp(ipdata, o);
  }
}

function parseIpv6(data: Uint8Array, o: ParsedPacket): void {
  if (data.length < IPV6_HEADER_SIZE) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const verClassFlow = view.getUint32(0);
  const payloadLength = view.getUint16(4);
  const nextHeader = view.getUint8(6);
  const hopLimit = view.getUint8(7);

  o.ipv6 = {
    version: (verClassFlow >>> 28) & 0x0f,
    trafficClass: (verClassFlow >>> 20) & 0xff,
    flowLabel: verClassFlow & 0xfffff,
    payloadLength,
    nextHeader,
    hopLimit,
    src: data.subarray(8, 24),
    dest: data.subarray(24, 40),
  };

  // No extension-header walk: guests speaking to the internet over this
  // terminator send bare TCP/UDP/ICMPv6. Anything else is dropped.
  const end =
    payloadLength > 0 ? Math.min(IPV6_HEADER_SIZE + payloadLength, data.length) : data.length;
  const ipdata = data.subarray(IPV6_HEADER_SIZE, end);
  if (nextHeader === IPV6_NEXT_ICMPV6) {
    parseIcmp(ipdata, o);
  } else if (nextHeader === IPV6_NEXT_TCP) {
    parseTcp(ipdata, o);
  } else if (nextHeader === IPV6_NEXT_UDP) {
    parseUdp(ipdata, o);
  }
}

function parseIcmp(data: Uint8Array, o: ParsedPacket): void {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  o.icmp = {
    type: view.getUint8(0),
    code: view.getUint8(1),
    checksum: view.getUint16(2),
    data: data.subarray(4),
  };
}

function parseUdp(data: Uint8Array, o: ParsedPacket): void {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  o.udp = {
    sport: view.getUint16(0),
    dport: view.getUint16(2),
    len: view.getUint16(4),
    checksum: view.getUint16(6),
    data: data.subarray(8),
  };
}

function parseTcp(data: Uint8Array, o: ParsedPacket): void {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  const doff = view.getUint8(12) >> 4;
  const flags = view.getUint8(13);

  o.tcp = {
    sport: view.getUint16(0),
    dport: view.getUint16(2),
    seq: view.getUint32(4),
    ackn: view.getUint32(8),
    doff,
    winsize: view.getUint16(14),
    checksum: view.getUint16(16),
    urgent: view.getUint16(18),
    fin: !!(flags & 0x01),
    syn: !!(flags & 0x02),
    rst: !!(flags & 0x04),
    psh: !!(flags & 0x08),
    ack: !!(flags & 0x10),
    urg: !!(flags & 0x20),
    ece: !!(flags & 0x40),
    cwr: !!(flags & 0x80),
  };
  o.tcp_data = data.subarray(doff * 4);
}

// ---------------------------------------------------------------------------
// Write — serialize a PacketSpec into the encoder's scratch frame.
// ---------------------------------------------------------------------------

function writeEth(spec: PacketSpec, out: EthEncoderBuf): number {
  const view = out.eth_frame_view;
  viewSetArray(0, spec.eth.dest, view, out);
  viewSetArray(6, spec.eth.src, view, out);
  view.setUint16(12, spec.eth.ethertype);
  let len = ETH_HEADER_SIZE;
  if (spec.arp) {
    len += writeArp(spec.arp, out);
  } else if (spec.ipv4) {
    len += writeIpv4(spec, out, spec.ipv4);
  } else if (spec.ipv6) {
    len += writeIpv6(spec, out, spec.ipv6);
  }
  return len;
}

function writeArp(arp: ArpSpec, out: EthEncoderBuf): number {
  const view = out.eth_payload_view;
  view.setUint16(0, arp.htype);
  view.setUint16(2, arp.ptype);
  view.setUint8(4, arp.sha.length);
  view.setUint8(5, arp.spa.length);
  view.setUint16(6, arp.oper);
  viewSetArray(8, arp.sha, view, out);
  viewSetArray(14, arp.spa, view, out);
  viewSetArray(18, arp.tha, view, out);
  viewSetArray(24, arp.tpa, view, out);
  return 28;
}

function writeIpv4(spec: PacketSpec, out: EthEncoderBuf, ipv4: Ipv4Spec): number {
  const view = out.eth_payload_view;
  const ihl = IPV4_HEADER_SIZE >> 2; // header length in 32-bit words
  const version = 4;

  let len = IPV4_HEADER_SIZE;
  if (spec.icmp) {
    len += writeIcmp(spec.icmp, out.ipv4_payload_view, out);
  } else if (spec.udp) {
    len += writeUdp(spec, out.ipv4_payload_view, out, spec.udp);
  } else if (spec.tcp) {
    len += writeTcp(spec, out.ipv4_payload_view, out, spec.tcp);
  }

  view.setUint8(0, (version << 4) | (ihl & 0x0f));
  view.setUint8(1, ipv4.tos || 0);
  view.setUint16(2, len);
  view.setUint16(4, ipv4.id || 0);
  view.setUint8(6, 2 << 5); // DF flag
  view.setUint8(8, ipv4.ttl || 32);
  view.setUint8(9, ipv4.proto);
  view.setUint16(10, 0); // checksum initially zero before calculation
  viewSetArray(12, ipv4.src, view, out);
  viewSetArray(16, ipv4.dest, view, out);
  view.setUint16(10, calcInetChecksum(IPV4_HEADER_SIZE, 0, view, out));
  return len;
}

function writeIpv6(spec: PacketSpec, out: EthEncoderBuf, ipv6: Ipv6Spec): number {
  const view = out.eth_payload_view;

  let payloadLen = 0;
  if (spec.icmp) {
    payloadLen = writeIcmp(spec.icmp, out.ipv6_payload_view, out, /*ipv6*/ true, ipv6);
  } else if (spec.udp) {
    payloadLen = writeUdp(spec, out.ipv6_payload_view, out, spec.udp);
  } else if (spec.tcp) {
    payloadLen = writeTcp(spec, out.ipv6_payload_view, out, spec.tcp);
  }

  const version = 6;
  const trafficClass = ipv6.trafficClass || 0;
  const flowLabel = ipv6.flowLabel || 0;
  view.setUint32(0, (version << 28) | (trafficClass << 20) | (flowLabel & 0xfffff));
  view.setUint16(4, payloadLen);
  view.setUint8(6, ipv6.nextHeader);
  view.setUint8(7, ipv6.hopLimit ?? 64);
  viewSetArray(8, ipv6.src, view, out);
  viewSetArray(24, ipv6.dest, view, out);
  return IPV6_HEADER_SIZE + payloadLen;
}

/** Sum 16-bit words of an address for the TCP/UDP/ICMPv6 pseudo-header. */
function addrChecksumWords(addr: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < addr.length; i += 2) {
    const low = addr[i + 1];
    sum += (byteAt(addr, i) << 8) | (low ?? 0);
  }
  return sum;
}

function transportPseudoSum(spec: PacketSpec, proto: number, length: number): number {
  if (spec.ipv6) {
    const ipv6 = spec.ipv6;
    // RFC 8200 §8.1: src + dest + upper-layer length (32-bit) + zero pad + next header
    return (
      addrChecksumWords(ipv6.src) +
      addrChecksumWords(ipv6.dest) +
      ((length >>> 16) & 0xffff) +
      (length & 0xffff) +
      proto
    );
  }
  const ipv4 = spec.ipv4;
  if (!ipv4) throw new Error("Packet pseudo-header requires IPv4 or IPv6");
  if (ipv4.src.length !== 4 || ipv4.dest.length !== 4)
    throw new Error("IPv4 pseudo-header addresses must contain four bytes");
  return (
    ((byteAt(ipv4.src, 0) << 8) | byteAt(ipv4.src, 1)) +
    ((byteAt(ipv4.src, 2) << 8) | byteAt(ipv4.src, 3)) +
    ((byteAt(ipv4.dest, 0) << 8) | byteAt(ipv4.dest, 1)) +
    ((byteAt(ipv4.dest, 2) << 8) | byteAt(ipv4.dest, 3)) +
    proto +
    length
  );
}

function writeIcmp(
  icmp: IcmpSpec,
  view: DataView,
  out: EthEncoderBuf,
  ipv6 = false,
  ipv6Hdr?: Ipv6Spec,
): number {
  view.setUint8(0, icmp.type);
  view.setUint8(1, icmp.code);
  view.setUint16(2, 0); // checksum initially zero before calculation
  const data_length = viewSetArray(ICMP_HEADER_SIZE, icmp.data, view, out);
  const total_length = ICMP_HEADER_SIZE + data_length;
  // ICMPv6 checksum includes the IPv6 pseudo-header (RFC 4443); ICMPv4 does not.
  const seed =
    ipv6 && ipv6Hdr
      ? transportPseudoSum(
          { eth: undefined as never, ipv6: ipv6Hdr },
          IPV6_NEXT_ICMPV6,
          total_length,
        )
      : 0;
  view.setUint16(2, calcInetChecksum(total_length, seed, view, out));
  return total_length;
}

function writeUdp(spec: PacketSpec, view: DataView, out: EthEncoderBuf, udp: UdpSpec): number {
  // UDP payload sits immediately after the 8-byte header in `view`.
  const payloadOffset = view.byteOffset + UDP_HEADER_SIZE;
  out.eth_frame.set(udp.data, payloadOffset);
  let total_length = UDP_HEADER_SIZE + udp.data.length;

  view.setUint16(0, udp.sport);
  view.setUint16(2, udp.dport);
  view.setUint16(4, total_length);
  view.setUint16(6, 0); // checksum initially zero before calculation

  const proto = spec.ipv6 ? IPV6_NEXT_UDP : IPV4_PROTO_UDP;
  const pseudo_header = transportPseudoSum(spec, proto, total_length);
  let csum = calcInetChecksum(total_length, pseudo_header, view, out);
  // IPv6 UDP checksum must not be zero (RFC 8200); IPv4 may leave 0 to mean "none"
  // but we always compute. Map 0 → 0xffff for IPv6.
  if (csum === 0 && spec.ipv6) csum = 0xffff;
  view.setUint16(6, csum);
  return total_length;
}

function writeTcp(spec: PacketSpec, view: DataView, out: EthEncoderBuf, tcp: TcpSpec): number {
  let flags = 0;

  if (tcp.fin) flags |= 0x01;
  if (tcp.syn) flags |= 0x02;
  if (tcp.rst) flags |= 0x04;
  if (tcp.psh) flags |= 0x08;
  if (tcp.ack) flags |= 0x10;
  if (tcp.urg) flags |= 0x20;
  if (tcp.ece) flags |= 0x40;
  if (tcp.cwr) flags |= 0x80;

  let doff = TCP_HEADER_SIZE;
  if (tcp.options) {
    if (tcp.options.mss) {
      view.setUint8(doff, 0x02); // mss option type
      view.setUint8(doff + 1, 0x04); // option length
      view.setUint16(doff + 2, tcp.options.mss);
      doff += 4;
    }
  }

  let total_length = Math.ceil(doff / 4) * 4; // must be a multiple of 4 bytes
  if (tcp.options && total_length - doff > 0) {
    viewSetZeros(doff, total_length - doff, view, out); // zero the option padding
  }

  view.setUint16(0, tcp.sport);
  view.setUint16(2, tcp.dport);
  view.setUint32(4, tcp.seq);
  view.setUint32(8, tcp.ackn);
  view.setUint8(12, (total_length >> 2) << 4); // header length in 32-bit words
  view.setUint8(13, flags);
  view.setUint16(14, tcp.winsize);
  view.setUint16(16, 0); // checksum initially zero before calculation
  view.setUint16(18, tcp.urgent || 0);

  if (spec.tcp_data) {
    total_length += viewSetArray(TCP_HEADER_SIZE, spec.tcp_data, view, out);
  }

  const proto = spec.ipv6 ? IPV6_NEXT_TCP : IPV4_PROTO_TCP;
  const pseudo_header = transportPseudoSum(spec, proto, total_length);
  view.setUint16(16, calcInetChecksum(total_length, pseudo_header, view, out));
  return total_length;
}
