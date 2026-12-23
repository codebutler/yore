// Whose connection it is: this computer's own and its guests', or anyone
// else's. A listener that is not for YoreNet neighbors asks this about each
// sender; what it cannot place is not ours.

import { isOverlayAddress, sourceMatchesPeer } from "./overlay/routing.ts";
import { LEGACY_GATEWAY_CIDR6, parseCidr, parseCidr6 } from "./config.ts";
import { parseIp, parseIpv6Text } from "./wan/codecs.ts";
import { WAN_ROUTER_IP } from "../wan/config.ts";

export interface OwnNetwork {
  /** This computer's key, null while it has none. */
  pubkey(): string | null;
  /** The guests' IPv4 and IPv6 networks, as address/prefix. */
  gatewayCidr: string;
  gatewayCidr6: string;
}

/** Tells an address of this computer or of a guest of its own from any other. */
export type OwnSide = (address: string) => boolean;

/** The address's bytes; an IPv4 address written as an IPv6 one is IPv4. */
function addressBytes(address: string): Uint8Array | null {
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

export function ownSide(own: OwnNetwork): OwnSide {
  const lan4 = parseCidr(own.gatewayCidr);
  const network4 = parseIp(lan4.network);
  const lan6 = parseCidr6(own.gatewayCidr6);
  return (address) => {
    const bytes = addressBytes(address);
    if (!bytes) return false;
    if (bytes.length === 4) return bytes[0] === 127 || inNetwork(bytes, network4, lan4.prefix);
    // A YoreNet address belongs to a key, whatever the LAN is configured to be.
    if (isOverlayAddress(bytes)) {
      const pubkey = own.pubkey();
      return pubkey !== null && sourceMatchesPeer(bytes, pubkey);
    }
    const loopback = bytes.every((byte, i) => byte === (i === 15 ? 1 : 0));
    // Only the LAN has link-local addresses: YoreNet carries none.
    const linkLocal = bytes[0] === 0xfe && ((bytes[1] ?? 0) & 0xc0) === 0x80;
    return loopback || linkLocal || inNetwork(bytes, lan6.network, lan6.prefix);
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
export function inOwnNetworks(
  address: string,
  lan: Pick<OwnNetwork, "gatewayCidr" | "gatewayCidr6">,
): boolean {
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
