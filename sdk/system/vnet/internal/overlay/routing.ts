import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
// Pure ownership and anti-spoof rules for raw YoreNet IPv6 packets.

import {
  fromIpv6,
  fromLanAddress,
  hostLanAddress,
  IDENTITY_YORE,
  isKeyedLanAddress,
  isYore6Address,
  matches,
  matchesLanPrefix,
} from "../yore6-addr.ts";
import { parseIpv6Text } from "../wan/codecs.ts";

export type OverlayDestination =
  | { kind: "node"; pubkey: string; local: boolean }
  | { kind: "guest"; pubkey: string; local: boolean }
  | { kind: "drop"; reason: string };

/** The only prefixes that are captured by the overlay — never Wisp them. */
export function isOverlayAddress(addr: Uint8Array): boolean {
  return isYore6Address(addr) || isKeyedLanAddress(addr);
}

/** Resolve a destination against full keys.  A 40-bit keyed-LAN collision is
 * explicitly a drop; picking a roster entry would make the truncated prefix an
 * authority instead of a hint. */
export function resolveOverlayDestination(
  addr: Uint8Array,
  ownPubkey: string,
  peerPubkeys: Iterable<string>,
): OverlayDestination {
  // Multiple live tabs may advertise the same authenticated machine key.
  // They are alternate connections to one owner, not an address collision.
  const keys = [...new Set([ownPubkey, ...peerPubkeys])];
  if (isYore6Address(addr)) {
    const decoded = fromIpv6(addr);
    if (!decoded || decoded.identity !== IDENTITY_YORE)
      return { kind: "drop", reason: "unknown identity" };
    const owners = keys.filter((key) => matches(IDENTITY_YORE, key, addr));
    if (owners.length !== 1)
      return { kind: "drop", reason: owners.length ? "ambiguous owner" : "unknown owner" };
    return {
      kind: "node",
      pubkey: checkedInvariant(owners[0], "required owners[0]"),
      local: owners[0] === ownPubkey,
    };
  }
  if (isKeyedLanAddress(addr)) {
    if (!fromLanAddress(addr)) return { kind: "drop", reason: "unknown identity" };
    const owners = keys.filter((key) => matchesLanPrefix(IDENTITY_YORE, key, addr));
    if (owners.length === 0) return { kind: "drop", reason: "unknown owner" };
    if (owners.length !== 1) return { kind: "drop", reason: "ambiguous prefix" };
    const owner = checkedInvariant(owners[0], "required owners[0]");
    const host = parseIpv6Text(hostLanAddress(IDENTITY_YORE, owner));
    const node = bytesEqual(addr, host);
    return { kind: node ? "node" : "guest", pubkey: owner, local: owner === ownPubkey };
  }
  return { kind: "drop", reason: "not overlay" };
}

/** Whether an address is one of the two that a computer itself has: its identity
 *  address and its own on its network, where its guests have theirs. */
export function isComputerAddress(address: Uint8Array, pubkey: string): boolean {
  return (
    matches(IDENTITY_YORE, pubkey, address) ||
    bytesEqual(address, parseIpv6Text(hostLanAddress(IDENTITY_YORE, pubkey)))
  );
}

/** A packet from a peer may source only from that peer's identity /128 or its
 * keyed LAN /64.  The full pubkey is the authority, never the embedded hint. */
export function sourceMatchesPeer(src: Uint8Array, pubkey: string): boolean {
  return (
    matches(IDENTITY_YORE, pubkey, src) ||
    (isKeyedLanAddress(src) && matchesLanPrefix(IDENTITY_YORE, pubkey, src))
  );
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
