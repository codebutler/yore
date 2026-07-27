// services.js — host services on the virtual LAN (js/vnet).
//
// A service is a TCP listener on the vnet stack that guests reach at the
// gateway IP (the 9P VFS export on 564, the /Ctl desktop-control bridge on
// 1024, …). This is the seam that turns "guests have IP addresses" into
// "guests have things to connect to" — any guest OS with a TCP stack gets the
// integration without a paravirtual device model.
//
// Registration is independent of stack lifetime, mirroring how tap ports work
// in index.js: register any time; index.js calls attachAll(stack) on enable
// and detachAll() on disable, and a registration made while the stack is up
// attaches immediately. Leaf module — no bus/storage/DOM imports — so it and
// its consumers load headless under `bun test`.

/** A guest-facing TCP connection as tcpip.js yields it from a listener. */
export interface TcpConn {
  readable: ReadableStream;
  writable: WritableStream;
}

interface ServiceEntry {
  port: number;
  label: string;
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

/**
 * The subset of tcpip.js's NetworkStack this module drives — just enough to
 * open a listener. tcpip.js is vendored/minified with no shipped .d.ts and
 * `vendor/` is excluded from the project tsconfig, so this is hand-declared
 * from actual usage (mirrors the equivalent slice of index.ts's own
 * NetworkStack interface, kept separate here to avoid a cross-module type
 * dependency between the two leaf modules).
 */
interface TcpStack {
  tcp: {
    listen(opts: { port: number }): Promise<AsyncIterable<TcpConn>>;
  };
}

/** Map<port, ServiceEntry> — one service per port. */
const services: Map<number, ServiceEntry> = new Map();

/** The live tcpip.js stack while attached, else null. */
let liveStack: TcpStack | null = null;
// Bumped on every attach/detach so a stale accept loop from a torn-down stack
// can notice and stop dispatching (the old stack object is discarded wholesale
// on disable; its listeners die with it, but the for-await may still be
// parked — the generation check keeps a late wakeup from reaching handlers).
let generation = 0;

/**
 * Register a host service on the virtual LAN. If the stack is currently up,
 * the listener starts immediately; otherwise it starts on the next attachAll.
 * @param {{ port: number, label: string, onConnection: (conn: TcpConn) => void }} opts
 * @returns {{ port: number, unregister: () => void }}
 */
export function registerService({
  port,
  label,
  onConnection,
}: {
  port: number;
  label: string;
  onConnection: (conn: TcpConn) => void;
}): { port: number; unregister: () => void } {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`vnet service: invalid port ${port}`);
  }
  if (services.has(port)) {
    throw new Error(`vnet service: port ${port} already registered (${services.get(port)!.label})`);
  }
  /** @type {ServiceEntry} */
  const entry: ServiceEntry = {
    port,
    label: label || `port ${port}`,
    onConnection,
    listening: false,
    listenStarting: false,
    listenEpoch: 0,
  };
  services.set(port, entry);
  if (liveStack) {
    // Skip if a listen is already running / in flight for this entry.
    if (!entry.listening && !entry.listenStarting) {
      startListener(liveStack, entry, generation).catch((err) => {
        console.warn(`vnet: service ${entry.label} failed to listen on :${port}:`, err);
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

/** @param {TcpStack} stack @param {ServiceEntry} entry @param {number} gen */
async function startListener(stack: TcpStack, entry: ServiceEntry, gen: number) {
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
  (async () => {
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
    throw new Error(`vnet service: no service registered on :${port}`);
  }
  existing.onConnection = onConnection;
  if (label) existing.label = label;
}

/**
 * Start listeners for every registered service on a freshly-enabled stack.
 * Called by index.js enable(); failures are per-service (a bad service must
 * not take the LAN down).
 * @param {TcpStack} stack the live tcpip.js stack
 */
export async function attachAll(stack: TcpStack) {
  liveStack = stack;
  const gen = ++generation;
  for (const entry of services.values()) {
    // registerService-while-up may already have an accept loop; starting
    // another listen() on the same port stacks handlers (two IAC greetings
    // into one Flynn TCPRcv). Only (re)listen when idle.
    if (entry.listening || entry.listenStarting) continue;
    try {
      await startListener(stack, entry, gen);
    } catch (err) {
      console.warn(`vnet: service ${entry.label} failed to listen on :${entry.port}:`, err);
    }
  }
}

/** Drop the stack reference; listeners die with the stack. Called by disable(). */
export function detachAll() {
  liveStack = null;
  generation++;
  for (const entry of services.values()) entry.listening = false;
}

/**
 * Adapt a tcpip.js connection's web streams onto the callback conn surface
 * (`onData`/`write`/`onClose`/`close`) that the stream-protocol consumers use —
 * the same shape the vsock device yields per connection, so a protocol handler
 * written for one transport (js/guest-ctl/protocol.js `handleCtlConnection`,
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
  (async () => {
    const reader = conn.readable.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.length)
          (onData as ((b: Uint8Array) => void) | null)?.(
            value instanceof Uint8Array ? value : new Uint8Array(value),
          );
      }
    } catch {
      // peer reset — treated as close
    } finally {
      fireClose();
    }
  })();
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
      writer.write(bytes).catch(fireClose);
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
  return [...services.values()].map((s) => ({
    port: s.port,
    label: s.label,
    listening: s.listening,
  }));
}

/**
 * Open a connection to a registered host service without going through lwIP.
 * Used by hostConnect when the destination is the gateway's own address —
 * stack.tcp.connect to self never completes in Chromium (bun's browser-mode
 * path happens to allow 127.0.0.1 loopback; real Chrome does not).
 *
 * Returns a TcpConn for the *client* side; the service's onConnection receives
 * the peer. Throws if nothing is registered on `port`.
 */
export function connectLocalService(port: number): TcpConn {
  const entry = services.get(port);
  if (!entry) throw new Error(`vnet: connection refused (no service on :${port})`);
  // Crossed streams: client writable → server readable, and vice versa.
  const toServer = new TransformStream<Uint8Array, Uint8Array>();
  const toClient = new TransformStream<Uint8Array, Uint8Array>();
  try {
    entry.onConnection({
      readable: toServer.readable,
      writable: toClient.writable,
    });
  } catch (err) {
    console.warn(`vnet: service ${entry.label} connection handler threw:`, err);
    throw err;
  }
  return {
    readable: toClient.readable,
    writable: toServer.writable,
  };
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
  liveStack = null;
  generation++;
}
