// Which computers may talk to the file server at all.
import { BlockList, isIPv4 } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";

type Interfaces = Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>;

/** Networks nobody reaches from the Internet. */
const PRIVATE = [
  ["10.0.0.0", 8, "ipv4"],
  ["172.16.0.0", 12, "ipv4"],
  ["192.168.0.0", 16, "ipv4"],
  ["169.254.0.0", 16, "ipv4"],
  // Carriers' own, and what private networks over the Internet use.
  ["100.64.0.0", 10, "ipv4"],
  ["127.0.0.0", 8, "ipv4"],
  ["fc00::", 7, "ipv6"],
  ["fe80::", 10, "ipv6"],
  ["::1", 128, "ipv6"],
] as const;

/** Whether `address` is near: in a private network, or in one this computer is
 *  in itself. A file server is nothing to offer to the Internet. */
export function isNear(address: string, interfaces: Interfaces): boolean {
  const near = new BlockList();
  for (const [network, prefix, family] of PRIVATE) near.addSubnet(network, prefix, family);
  for (const { cidr, family } of Object.values(interfaces).flatMap((each) => each ?? [])) {
    const [own, prefix] = cidr?.split("/") ?? [];
    if (own && prefix && Number(prefix) > 0)
      near.addSubnet(own, Number(prefix), family === "IPv4" ? "ipv4" : "ipv6");
  }
  return near.check(address, isIPv4(address) ? "ipv4" : "ipv6");
}

const FORGET_MS = 10 * 60_000;
const MOST = 20;
/** From everywhere together: an address is soon changed. */
const MOST_OF_ALL = 300;
const WAIT_MS = 1000;
const KNOWN_MS = 7 * 24 * 60 * 60_000;

/** Slows down who guesses passwords, and then turns them away for a while. */
export function refusals(now: () => number = () => performance.now()) {
  const wrong = new Map<string, { count: number; last: number }>();
  const of = (address: string) => {
    const held = wrong.get(address);
    return held && now() - held.last < FORGET_MS ? held.count : 0;
  };
  /** Who came in lately. Somebody else who guesses, from as many addresses as he
   *  likes, does not keep them out. */
  const known = new Map<string, number>();
  const isKnown = (address: string) => now() - (known.get(address) ?? -Infinity) < KNOWN_MS;
  const all = () => Array.from(wrong.keys()).reduce((sum, address) => sum + of(address), 0);
  return {
    isKnown,
    cameIn: (address: string) => void known.set(address, now()),
    isTurnedAway: (address: string) =>
      of(address) >= MOST || (!isKnown(address) && all() >= MOST_OF_ALL),
    /** Resolves when the answer may go out. */
    async refused(address: string): Promise<void> {
      for (const [each, { last }] of wrong) if (now() - last >= FORGET_MS) wrong.delete(each);
      wrong.set(address, { count: of(address) + 1, last: now() });
      await new Promise((next) => setTimeout(next, WAIT_MS));
    },
  };
}
