import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
// Stateful inbound policy for packets from a remote peer. Routing has already
// selected the YoreNet interface; this layer decides only whether the packet
// may cross to a local guest or to this computer itself.

import type { ReachPolicy } from "../reach-policy.ts";
import { isPortAllowed } from "../reach-policy.ts";
import { parseIpv6Packet } from "./packet.ts";

const ICMPV6 = 58;
const TCP = 6;
const UDP = 17;
const ECHO_REQUEST = 128;
const ECHO_REPLY = 129;
const TCP_FIN = 0x01;
const TCP_RST = 0x04;

const ICMP_TTL = 30_000;
const UDP_TTL = 60_000;
const TCP_TTL = 5 * 60_000;
const TCP_CLOSING_TTL = 30_000;

type Flow = { src: Uint8Array; dest: Uint8Array } & (
  | { protocol: typeof ICMPV6; identifier: number; icmpType: number }
  | { protocol: typeof UDP; srcPort: number; destPort: number }
  | { protocol: typeof TCP; srcPort: number; destPort: number; tcpFlags: number }
);

/** Whether neighbors may reach this computer on a port. */
export type OpenPort = (protocol: "tcp" | "udp", port: number) => boolean;

type Entry = { expiresAt: number; protocol: number };

/** The connections opened from this side: what answers them may come in.
 *
 *  A computer has two addresses, and answers a datagram from the one its route
 *  gives it, not always from the one that was asked. So both calls take the key
 *  of the computer at the other end, when the address there is one of the
 *  computer's own: a UDP answer may then come from either. */
export class FlowTable {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly options: {
      maxEntries?: number;
      now?: () => number;
      tcpTtl?: number;
      udpTtl?: number;
    } = {},
  ) {}

  observeOutbound(packet: Uint8Array, computer: string | null = null): void {
    const flow = parseFlow(packet);
    if (!flow) return;
    const now = this.now();
    this.prune(now);
    const key = reverseKey(flow, computer);
    if (!key) return;
    const ttl =
      flow.protocol === ICMPV6 ? ICMP_TTL : flow.protocol === UDP ? this.udpTtl : this.tcpTtl;
    this.entries.delete(key);
    this.entries.set(key, { protocol: flow.protocol, expiresAt: now + ttl });
    this.enforceLimit();
  }

  allowsReturn(packet: Uint8Array, computer: string | null = null): boolean {
    const flow = parseFlow(packet);
    if (!flow) return false;
    const now = this.now();
    this.prune(now);
    const key = directKey(flow, computer);
    if (!key) return false;
    const entry = this.entries.get(key);
    if (!entry) return false;

    if (flow.protocol === ICMPV6) {
      this.entries.delete(key);
    } else if (flow.protocol === UDP) {
      entry.expiresAt = now + this.udpTtl;
    } else if (flow.tcpFlags & TCP_RST) {
      this.entries.delete(key);
    } else {
      entry.expiresAt = now + (flow.tcpFlags & TCP_FIN ? TCP_CLOSING_TTL : this.tcpTtl);
    }
    return true;
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    this.prune(this.now());
    return this.entries.size;
  }

  private get tcpTtl(): number {
    return this.options.tcpTtl ?? TCP_TTL;
  }

  private get udpTtl(): number {
    return this.options.udpTtl ?? UDP_TTL;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private prune(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }

  private enforceLimit(): void {
    const max = Math.max(1, this.options.maxEntries ?? 4096);
    while (this.entries.size > max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) return;
      this.entries.delete(oldest);
    }
  }
}

export function allowsUnsolicitedGuestPacket(
  packet: Uint8Array,
  policy: ReachPolicy | null | undefined,
): boolean {
  if (!policy?.reachable) return false;
  const flow = parseFlow(packet);
  if (!flow) return false;
  if (flow.protocol === ICMPV6) return flow.icmpType === ECHO_REQUEST;
  return isPortAllowed(policy, flow.destPort);
}

/** Whether a neighbor may send this to this computer itself unasked: to a port
 *  that is open to neighbors, or a ping. */
export function allowsUnsolicitedNodePacket(packet: Uint8Array, open: OpenPort): boolean {
  const flow = parseFlow(packet);
  if (!flow) return false;
  if (flow.protocol === ICMPV6) return flow.icmpType === ECHO_REQUEST;
  return open(flow.protocol === TCP ? "tcp" : "udp", flow.destPort);
}

/** Whether this packet leaves from a port that is open to neighbors. */
export function isFromOpenPort(packet: Uint8Array, open: OpenPort): boolean {
  const flow = parseFlow(packet);
  if (!flow || flow.protocol === ICMPV6) return false;
  return open(flow.protocol === TCP ? "tcp" : "udp", flow.srcPort);
}

function parseFlow(packet: Uint8Array): Flow | null {
  const parsed = parseIpv6Packet(packet);
  if (!parsed) return null;
  const base = {
    src: parsed.src,
    dest: parsed.dest,
  };
  if (parsed.nextHeader === ICMPV6) {
    if (parsed.payload.length < 8) return null;
    const type = checkedInvariant(parsed.payload[0], "required parsed.payload[0]");
    if (type !== ECHO_REQUEST && type !== ECHO_REPLY) return null;
    return {
      ...base,
      protocol: ICMPV6,
      icmpType: type,
      identifier:
        (checkedInvariant(parsed.payload[4], "required parsed.payload[4]") << 8) |
        checkedInvariant(parsed.payload[5], "required parsed.payload[5]"),
    };
  }
  if (parsed.nextHeader === UDP) {
    if (parsed.payload.length < 8) return null;
    return {
      ...base,
      protocol: UDP,
      srcPort: read16(parsed.payload, 0),
      destPort: read16(parsed.payload, 2),
    };
  }
  if (parsed.nextHeader === TCP) {
    if (parsed.payload.length < 20) return null;
    return {
      ...base,
      protocol: TCP,
      srcPort: read16(parsed.payload, 0),
      destPort: read16(parsed.payload, 2),
      tcpFlags: checkedInvariant(parsed.payload[13], "required parsed.payload[13]"),
    };
  }
  return null;
}

function directKey(flow: Flow, computer: string | null): string | null {
  if (flow.protocol === ICMPV6) {
    if (flow.icmpType !== ECHO_REPLY) return null;
    return `${String(ICMPV6)}|${hex(flow.src)}|${hex(flow.dest)}|${String(flow.identifier)}`;
  }
  return `${String(flow.protocol)}|${farEnd(flow, flow.src, computer)}:${String(flow.srcPort)}|${hex(flow.dest)}:${String(flow.destPort)}`;
}

function reverseKey(flow: Flow, computer: string | null): string | null {
  if (flow.protocol === ICMPV6) {
    if (flow.icmpType !== ECHO_REQUEST) return null;
    return `${String(ICMPV6)}|${hex(flow.dest)}|${hex(flow.src)}|${String(flow.identifier)}`;
  }
  return `${String(flow.protocol)}|${farEnd(flow, flow.dest, computer)}:${String(flow.destPort)}|${hex(flow.src)}:${String(flow.srcPort)}`;
}

function farEnd(flow: Flow, address: Uint8Array, computer: string | null): string {
  return flow.protocol === UDP && computer !== null ? `computer ${computer}` : hex(address);
}

function read16(bytes: Uint8Array, offset: number): number {
  return (
    (checkedInvariant(bytes[offset], "required bytes[offset]") << 8) |
    checkedInvariant(bytes[offset + 1], "required bytes[offset + 1]")
  );
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
