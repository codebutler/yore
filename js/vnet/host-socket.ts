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
}

/**
 * Where a connect should go. `lan` carries a resolved literal IP (fed to
 * stack.tcp.connect); `wan` carries whatever the caller asked for (a hostname
 * or a literal off-LAN IP), passed to the Wisp relay which does the real DNS —
 * the same "let the gateway resolve it" contract Wine's synthetic-DNS path had.
 */
export type Dest = { kind: "lan"; ip: string } | { kind: "wan"; host: string };

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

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
