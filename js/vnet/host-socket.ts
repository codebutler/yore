// host-socket.ts — the shared "pc host-socket" seam for app runtimes (Wine's
// winsock, Executor's MacTCP .ipp, the terminal's curl, any pure-JS raw-socket
// app).
//
// The model: apps running inside those runtimes are treated as pc apps. They do
// NOT get their own DHCP lease or virtual NIC — their sockets originate from pc
// itself (the vnet gateway, 10.0.2.1) and route through the ONE lwIP stack,
// exactly like a guest frame would but without a guest. Every destination is
// handed to stack.tcp.connect and lwIP decides the route:
//
//   • Loopback (127.0.0.1 / ::1 / "localhost") → the gateway IP (10.0.2.1).
//     Host services (telnetd/sshd/9P/Ctl) listen on the stack; guests reach
//     them at the gateway. Dialing the stack's own 127.0.0.1 is NOT reliable
//     once wan0 (a /0 TUN) is present — lwIP's netif scan can black-hole
//     loopback connects — so we always rewrite to the gateway address, which
//     hairpins correctly in both wan-up and wan-down configurations. Never
//     WAN, never the browser host's real 127.0.0.1.
//   • LAN-local destination (inside the gateway subnet) → switched across the
//     bridge to the target guest — a same-subnet, on-link connect (or hairpin
//     back to a host service on the gateway).
//   • everything else → forwarded out the wan0 TUN (pc#714's /0 default route)
//     and re-originated by the slirp terminator as a Wisp stream. There is no
//     separate Wisp path and no per-runtime lease — the stack is the router and
//     the wan0 terminator is its single external route.
//
// This module owns two pure, headless-testable pieces:
//   1. classifyDest() — decides LAN (resolve to an on-LAN IP) vs WAN (resolve
//      the name through the gateway resolver first, then connect). No I/O.
//   2. adaptByteStream() — wraps an lwIP {readable,writable} duplex into the
//      callback-shaped HostSocket the app servicers consume.
// The live routing/connect + name resolution live in js/vnet/index.ts's
// hostConnect()/hostResolve() (which hold the `stack` + `wanHandle`); this
// module stays dependency-light (no tcpip.js / wisp import) so it imports clean
// headless.

/**
 * One live upstream connection as an app runtime drives it. Deliberately the
 * SAME shape as Wine's winsock `SockStream` (js/apps/wine/worker/winsock.ts)
 * and what Executor's MacTCP veneer will consume: a callback duplex, not a
 * WHATWG stream, because the consumers are blocking/completion-driven (Wine's
 * SAB servicer awaits onData/onClose; MacTCP's ASR fires on the same edges).
 * `onClose(error)` — error=true is a reset (→ WSAECONNRESET / MacTCP abort),
 * error=false a graceful peer close (→ EOF / connectionClosing).
 */
export interface HostSocket {
  send(bytes: Uint8Array): void;
  close(): void;
  onData: ((bytes: Uint8Array) => void) | null;
  onClose: ((error: boolean) => void) | null;
}

/** Inputs classifyDest needs — all derived from the live vnet config. */
export interface DestClassifier {
  /** LAN network address, dotted (e.g. "10.0.2.0"). */
  lanNetwork: string;
  /** LAN netmask, dotted (e.g. "255.255.255.0"). */
  lanNetmask: string;
  /** pc's own address (the gateway, e.g. "10.0.2.1") — loopback rewrites here. */
  gatewayIp: string;
  /** Local DNS records, name(lowercased) → dotted IP (config.dnsRecords). */
  localRecords: Map<string, string>;
  /** This pc's LAN /64 IPv6 prefix (16 bytes, host bits zero). Optional —
   *  without it every non-legacy v6 literal classifies per the block rules. */
  lan6Network?: Uint8Array;
  lan6PrefixLen?: number;
}

/**
 * Where a connect should go. `lan` carries a resolved literal IPv4 (fed to
 * stack.tcp.connect); `lan6` a literal on-LAN IPv6 (the v4-only vendored
 * stack can't dial it — the caller routes it via the slirp originator, see
 * js/vnet/slirp-originate.ts); `wan` carries whatever the caller asked for
 * (a hostname or a literal off-LAN IP), passed to the Wisp relay which does
 * the real DNS; `reject` is a destination that must NEVER egress (a foreign
 * keyed-overlay address — routing it out would loop our own divert traffic
 * back through the relay).
 */
export type Dest =
  | { kind: "lan"; ip: string }
  | { kind: "lan6"; ip: string }
  | { kind: "wan"; host: string }
  | { kind: "reject"; reason: string };

import { parseIpv6Text, formatIp } from "./wan/codecs.ts";
import { isKeyedLanAddress, isYore6Address } from "./yore6-addr.ts";

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Legacy shared guest LAN /64 — still classified on-LAN (old bookmarks). */
const LEGACY_LAN6 = Uint8Array.of(0xfd, 0xcb, 0, 0, 0, 0, 0, 2);

/** Parse an IPv6 literal (with or without URL brackets), or null. */
export function parseV6Literal(host: string): Uint8Array | null {
  let h = host.trim();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (!h.includes(":")) return null;
  try {
    const bytes = parseIpv6Text(h);
    return bytes.length === 16 ? bytes : null;
  } catch {
    return null;
  }
}

/** True when addr's leading prefixLen bits equal network's. */
function inPrefix6(addr: Uint8Array, network: Uint8Array, prefixLen: number): boolean {
  const bytes = prefixLen >> 3;
  const rem = prefixLen & 7;
  for (let i = 0; i < bytes; i++) if (addr[i] !== network[i]) return false;
  if (rem) {
    const mask = (0xff << (8 - rem)) & 0xff;
    if (((addr[bytes] ?? 0) & mask) !== ((network[bytes] ?? 0) & mask)) return false;
  }
  return true;
}

/** Parse a strict dotted-quad IPv4 to a >>>0 long, or null if malformed. */
function ipToLong(ip: string): number | null {
  const m = IPV4_RE.exec(ip.trim());
  if (!m) return null;
  let acc = 0;
  for (let i = 1; i <= 4; i++) {
    const n = Number(m[i]);
    if (n > 255) return null;
    acc = (acc << 8) + n;
  }
  return acc >>> 0;
}

/** True when `ip` (dotted) falls inside network/netmask (both dotted). */
function inSubnet(ip: string, network: string, netmask: string): boolean {
  const a = ipToLong(ip);
  const net = ipToLong(network);
  const mask = ipToLong(netmask);
  if (a === null || net === null || mask === null) return false;
  return (a & mask) >>> 0 === (net & mask) >>> 0;
}

/** True when `host` is the conventional loopback name/address. */
export function isLoopbackHost(host: string): boolean {
  const n = host.trim().toLowerCase();
  return n === "127.0.0.1" || n === "::1" || n === "localhost";
}

/**
 * Decide how a destination routes. Pure — no I/O.
 * - Loopback (127.0.0.1 / ::1 / localhost) → lan at the gateway IP. See the
 *   module header: stack loopback is unreliable with wan0; gateway hairpin is.
 * - A literal IPv4 in the LAN subnet → lan; outside → wan (carrying the literal).
 * - A name with a local DNS record → resolve it, then classify the result.
 * - Any other name → wan, passing the name through for the gateway resolver
 *   (hostResolve) to turn into a literal before the stack routes it out wan0.
 */
export function classifyDest(host: string, c: DestClassifier): Dest {
  const name = host.trim();
  if (isLoopbackHost(name)) {
    return { kind: "lan", ip: c.gatewayIp };
  }
  const v6 = parseV6Literal(name);
  if (v6) {
    // Own LAN /64 (identity-derived, from the live config) → on-LAN.
    if (c.lan6Network && inPrefix6(v6, c.lan6Network, c.lan6PrefixLen ?? 64)) {
      return { kind: "lan6", ip: formatIp(v6) };
    }
    // Legacy shared guest LAN — still on-LAN for old bookmarks/configs.
    if (inPrefix6(v6, LEGACY_LAN6, 64)) {
      return { kind: "lan6", ip: formatIp(v6) };
    }
    // Foreign keyed-overlay space (sink /48 or keyed LAN /20): a host socket
    // must never dial it as WAN — that would loop divert-only traffic out the
    // relay. (Guest traffic to these is diverted on the TUN; host-side
    // support is future work.)
    if (isYore6Address(v6) || isKeyedLanAddress(v6)) {
      return { kind: "reject", reason: "keyed-overlay destination" };
    }
    // Any other v6 literal — off-LAN.
    return { kind: "wan", host: formatIp(v6) };
  }
  if (ipToLong(name) !== null) {
    return inSubnet(name, c.lanNetwork, c.lanNetmask)
      ? { kind: "lan", ip: name }
      : { kind: "wan", host: name };
  }
  const local = c.localRecords.get(name.toLowerCase());
  if (local) {
    // A DNS record that points at loopback still means "this pc".
    if (isLoopbackHost(local)) return { kind: "lan", ip: c.gatewayIp };
    return inSubnet(local, c.lanNetwork, c.lanNetmask)
      ? { kind: "lan", ip: local }
      : { kind: "wan", host: local };
  }
  return { kind: "wan", host: name };
}

/** An lwIP TCP connection as tcpip.js hands it back (a WHATWG byte duplex). */
export interface ByteDuplex {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

/**
 * Wrap an lwIP {readable,writable} byte duplex (from stack.tcp.connect) into the
 * callback-shaped HostSocket. A reader pump drives onData; the readable ending
 * is a graceful close (onClose(false)), an error is a reset (onClose(true)).
 * onData/onClose are assigned by the caller AFTER this returns; the pump is
 * started on a microtask so the first chunk can't fire before the caller wires
 * its handlers.
 */
export function adaptByteStream(duplex: ByteDuplex): HostSocket {
  const writer = duplex.writable.getWriter();
  const reader = duplex.readable.getReader();
  let closed = false;

  const sock: HostSocket = {
    onData: null,
    onClose: null,
    send(bytes) {
      writer.write(bytes).catch(() => {});
    },
    close() {
      if (closed) return;
      closed = true;
      writer.close().catch(() => {});
      reader.cancel().catch(() => {});
    },
  };

  // Defer so the caller has wired onData/onClose before any chunk is delivered.
  queueMicrotask(async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) sock.onData?.(value);
      }
      if (!closed) sock.onClose?.(false);
    } catch {
      if (!closed) sock.onClose?.(true);
    }
  });

  return sock;
}
