// slirp-originate.ts — host-ORIGINATED TCP over the wan0 TUN slirp.
//
// Why this exists: the vendored tcpip.mjs `stack.tcp.connect` is IPv4-only —
// its host parser (`#i` → the strict dotted-quad `u()`) throws on any IPv6
// literal and `create_tcp_connection` takes a 4-byte address; the only
// v6-aware wasm export is `pc_set_lan6_prefix` (patch 0008). So a host-side
// connect INTO a guest's IPv6 address (the inbound half of cross-pc guest
// reachability, plan L8) cannot ride lwIP's own TCP client. Instead we use
// the slirp terminator attached to the wan0 TUN: its v86-ported TCPConnection
// retains the outbound `connect()`/SYN_SENT path, so we inject a
// host-originated SYN as a raw IP packet onto the TUN. lwIP receives it on
// wan0, routes it across the bridge to the guest (the bridge netif owns the
// keyed /64), and the guest's replies — addressed to an OFF-LAN source we
// pick — route back out the TUN to the same slirp, whose connection table
// matches the tuple. Net effect: a real end-to-end TCP handshake with the
// guest, terminated in JS on this side.
//
// The SOURCE address must be off-LAN from the guest's point of view (so its
// replies go via its default route → the gateway → the TUN, instead of
// dead-ending in on-link NDP for an address nobody answers). Callers pass it:
// the guest-connect serving half uses the REQUESTING pc's keyed prefix (so
// the served guest sees a truthful remote address); hostConnect uses this
// pc's own identity /128 sink address.
//
// Pure and headless-testable: no DOM, no tcpip import. wan.ts / sink.ts
// register the active originator for the live TUN slirp; consumers reach it
// via getOriginator().

import { Slirp, TCPConnection, TCP_STATE_ESTABLISHED, TCP_STATE_SYN_SENT } from "./wan/slirp.ts";
import { formatIp } from "./wan/codecs.ts";
import { adaptTcpConnection } from "./proxy/dispatch.ts";
import type { TcpConn } from "./services.ts";

export interface OriginateOpts {
  /** 16-byte source address (must be off-LAN for the guest — see header). */
  srcIp: Uint8Array;
  /** Source port; omit for an ephemeral one. */
  srcPort?: number;
  /** 16-byte destination (a guest address under this pc's keyed /64). */
  dstIp: Uint8Array;
  dstPort: number;
  /** Handshake bound (default 15s — mirrors HOST_CONNECT_MS). */
  timeoutMs?: number;
}

export interface Originator {
  connect6(opts: OriginateOpts): Promise<TcpConn>;
}

const DEFAULT_CONNECT_MS = 15_000;

let ephemeral = 49152;
function nextEphemeral(): number {
  ephemeral = ephemeral >= 65535 ? 49152 : ephemeral + 1;
  return ephemeral;
}

/**
 * Build an originator bound to a live TUN slirp. The returned connect6 sends
 * the SYN, registers the reply-direction tuple in the slirp's connection
 * table, and resolves with a WHATWG duplex once the guest's SYN/ACK lands.
 */
export function makeSlirpOriginator(slirp: Slirp): Originator {
  return {
    connect6({ srcIp, srcPort, dstIp, dstPort, timeoutMs = DEFAULT_CONNECT_MS }) {
      return new Promise<TcpConn>((resolve, reject) => {
        const conn = new TCPConnection(slirp, 6);
        // Reply-direction tuple: inbound frames arrive src=guest, dest=us.
        let sport = srcPort ?? nextEphemeral();
        let tuple = `${formatIp(dstIp)}:${dstPort}:${formatIp(srcIp)}:${sport}`;
        // Avoid clobbering a live flow on tuple collision (ephemeral reuse).
        for (let i = 0; srcPort == null && slirp.tcpConn.has(tuple) && i < 16; i++) {
          sport = nextEphemeral();
          tuple = `${formatIp(dstIp)}:${dstPort}:${formatIp(srcIp)}:${sport}`;
        }
        if (slirp.tcpConn.has(tuple)) {
          reject(new Error(`vnet: tuple in use: ${tuple}`));
          return;
        }
        conn.tuple = tuple;
        // MACs are synthetic on the TUN path (stripped before lwIP sees them).
        conn.hsrc = new Uint8Array(slirp.ctx.routerMac);
        conn.hdest = new Uint8Array(slirp.ctx.routerMac);
        conn.psrc = new Uint8Array(srcIp);
        conn.sport = sport;
        conn.pdest = new Uint8Array(dstIp);
        conn.dport = dstPort;

        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          conn.release();
          reject(new Error(`vnet: v6 connect to [${formatIp(dstIp)}]:${dstPort} timed out`));
        }, timeoutMs);

        conn.onConnect = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          // adaptTcpConnection re-wires onData/onClose/onShutdown for the
          // established phase; onConnect has already fired so nothing races.
          resolve(adaptTcpConnection(conn));
        };
        conn.onClose = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error(`vnet: v6 connect to [${formatIp(dstIp)}]:${dstPort} refused`));
        };

        slirp.tcpConn.set(tuple, conn);
        conn.connect(); // sends the SYN → TCP_STATE_SYN_SENT
        if (conn.state !== TCP_STATE_SYN_SENT && conn.state !== TCP_STATE_ESTABLISHED) {
          // Defensive — connect() cannot currently fail synchronously.
          settled = true;
          clearTimeout(timer);
          conn.release();
          reject(new Error("vnet: originate failed"));
        }
      });
    },
  };
}

// ── Active-originator registry (set by wan.ts / sink.ts while their TUN
//    terminator is up; only one is live at a time). ─────────────────────────

let active: Originator | null = null;

export function setOriginator(o: Originator | null): void {
  active = o;
}

export function getOriginator(): Originator | null {
  return active;
}
