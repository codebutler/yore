// Which addresses are this computer's own, and which lead into its networks.
// This is about where a connection goes. Who opened one is never told by an
// address (services.ts).

import { isOverlayAddress } from "./overlay/routing.ts";
import { LEGACY_GATEWAY_CIDR6, parseCidr, parseCidr6 } from "./config.ts";
import { parseIp, parseIpv6Text } from "./wan/codecs.ts";
import { WAN_ROUTER_IP } from "../wan/config.ts";

export interface OwnNetwork {
  /** The guests' IPv4 and IPv6 networks, as address/prefix. */
  gatewayCidr: string;
  gatewayCidr6: string;
}

/** The address's bytes; an IPv4 address written as an IPv6 one is IPv4. */
export function addressBytes(address: string): Uint8Array | null {
  const text = address.trim().replace(/%.*$/, "");
  try {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(text)?.[1] ?? text;
    if (!mapped.includes(":")) {
      return /^\d{1,3}(\.\d{1,3}){3}$/.test(mapped) ? parseIp(mapped) : null;
    }
    const bytes = parseIpv6Text(mapped);
    const isMapped =
      bytes.subarray(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
    return isMapped ? bytes.slice(12) : bytes;
  } catch {
    return null;
  }
}

function inNetwork(address: Uint8Array, network: Uint8Array, prefix: number): boolean {
  return address.every((byte, i) => {
    const bits = Math.min(8, Math.max(0, prefix - i * 8));
    const mask = (0xff << (8 - bits)) & 0xff;
    return (byte & mask) === ((network[i] ?? 0) & mask);
  });
}

/** The link-local address a stack gives an interface by itself, from its MAC
 *  (RFC 4291, modified EUI-64). It is in no list of configured addresses. */
export function linkLocalOf(mac: string): string {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = mac
    .split(":")
    .map((part) => parseInt(part, 16));
  const word = (high: number, low: number) => ((high << 8) | low).toString(16);
  return `fe80::${word(a ^ 2, b)}:${word(c, 0xff)}:${word(0xfe, d)}:${word(e, f)}`;
}

/**
 * Tells the addresses the stack itself holds from any other. `held` lists the
 * interfaces' addresses, with or without a prefix length.
 */
export function heldAddress(held: () => readonly string[]): (address: string) => boolean {
  return (address) => {
    const bytes = addressBytes(address);
    if (!bytes) return false;
    if (bytes.length === 4 ? bytes[0] === 127 : bytes.every((b, i) => b === (i === 15 ? 1 : 0)))
      return true;
    return held().some((own) => {
      const mine = addressBytes(own.replace(/\/\d+$/, ""));
      return mine?.length === bytes.length && mine.every((byte, i) => byte === bytes[i]);
    });
  };
}

const EARLIER_LAN6 = parseCidr6(LEGACY_GATEWAY_CIDR6);
const ROUTER_IP = parseIp(WAN_ROUTER_IP);

/**
 * Whether an address leads into Yore's own networks: this computer, its guests
 * or any computer on YoreNet. Internet DNS has no say about those, so an answer
 * that names one is no answer. Text that is no address leads nowhere, and
 * counts as well.
 */
export function inOwnNetworks(address: string, lan: OwnNetwork): boolean {
  const bytes = addressBytes(address);
  if (!bytes) return true;
  if (bytes.length === 4) {
    const lan4 = parseCidr(lan.gatewayCidr);
    return (
      bytes[0] === 0 ||
      bytes[0] === 127 ||
      inNetwork(bytes, parseIp(lan4.network), lan4.prefix) ||
      inNetwork(bytes, ROUTER_IP, 32)
    );
  }
  const lan6 = parseCidr6(lan.gatewayCidr6);
  const linkLocal = bytes[0] === 0xfe && ((bytes[1] ?? 0) & 0xc0) === 0x80;
  // `::`, `::1` and IPv4 written the oldest way.
  const special = bytes.subarray(0, 12).every((byte) => byte === 0);
  return (
    special ||
    linkLocal ||
    isOverlayAddress(bytes) ||
    inNetwork(bytes, lan6.network, lan6.prefix) ||
    inNetwork(bytes, EARLIER_LAN6.network, EARLIER_LAN6.prefix)
  );
}
