// udp.ts — UDP conntrack for the wan0 uplink. Each guest UDP flow, keyed by
// the full 4-tuple (guestIp, guestPort, remoteIp, remotePort), is mapped to one
// Wisp UDP stream; replies route back to the originating guest port, and flows
// idle past a timeout are reaped. This is the net-new piece over v86, whose
// Wisp client was TCP-only (its send() left a "forward UDP once supported" TODO).
//
// Pure and headless-safe: the clock is injected (defaults to Date.now), so
// `bun test` drives reaping deterministically. See ./PORT.md.

import type { WispStream } from "./wisp-client.ts";
import type { UdpDatagram } from "./slirp.ts";
import { formatIp } from "./codecs.ts";

const DEFAULT_IDLE_MS = 30000; // typical UDP conntrack idle window

export interface UdpConntrackDeps {
  /** Open a Wisp UDP stream to host:port (wired by wan.ts to the WispClient). */
  openUdpStream(host: string, port: number): WispStream;
  /** Deliver a reply datagram back to the guest (slirp.deliverUdp). */
  deliverReply(dg: UdpDatagram, data: Uint8Array): void;
  now?: () => number;
  idleMs?: number;
}

interface Flow {
  key: string;
  stream: WispStream;
  dg: UdpDatagram; // first datagram — carries the guest addressing for replies
  lastSeen: number;
}

function keyOf(dg: UdpDatagram): string {
  return `${formatIp(dg.guestIp)}:${String(dg.guestPort)}:${formatIp(dg.remoteIp)}:${String(dg.remotePort)}`;
}

export class UdpConntrack {
  private deps: UdpConntrackDeps;
  private now: () => number;
  private idleMs: number;
  private flows = new Map<string, Flow>();

  constructor(deps: UdpConntrackDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.idleMs = deps.idleMs ?? DEFAULT_IDLE_MS;
  }

  get size(): number {
    return this.flows.size;
  }

  /** Guest → wan: relay a datagram, opening (or reusing) the flow's Wisp stream. */
  handle(dg: UdpDatagram): void {
    const key = keyOf(dg);
    let flow = this.flows.get(key);
    if (!flow) {
      const stream = this.deps.openUdpStream(formatIp(dg.remoteIp), dg.remotePort);
      flow = { key, stream, dg, lastSeen: this.now() };
      stream.onData = (data) => {
        const f = this.flows.get(key);
        if (!f) return;
        f.lastSeen = this.now();
        this.deps.deliverReply(f.dg, data);
      };
      stream.onClose = () => {
        this.flows.delete(key);
      };
      this.flows.set(key, flow);
    }
    flow.lastSeen = this.now();
    flow.stream.send(dg.data);
  }

  /** Close and drop every flow idle longer than idleMs. Call periodically. */
  reap(): void {
    const cutoff = this.now() - this.idleMs;
    for (const [key, flow] of this.flows) {
      if (flow.lastSeen <= cutoff) {
        flow.stream.close();
        this.flows.delete(key);
      }
    }
  }

  /** Close every flow (wan disable). */
  clear(): void {
    for (const flow of this.flows.values()) {
      flow.stream.close();
    }
    this.flows.clear();
  }
}
