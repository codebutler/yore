// host-socket.ts — the shared "pc host-socket" seam for app runtimes (Wine's
// winsock, Executor's MacTCP .ipp, any future pure-JS raw-socket app).
//
// The model: apps running inside Wine/Executor are treated as pc apps. They do
// NOT get their own DHCP lease or virtual NIC — their sockets originate from pc
// itself (the vnet gateway, 10.0.2.1) and route centrally, exactly like a guest
// frame would but without a guest:
//
//   • LAN-local destination (inside the gateway subnet) → the connection is
//     originated from the lwIP gateway node via stack.tcp.connect and switched
//     across the bridge to the target guest — a same-subnet, on-link connect.
//   • everything else → handed straight to the Wisp uplink (wanHandle.openTcp),
//     the same path the DNS forwarder already uses. No lwIP L3 routing needed
//     (tcpip.js exposes no default-gateway/route primitive), and no per-runtime
//     lease.
//
// This module owns two things, both headless-testable under `bun test`:
//   1. classifyDest() — the pure LAN-vs-WAN routing decision (no I/O).
//   2. adaptByteStream() — wraps an lwIP {readable,writable} duplex into the
//      callback-shaped HostSocket the app servicers consume.
// The actual routing/connect lives in js/vnet/index.ts's hostConnect(), which
// has the live `stack` + `wanHandle`; this module stays dependency-light (no
// tcpip.js / wisp import) so the classifier imports clean headless.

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

/**
 * Decide how a destination routes. Pure — no I/O.
 * - A literal IPv4 in the LAN subnet → lan; outside → wan (the relay gets the IP).
 * - A name with a local DNS record → resolve it, then classify the result.
 * - Any other name → wan, passing the name through so the Wisp relay resolves it
 *   (matches the old winsock synthetic-DNS contract: real DNS happens at the
 *   gateway, not in the guest).
 */
export function classifyDest(host: string, c: DestClassifier): Dest {
  const name = host.trim();
  if (ipToLong(name) !== null) {
    return inSubnet(name, c.lanNetwork, c.lanNetmask)
      ? { kind: "lan", ip: name }
      : { kind: "wan", host: name };
  }
  const local = c.localRecords.get(name.toLowerCase());
  if (local) {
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
