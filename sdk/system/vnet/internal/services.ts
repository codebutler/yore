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
// WHO MAY REACH IT. A listener names its service, and the table in reach.ts says
// whom that service answers; without a name it answers nobody. Each connection
// and datagram is checked here by who opened it: what this computer opened itself
// is told by the note trackOpener() and noteUdpOpener() took of it, a guest and a
// neighbor by the way they came in (openWayIn, openerOf below), and what neither
// tells is refused. No address decides it. YoreNet's packet
// gate (overlay/transport.ts) asks neighborsMayReach() for the port as well.
// Loads headless under `bun test`; the optional TCP
// trace reads the safe platform storage seam, never the DOM directly.

import { readLocalStorage } from "../../../platform/storage.ts";
import { Arrivals, connectionKey, datagramKey, RecentMap } from "./arrivals.ts";
import { formatIp } from "./wan/codecs.ts";
import { answers, type Opener, type ServiceName } from "./reach.ts";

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
  service: string | undefined;
  onConnection: (conn: TcpConn, opener: Opener) => void;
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
  service: string | undefined;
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
/** Tells the stack's own addresses while attached (heldAddress). */
let isHeld: ((address: string) => boolean) | null = null;
// Bumped on every attach/detach so a stale accept loop from a torn-down stack
// can notice and stop dispatching (the old stack object is discarded wholesale
// on disable; its listeners die with it, but the for-await may still be
// parked — the generation check keeps a late wakeup from reaching handlers).
let generation = 0;

/**
 * Register a host service on the virtual LAN. If the stack is currently up,
 * the listener starts immediately; otherwise it starts on the next attachAll.
 *
 * `service` is its row in the table of who may reach it (reach.ts). A manifest's
 * protocol is passed as it stands: one the table does not have answers nobody,
 * and so does a listener without a name. The handler is told who it serves.
 */
export function registerService({
  port,
  label,
  service,
  onConnection,
}: {
  port: number;
  label: string;
  service?: ServiceName | (string & {});
  onConnection: (conn: TcpConn, opener: Opener) => void;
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
    service,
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
  service,
  onDatagram,
}: {
  port: number;
  label: string;
  service?: ServiceName | (string & {});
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
    service,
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
        const deliver = (opener: Opener | null): void => {
          if (gen !== generation) return;
          const current = services.get(entry.port);
          if (current !== entry) return;
          if (current.listenEpoch !== epoch) return;
          if (opener === null || !answers(current.service, opener)) {
            conn.close().catch(() => {});
            return;
          }
          try {
            current.onConnection(conn, opener);
          } catch (err) {
            console.warn(`vnet: service ${entry.label} connection handler threw:`, err);
          }
        };
        // Taken for every connection, whoever listens now, so that no note of
        // an old one is left for a later one to find.
        const opener = openerOf(conn);
        if (opener instanceof Promise) void opener.then(deliver);
        else deliver(opener);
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
        if (!answersDatagram(current.service, datagram, entry.port)) continue;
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

/** Who opened each connection of this computer's own, by its two ends, until
 *  the listener has asked. The stack hands out more ports in a row than this
 *  holds, so a note is gone before its ends can be another connection's. */
const openers = new RecentMap<Opener>(1024);
/** Connections of this computer's own that have not been made yet. */
const opening = new Set<Promise<unknown>>();
/** Who opened each UDP socket of this computer's own, by its port. */
const udpOpeners = new Map<number, Opener>();
/** The ways into this computer, and who comes in by each. */
const waysIn = new Map<Arrivals, Opener>();

/**
 * Note who opens a connection. Every connection this computer opens is noted
 * here with its `connect()`, wherever it goes. The listener may accept it
 * before connect() answers, so it waits for those that are still being made.
 */
export function trackOpener(stack: object, opener: Opener, connecting: Promise<TcpConn>): void {
  const made = connecting.then(
    ({ local, remote }) => {
      const key = local && remote && connectionKey(local, remote);
      if (stack === liveStack && key) openers.set(key, opener);
    },
    () => {},
  );
  opening.add(made);
  void made.then(() => opening.delete(made));
}

/** Note who opened the UDP socket on `port`; the next one on it is noted anew. */
export function noteUdpOpener(port: number, opener: Opener): void {
  udpOpeners.set(port, opener);
}

/**
 * A way into this computer: the network card of a machine, or YoreNet. Whoever
 * runs it shows every packet to it before the stack gets the packet, and closes
 * it when nothing more comes in there.
 */
export function openWayIn(opener: "guest" | "neighbor"): Arrivals & { close(): void } {
  const arrivals = new Arrivals((protocol, port, from) => {
    if (!(protocol === "tcp" ? services : udpServices).has(port)) return false;
    // Nobody else has an address of this computer's.
    return !isHeld?.(formatIp(from));
  });
  waysIn.set(arrivals, opener);
  return Object.assign(arrivals, {
    close() {
      waysIn.delete(arrivals);
      arrivals.forget();
    },
  });
}

/** Who came in with this flow, by the way it came in last; null: nobody. */
function broughtBy(key: string): Opener | null {
  let last = 0;
  let who: Opener | null = null;
  for (const [arrivals, opener] of waysIn) {
    const at = arrivals.brought(key);
    if (at > last) [last, who] = [at, opener];
  }
  return who;
}

/**
 * Who is at the other end; null: cannot be told. This computer's own
 * connections are known by the note taken as they were opened, everybody else's
 * by the way they came in. An address says nothing: its sender writes it.
 */
function openerOf(conn: TcpConn): Opener | null | Promise<Opener | null> {
  const { local, remote } = conn;
  const key = local && remote ? connectionKey(remote, local) : null;
  if (key === null) return null;
  const noted = (): Opener | null => {
    const opener = openers.get(key) ?? null;
    openers.delete(key);
    return opener;
  };
  const opener = noted() ?? broughtBy(key);
  if (opener !== null || opening.size === 0) return opener;
  return untilNoted(key).then(noted);
}

/** Settles once `key` is noted or no connection is left that could be it. */
async function untilNoted(key: string): Promise<void> {
  const waiting = new Set(opening);
  for (const made of waiting) void made.then(() => waiting.delete(made));
  while (waiting.size > 0 && openers.get(key) === undefined) await Promise.race(waiting);
}

/** Whether `service` answers whoever sent this datagram. */
function answersDatagram(service: string | undefined, datagram: UdpDatagram, port: number) {
  const key = datagramKey({ address: datagram.host, port: datagram.port }, port);
  // First by the way it came in: a machine may well send from a port this
  // computer has a socket on, but never from an address of this computer's.
  const came = key === null ? null : broughtBy(key);
  if (came !== null) return answers(service, came);
  // A listener answers and asks from its own port.
  const listener = udpServices.get(datagram.port);
  if (listener) return answers(service, listener.service === "program" ? "program" : "desktop");
  return answers(service, udpOpeners.get(datagram.port) ?? null);
}

/** Whether a connection by `opener` to this TCP port would be answered. */
export function answersOnTcp(port: number, opener: Opener): boolean {
  return answers(services.get(port)?.service, opener);
}

/** Whether other computers on YoreNet may reach this port. */
export function neighborsMayReach(protocol: "tcp" | "udp", port: number): boolean {
  return answers((protocol === "tcp" ? services : udpServices).get(port)?.service, "neighbor");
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
  onConnection: (conn: TcpConn, opener: Opener) => void,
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
 * @param held tells the stack's own addresses from any other
 */
export async function attachAll(stack: ServiceStack, held: (address: string) => boolean) {
  liveStack = stack;
  isHeld = held;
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

function forgetOpeners(): void {
  isHeld = null;
  for (const arrivals of waysIn.keys()) arrivals.forget();
  openers.clear();
  opening.clear();
  udpOpeners.clear();
}

/** Drop the stack reference; listeners die with the stack. Called by disable(). */
export function detachAll() {
  liveStack = null;
  forgetOpeners();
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
      neighbors: answers(s.service, "neighbor"),
      listening: s.listening,
    })),
    ...[...udpServices.values()].map((s) => ({
      protocol: "udp" as const,
      port: s.port,
      label: s.label,
      neighbors: answers(s.service, "neighbor"),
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
  forgetOpeners();
  generation++;
}
