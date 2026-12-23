// services.js — host services on the virtual LAN (sdk/system/vnet/internal).
//
// A service is a TCP or UDP listener on the vnet stack that guests reach at the
// gateway IP (the 9P VFS export on 564, the /Ctl desktop-control bridge on
// 1024, …). This is the seam that turns "guests have IP addresses" into
// "guests have things to connect to" — any guest OS with a TCP stack gets the
// integration without a paravirtual device model.
//
// Registration is independent of stack lifetime, mirroring how tap ports work
// in index.js: register any time; index.js calls attachAll(stack) on enable
// and detachAll() on disable, and a registration made while the stack is up
// attaches immediately.
//
// WHO MAY REACH IT. The stack also answers on this computer's YoreNet address,
// so a service says whether other computers may use it (`neighbors: true`).
// Otherwise only this computer and its guests can: YoreNet's packet gate
// (overlay/transport.ts) asks neighborsMayReach() for the port, and each
// connection and datagram is checked by its sender here as well.
// Loads headless under `bun test`; the optional TCP
// trace reads the safe platform storage seam, never the DOM directly.

import { readLocalStorage } from "../../../platform/storage.ts";
import type { OwnSide } from "./own-side.ts";

/** A guest-facing TCP connection as tcpip.js yields it from a listener. */
export interface TcpConn {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  /** Endpoints supplied by tcpip.js for real lwIP connections. Synthetic
   * local-service pairs omit them. */
  readonly local?: { address: string; port: number };
  readonly remote?: { address: string; port: number };
}

/** What the stack's listener yields: closing it ends the connection at once. */
interface AcceptedConn extends TcpConn {
  close(): Promise<void>;
}

interface ServiceEntry {
  port: number;
  label: string;
  neighbors: boolean;
  onConnection: (conn: TcpConn) => void;
  listening: boolean;
  /** True while `tcp.listen()` is in flight — blocks a second startListener. */
  listenStarting: boolean;
  /** Bumped each time this entry opens a listen(); accept loops only dispatch
   *  when their captured epoch still matches — prevents double dispatch if
   *  startListener races (register-while-up + attachAll) and stacks two
   *  lwIP listen()s on the same port. */
  listenEpoch: number;
}

/** A UDP datagram delivered by tcpip.js, including its receiving endpoint. */
export interface UdpDatagram {
  readonly host: string;
  readonly port: number;
  readonly local?: { address: string; port: number };
  readonly data: Uint8Array;
}

export interface UdpServiceDatagram extends UdpDatagram {
  /** Send a datagram back to this datagram's source through the same socket. */
  reply(data: Uint8Array): Promise<void>;
}

interface UdpSocket {
  readonly readable: ReadableStream<UdpDatagram>;
  readonly writable: WritableStream<UdpDatagram>;
  close(): Promise<void>;
}

interface UdpServiceEntry {
  port: number;
  label: string;
  neighbors: boolean;
  onDatagram: (datagram: UdpServiceDatagram) => void | Promise<void>;
  listening: boolean;
  listenStarting: boolean;
  listenEpoch: number;
  socket: UdpSocket | null;
  writer: WritableStreamDefaultWriter<UdpDatagram> | null;
}

/**
 * The subset of tcpip.js's NetworkStack this module drives — just enough to
 * open a listener. tcpip.js is vendored/minified with no shipped .d.ts and
 * `vendor/` is excluded from the project tsconfig, so this is hand-declared
 * from actual usage (mirrors the equivalent slice of index.ts's own
 * NetworkStack interface, kept separate here to avoid a cross-module type
 * dependency between the two leaf modules).
 */
interface ServiceStack {
  tcp: {
    listen(opts: { host?: string; port: number }): Promise<AsyncIterable<AcceptedConn>>;
  };
  udp: {
    open(opts?: { host?: string; port?: number }): Promise<UdpSocket>;
  };
}

/** Map<port, ServiceEntry> — one service per port. */
const services: Map<number, ServiceEntry> = new Map();
/** UDP has its own port namespace, just as it does in an OS socket table. */
const udpServices: Map<number, UdpServiceEntry> = new Map();

/** The live tcpip.js stack while attached, else null. */
let liveStack: ServiceStack | null = null;
/** Places a sender while attached; null: nobody can be placed. */
let ownSide: OwnSide | null = null;
// Bumped on every attach/detach so a stale accept loop from a torn-down stack
// can notice and stop dispatching (the old stack object is discarded wholesale
// on disable; its listeners die with it, but the for-await may still be
// parked — the generation check keeps a late wakeup from reaching handlers).
let generation = 0;

/**
 * Register a host service on the virtual LAN. If the stack is currently up,
 * the listener starts immediately; otherwise it starts on the next attachAll.
 *
 * `neighbors: true` lets other computers on YoreNet connect too. Then
 * `fromOwnSide(conn)` tells the handler who it is serving.
 */
export function registerService({
  port,
  label,
  neighbors = false,
  onConnection,
}: {
  port: number;
  label: string;
  neighbors?: boolean;
  onConnection: (conn: TcpConn) => void;
}): { port: number; unregister: () => void } {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`vnet service: invalid port ${String(port)}`);
  }
  const existing = services.get(port);
  if (existing) {
    throw new Error(`vnet service: port ${String(port)} already registered (${existing.label})`);
  }
  /** @type {ServiceEntry} */
  const entry: ServiceEntry = {
    port,
    label: label || `port ${String(port)}`,
    neighbors,
    onConnection,
    listening: false,
    listenStarting: false,
    listenEpoch: 0,
  };
  services.set(port, entry);
  if (liveStack) {
    // Skip if a listen is already running / in flight for this entry.
    if (!entry.listening && !entry.listenStarting) {
      startListener(liveStack, entry, generation).catch((err: unknown) => {
        console.warn(`vnet: service ${entry.label} failed to listen on :${String(port)}:`, err);
      });
    }
  }
  return {
    port,
    unregister() {
      // The lwIP listener itself has no close; it dies with the stack. Marking
      // the entry gone stops dispatch (accept loop checks the map) and skips
      // it on the next attach.
      services.delete(port);
    },
  };
}

/**
 * Register a UDP host service. Registration follows the same stack-lifetime
 * rules as registerService(), but occupies the UDP rather than TCP namespace.
 */
export function registerUdpService({
  port,
  label,
  neighbors = false,
  onDatagram,
}: {
  port: number;
  label: string;
  neighbors?: boolean;
  onDatagram: (datagram: UdpServiceDatagram) => void | Promise<void>;
}): {
  port: number;
  send: (host: string, port: number, data: Uint8Array) => Promise<void>;
  unregister: () => void;
} {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`vnet UDP service: invalid port ${String(port)}`);
  }
  const existing = udpServices.get(port);
  if (existing) {
    throw new Error(
      `vnet UDP service: port ${String(port)} already registered (${existing.label})`,
    );
  }
  const entry: UdpServiceEntry = {
    port,
    label: label || `UDP port ${String(port)}`,
    neighbors,
    onDatagram,
    listening: false,
    listenStarting: false,
    listenEpoch: 0,
    socket: null,
    writer: null,
  };
  udpServices.set(port, entry);
  if (liveStack) {
    void startUdpListener(liveStack, entry, generation).catch((err: unknown) => {
      console.warn(`vnet: UDP service ${entry.label} failed to listen on :${String(port)}:`, err);
    });
  }
  return {
    port,
    async send(host: string, dstPort: number, data: Uint8Array): Promise<void> {
      const w = entry.writer;
      if (!w) return;
      await w.write({ host, port: dstPort, data });
    },
    unregister() {
      if (udpServices.get(port) !== entry) return;
      udpServices.delete(port);
      entry.listenEpoch++;
      entry.listening = false;
      entry.writer = null;
      const socket = entry.socket;
      entry.socket = null;
      void socket?.close().catch(() => {});
    },
  };
}

/** @param {ServiceStack} stack @param {ServiceEntry} entry @param {number} gen */
async function startListener(stack: ServiceStack, entry: ServiceEntry, gen: number) {
  if (entry.listening || entry.listenStarting) return;
  // Claim this listen epoch BEFORE await listen() so a concurrent startListener
  // on the same entry (register-while-up racing attachAll) loses the dispatch
  // race even if both listen() calls succeed.
  const epoch = ++entry.listenEpoch;
  entry.listenStarting = true;
  let listener;
  try {
    listener = await stack.tcp.listen({ port: entry.port });
  } finally {
    entry.listenStarting = false;
  }
  if (gen !== generation || entry.listenEpoch !== epoch) return;
  entry.listening = true;
  // Accept loop: runs until the stack is torn down (the iterator dies with the
  // stack) or the generation / listen epoch moves on. Per-connection handler
  // errors must not kill the loop.
  void (async () => {
    try {
      for await (const conn of listener) {
        if (gen !== generation) return;
        // Dispatch via the LIVE map entry. After unregister + re-register on
        // the same port, this loop's closed-over `entry` is stale — a has(port)
        // check alone would keep calling the old onConnection (and a second
        // listen() from re-register means two accept loops). Identity match
        // drops conns on the orphaned listener; only the current entry's loop
        // (or a replaced handler on the same entry) may dispatch.
        const current = services.get(entry.port);
        if (current !== entry) continue;
        if (current.listenEpoch !== epoch) continue;
        if (!current.neighbors && !fromOwnSide(conn)) {
          conn.close().catch(() => {});
          continue;
        }
        try {
          current.onConnection(conn);
        } catch (err) {
          console.warn(`vnet: service ${entry.label} connection handler threw:`, err);
        }
      }
    } catch (err) {
      if (gen === generation && entry.listenEpoch === epoch) {
        console.warn(`vnet: service ${entry.label} accept loop ended:`, err);
      }
    } finally {
      if (gen === generation && entry.listenEpoch === epoch) entry.listening = false;
    }
  })();
}

async function startUdpListener(stack: ServiceStack, entry: UdpServiceEntry, gen: number) {
  if (entry.listening || entry.listenStarting) return;
  const epoch = ++entry.listenEpoch;
  entry.listenStarting = true;
  let socket: UdpSocket;
  try {
    socket = await stack.udp.open({ port: entry.port });
  } finally {
    entry.listenStarting = false;
  }
  if (gen !== generation || entry.listenEpoch !== epoch || udpServices.get(entry.port) !== entry) {
    await socket.close().catch(() => {});
    return;
  }
  entry.socket = socket;
  entry.listening = true;
  const writer = socket.writable.getWriter();
  entry.writer = writer;
  void (async () => {
    try {
      for await (const datagram of streamValues(socket.readable)) {
        if (gen !== generation) return;
        const current = udpServices.get(entry.port);
        if (current !== entry || current.listenEpoch !== epoch) continue;
        if (!current.neighbors && !ownSide?.(datagram.host)) continue;
        const delivered: UdpServiceDatagram = {
          ...datagram,
          reply(data) {
            return writer.write({
              host: datagram.host,
              port: datagram.port,
              data,
            });
          },
        };
        void Promise.resolve(current.onDatagram(delivered)).catch((err: unknown) => {
          console.warn(`vnet: UDP service ${entry.label} datagram handler threw:`, err);
        });
      }
    } catch (err) {
      if (gen === generation && entry.listenEpoch === epoch) {
        console.warn(`vnet: UDP service ${entry.label} receive loop ended:`, err);
      }
    } finally {
      if (entry.writer === writer) entry.writer = null;
      writer.releaseLock();
      if (gen === generation && entry.listenEpoch === epoch) {
        entry.listening = false;
        entry.socket = null;
      }
    }
  })();
}

/** Whether this computer or a guest of its own is at the other end. False when
 *  that cannot be told. */
export function fromOwnSide(conn: Pick<TcpConn, "remote">): boolean {
  return conn.remote !== undefined && ownSide?.(conn.remote.address) === true;
}

/** Whether other computers on YoreNet may reach this port. */
export function neighborsMayReach(protocol: "tcp" | "udp", port: number): boolean {
  return (protocol === "tcp" ? services : udpServices).get(port)?.neighbors === true;
}

/** Iterate a ReadableStream without depending on browser async-iterator support. */
async function* streamValues<T>(stream: ReadableStream<T>): AsyncGenerator<T> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Replace the connection handler for an already-registered port without
 * opening another lwIP listen. Used by telnetd/sshd stop→start so we don't
 * stack accept loops on :23/:22 (unregister + registerService would).
 */
export function setServiceHandler(
  port: number,
  onConnection: (conn: TcpConn) => void,
  label?: string,
): void {
  const existing = services.get(port);
  if (!existing) {
    throw new Error(`vnet service: no service registered on :${String(port)}`);
  }
  existing.onConnection = onConnection;
  if (label) existing.label = label;
}

/**
 * Start listeners for every registered service on a freshly-enabled stack.
 * Called by index.js enable(); failures are per-service (a bad service must
 * not take the LAN down).
 * @param stack the live tcpip.js stack
 * @param isOwnSide tells this computer's and its guests' addresses from others
 */
export async function attachAll(stack: ServiceStack, isOwnSide: OwnSide) {
  liveStack = stack;
  ownSide = isOwnSide;
  const gen = ++generation;
  for (const entry of services.values()) {
    // registerService-while-up may already have an accept loop; starting
    // another listen() on the same port stacks handlers (two IAC greetings
    // into one Flynn TCPRcv). Only (re)listen when idle.
    if (entry.listening || entry.listenStarting) continue;
    try {
      await startListener(stack, entry, gen);
    } catch (err) {
      console.warn(`vnet: service ${entry.label} failed to listen on :${String(entry.port)}:`, err);
    }
  }
  for (const entry of udpServices.values()) {
    if (entry.listening || entry.listenStarting) continue;
    try {
      await startUdpListener(stack, entry, gen);
    } catch (err) {
      console.warn(
        `vnet: UDP service ${entry.label} failed to listen on :${String(entry.port)}:`,
        err,
      );
    }
  }
}

/** Drop the stack reference; listeners die with the stack. Called by disable(). */
export function detachAll() {
  liveStack = null;
  ownSide = null;
  generation++;
  for (const entry of services.values()) entry.listening = false;
  for (const entry of udpServices.values()) {
    entry.listenEpoch++;
    entry.listening = false;
    entry.writer = null;
    const socket = entry.socket;
    entry.socket = null;
    void socket?.close().catch(() => {});
  }
}

/**
 * Adapt a tcpip.js connection's web streams onto the callback conn surface
 * (`onData`/`write`/`onClose`/`close`) that the stream-protocol consumers use —
 * the same shape the vsock device yields per connection, so a protocol handler
 * written for one transport (sdk/lib/emulator/internal/guest-ctl/protocol.js `handleCtlConnection`,
 * the 9P frame splitter) binds to either unchanged.
 * @param {TcpConn} conn
 */
export function connSurface(conn: TcpConn) {
  const writer = conn.writable.getWriter();
  /** @type {((b: Uint8Array) => void) | null} */
  let onData: ((b: Uint8Array) => void) | null = null;
  /** @type {(() => void) | null} */
  let onClose: (() => void) | null = null;
  let closed = false;
  const fireClose = () => {
    if (closed) return;
    closed = true;
    onClose?.();
  };
  void (async () => {
    const reader = conn.readable.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value.length)
          (onData as ((b: Uint8Array) => void) | null)?.(
            value instanceof Uint8Array ? value : new Uint8Array(value),
          );
      }
    } catch {
      // peer reset — treated as close
    } finally {
      fireClose();
    }
  })().catch((error: unknown) => {
    console.warn("vnet: connection close callback failed:", error);
  });
  return {
    /** @param {(b: Uint8Array) => void} cb */
    onData(cb: (b: Uint8Array) => void) {
      onData = cb;
    },
    /** @param {() => void} cb */
    onClose(cb: () => void) {
      onClose = cb;
    },
    /** @param {Uint8Array} bytes */
    write(bytes: Uint8Array) {
      if (closed) return;
      writer.write(bytes).then(
        () => {
          if (readLocalStorage("yore.guestCtl.debug") === "1")
            console.debug("[guest-ctl] tcp-written", bytes.length);
        },
        (error: unknown) => {
          if (readLocalStorage("yore.guestCtl.debug") === "1")
            console.debug("[guest-ctl] tcp-write-failed", String(error));
          fireClose();
        },
      );
    },
    close() {
      fireClose();
      writer.close().catch(() => {});
      conn.readable.cancel().catch(() => {});
    },
  };
}

/** Public status shape for getStatus()/control panels. */
export function listServices() {
  return [
    ...[...services.values()].map((s) => ({
      protocol: "tcp" as const,
      port: s.port,
      label: s.label,
      neighbors: s.neighbors,
      listening: s.listening,
    })),
    ...[...udpServices.values()].map((s) => ({
      protocol: "udp" as const,
      port: s.port,
      label: s.label,
      neighbors: s.neighbors,
      listening: s.listening,
    })),
  ];
}

/** Drop a single registration (idempotent). */
export function unregisterService(port: number): void {
  services.delete(port);
}

/**
 * Test-only: clear every host-service registration. vnet.enable() →
 * ensureGuestServices() leaves :80/:564/:1024 in this map for the process
 * lifetime; serial bun-test files that also call serveCtlTcp/serveNinePTcp
 * need a clean slate.
 */
export function resetServicesForTests(): void {
  services.clear();
  for (const entry of udpServices.values()) void entry.socket?.close().catch(() => {});
  udpServices.clear();
  liveStack = null;
  ownSide = null;
  generation++;
}
