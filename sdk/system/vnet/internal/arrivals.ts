// What a network card or YoreNet brought to this computer's listeners: the two
// ends of each connection it asked for and of each datagram, taken from the
// packet as it comes in. A listener is told an address, and whoever sends a
// packet writes its address himself; the way a packet came in is ours to know.
//
// Pure leaf: packets in, answers out.

import { IPV4_PROTO_TCP, IPV4_PROTO_UDP } from "./wan/codecs.ts";
import { addressBytes } from "./own-side.ts";

export type FlowProtocol = "tcp" | "udp";
export interface FlowEnd {
  readonly address: string;
  readonly port: number;
}

/** Remembered at once, of one way in; the oldest go first. A flow that was
 *  dropped is refused, never taken for another's. */
const MAX_FLOWS = 4096;

/** A connection by its two ends. */
const tcpKey = (from: Uint8Array, fromPort: number, to: Uint8Array, toPort: number) =>
  `tcp ${from.join(".")} ${String(fromPort)} ${to.join(".")} ${String(toPort)}`;

/** A datagram by who sent it and the port it is for: one sent to everybody
 *  has no address of its own to come to. */
const udpKey = (from: Uint8Array, fromPort: number, toPort: number) =>
  `udp ${from.join(".")} ${String(fromPort)} ${String(toPort)}`;

/** The name of a connection opened from `from` to `to`; null: they cannot be read. */
export function connectionKey(from: FlowEnd, to: FlowEnd): string | null {
  const [source, destination] = [addressBytes(from.address), addressBytes(to.address)];
  return source && destination ? tcpKey(source, from.port, destination, to.port) : null;
}

/** The name of a datagram from `from` to `toPort`; null: it cannot be read. */
export function datagramKey(from: FlowEnd, toPort: number): string | null {
  const source = addressBytes(from.address);
  return source ? udpKey(source, from.port, toPort) : null;
}

/** A set that forgets its oldest entries. */
export class RecentMap<V> {
  readonly #entries = new Map<string, V>();
  constructor(readonly limit: number) {}
  set(key: string, value: V): void {
    this.#entries.delete(key);
    this.#entries.set(key, value);
    if (this.#entries.size <= this.limit) return;
    for (const oldest of this.#entries.keys()) {
      this.#entries.delete(oldest);
      return;
    }
  }
  get(key: string): V | undefined {
    return this.#entries.get(key);
  }
  delete(key: string): void {
    this.#entries.delete(key);
  }
  clear(): void {
    this.#entries.clear();
  }
}

/** What an IP packet asks of a listener: a new connection, or a datagram. */
interface Asked {
  protocol: FlowProtocol;
  from: Uint8Array;
  fromPort: number;
  to: Uint8Array;
  toPort: number;
}

/** Null for everything else, and for what this does not read: a packet with
 *  IPv6 extension headers, or any fragment but the first. */
function askedOf(packet: Uint8Array): Asked | null {
  const at = (index: number) => packet[index] ?? 0;
  const word = (index: number) => (at(index) << 8) | at(index + 1);
  let next: number;
  let payload: number;
  let from: Uint8Array;
  let to: Uint8Array;
  if (at(0) >> 4 === 4 && packet.length >= 20) {
    if ((word(6) & 0x1fff) !== 0) return null;
    next = at(9);
    payload = (at(0) & 0x0f) * 4;
    from = packet.subarray(12, 16);
    to = packet.subarray(16, 20);
  } else if (at(0) >> 4 === 6 && packet.length >= 40) {
    next = at(6);
    payload = 40;
    from = packet.subarray(8, 24);
    to = packet.subarray(24, 40);
  } else return null;
  const ends = { from, fromPort: word(payload), to, toPort: word(payload + 2) };
  if (next === IPV4_PROTO_UDP && packet.length >= payload + 8) return { protocol: "udp", ...ends };
  // The first packet of a connection: SYN, and neither ACK nor RST.
  if (next === IPV4_PROTO_TCP && packet.length >= payload + 20 && (at(payload + 13) & 0x16) === 2)
    return { protocol: "tcp", ...ends };
  return null;
}

/** Counts what came in, over all the ways. */
let came = 0;

/** One way into this computer: a machine's network card, or YoreNet. */
export class Arrivals {
  readonly #flows = new RecentMap<number>(MAX_FLOWS);

  /** `wanted` says what is worth remembering: nothing listens elsewhere. */
  constructor(
    private readonly wanted: (protocol: FlowProtocol, port: number, from: Uint8Array) => boolean,
  ) {}

  /** An Ethernet frame came in here, and is about to go to the stack. */
  frame(frame: Uint8Array): void {
    const type = ((frame[12] ?? 0) << 8) | (frame[13] ?? 0);
    if (type === 0x0800 || type === 0x86dd) this.packet(frame.subarray(14));
  }

  /** An IP packet came in here, and is about to go to the stack. */
  packet(packet: Uint8Array): void {
    const asked = askedOf(packet);
    if (!asked || !this.wanted(asked.protocol, asked.toPort, asked.from)) return;
    const { protocol, from, fromPort, to, toPort } = asked;
    this.#flows.set(
      protocol === "tcp" ? tcpKey(from, fromPort, to, toPort) : udpKey(from, fromPort, toPort),
      ++came,
    );
  }

  /** When this flow came in here, as a count; 0: it did not. */
  brought(key: string): number {
    return this.#flows.get(key) ?? 0;
  }

  forget(): void {
    this.#flows.clear();
  }
}
