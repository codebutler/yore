import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
// Strict raw-IPv6 framing at the YoreNet TUN boundary. Protocol parsing and
// state belong to lwIP; this leaf only validates the outer packet envelope.

export const OVERLAY_MTU = 1280;
export const IPV6_HEADER_BYTES = 40;

export interface Ipv6Packet {
  bytes: Uint8Array;
  nextHeader: number;
  hopLimit: number;
  src: Uint8Array;
  dest: Uint8Array;
  payload: Uint8Array;
}

export function parseIpv6Packet(packet: Uint8Array): Ipv6Packet | null {
  if (packet.length < IPV6_HEADER_BYTES || packet.length > OVERLAY_MTU) return null;
  if (checkedInvariant(packet[0], "required packet[0]") >> 4 !== 6) return null;
  const payloadLength =
    (checkedInvariant(packet[4], "required packet[4]") << 8) |
    checkedInvariant(packet[5], "required packet[5]");
  if (payloadLength + IPV6_HEADER_BYTES !== packet.length) return null;
  return {
    bytes: packet,
    nextHeader: checkedInvariant(packet[6], "required packet[6]"),
    hopLimit: checkedInvariant(packet[7], "required packet[7]"),
    src: packet.slice(8, 24),
    dest: packet.slice(24, 40),
    payload: packet.slice(IPV6_HEADER_BYTES),
  };
}

/** Packet constructor used by envelope/firewall unit tests. */
export function makeIpv6Packet(opts: {
  src: Uint8Array;
  dest: Uint8Array;
  nextHeader: number;
  payload: Uint8Array;
  hopLimit?: number;
}): Uint8Array {
  if (opts.src.length !== 16 || opts.dest.length !== 16) {
    throw new Error("IPv6 address must be 16 bytes");
  }
  if (opts.payload.length + IPV6_HEADER_BYTES > OVERLAY_MTU) {
    throw new Error("overlay MTU exceeded");
  }
  const packet = new Uint8Array(IPV6_HEADER_BYTES + opts.payload.length);
  packet[0] = 0x60;
  packet[4] = opts.payload.length >> 8;
  packet[5] = opts.payload.length & 0xff;
  packet[6] = opts.nextHeader;
  packet[7] = opts.hopLimit ?? 64;
  packet.set(opts.src, 8);
  packet.set(opts.dest, 24);
  packet.set(opts.payload, IPV6_HEADER_BYTES);
  return packet;
}
