// net-bridge.ts — the servicer-side socket table for the WASI net bridge
// (#91 network utils: curl / wget / nslookup). A wasm32-wasi net program calls
// BSD sockets through its cb_net.c shim; those marshal into the futex SOCK_* /
// RESOLVE ops (js/kernel/wasi/futex.ts), and THIS module turns each op into an
// action on the ONE virtual network — the vnet lwIP stack (js/vnet/), which
// routes a LAN destination across the bridge to a Machines guest and an off-LAN
// one out the wan0 TUN to the Wisp uplink. Same stack, same uplink, same
// consent the rest of the desktop uses.
//
// Shape mirrors the Wine winsock servicer (js/apps/wine/worker/winsock.ts): a
// per-process fd → stream map, optimistic connect (the stack has no connect-ack
// once it's out on Wisp), nonblocking recv + a blocking-with-timeout poll for
// curl's event loop. It is DOM-free and headless-testable: the live network is
// an injected async NetBackend, so net-bridge.test.ts drives it with a fake. The
// real backend (net-backend.ts) delegates to vnet.hostConnect/hostResolve — no
// socket of its own.
//
// Socket fds are chosen C-side in cb_net.c (SOCK_FD_BASE = 500, < FD_SETSIZE, so
// they never collide with the WASI file-fd table); this map just keys by
// whatever fd the guest passes. The whole table is per-worker (one net program
// per spawn), torn down with the worker.

import { NET_ERR, POLL_READABLE, POLL_CLOSED, type NetHandlers } from "./futex.ts";

/** One live upstream connection, as the bridge drives it. `onData`/`onClose`
 *  are assigned by the bridge; the backend calls them. Structurally identical
 *  to the Wine SockStream so a single WISP adapter satisfies both. */
export interface SockStream {
  send(bytes: Uint8Array): void;
  close(): void;
  onData: ((bytes: Uint8Array) => void) | null;
  onClose: ((error: boolean) => void) | null;
}

/** The async network the bridge drives (a vnet-stack adapter on the main
 *  thread). `connect` may reject (network down / consent declined / no uplink).
 *  `resolve` turns a hostname into a dotted IPv4 via the gateway resolver. */
export interface NetBackend {
  connect(host: string, port: number): Promise<SockStream>;
  resolve(host: string): Promise<string | null>;
  /** pc's own dotted IPv4 (the gateway identity), or null when the network is
   * down. Optional: a backend without it makes localAddr report ENOTCONN. */
  localAddr?(): Promise<string | null>;
}

interface FdState {
  stream: SockStream | null;
  rx: Uint8Array[];
  rxHead: number; // read offset into rx[0]
  rxLen: number; // total buffered bytes
  closed: boolean;
  error: boolean;
  waiter: (() => void) | null; // resolves a blocked recv/poll when data/close arrives
}

export interface NetBridge extends NetHandlers {
  /** Close every live stream (worker teardown). */
  closeAll(): void;
}

/**
 * Build the per-worker net bridge over an async NetBackend. Returns the
 * NetHandlers the futex servicer calls (createServicer's `net` opt) plus a
 * `closeAll` for teardown.
 */
export function createNetBridge(backend: NetBackend): NetBridge {
  const fds = new Map<number, FdState>();

  function ensure(fd: number): FdState {
    let s = fds.get(fd);
    if (!s) {
      s = { stream: null, rx: [], rxHead: 0, rxLen: 0, closed: false, error: false, waiter: null };
      fds.set(fd, s);
    }
    return s;
  }

  function wake(s: FdState): void {
    const w = s.waiter;
    if (w) {
      s.waiter = null;
      w();
    }
  }

  /** Drain up to `max` buffered bytes into a fresh array. */
  function drain(s: FdState, max: number): Uint8Array {
    const out = new Uint8Array(Math.min(max, s.rxLen));
    let filled = 0;
    while (filled < out.length && s.rx.length) {
      const head = s.rx[0];
      const avail = head.length - s.rxHead;
      const take = Math.min(avail, out.length - filled);
      out.set(head.subarray(s.rxHead, s.rxHead + take), filled);
      filled += take;
      s.rxHead += take;
      if (s.rxHead >= head.length) {
        s.rx.shift();
        s.rxHead = 0;
      }
    }
    s.rxLen -= filled;
    return out;
  }

  return {
    async connect(fd, host, port) {
      const s = ensure(fd);
      try {
        const stream = await backend.connect(host, port);
        s.stream = stream;
        stream.onData = (b) => {
          s.rx.push(b.slice());
          s.rxLen += b.length;
          wake(s);
        };
        stream.onClose = (error) => {
          s.closed = true;
          s.error = error;
          s.stream = null;
          wake(s);
        };
        return 0;
      } catch {
        s.closed = true;
        s.error = true;
        return -NET_ERR.ECONNREFUSED;
      }
    },

    async send(fd, bytes) {
      const s = fds.get(fd);
      if (!s || !s.stream || s.closed) return -NET_ERR.ENOTCONN;
      s.stream.send(bytes.slice());
      return bytes.length;
    },

    async recv(fd, maxlen, nonblock) {
      const s = fds.get(fd);
      if (!s) return { bytes: new Uint8Array(0), status: -NET_ERR.EINVAL };
      while (s.rxLen === 0 && !s.closed) {
        if (nonblock) return { bytes: new Uint8Array(0), status: -NET_ERR.EAGAIN };
        await new Promise<void>((res) => {
          s.waiter = res;
        });
      }
      if (s.rxLen === 0) {
        // Closed with nothing buffered: graceful EOF (0) or a reset error.
        return { bytes: new Uint8Array(0), status: s.error ? -NET_ERR.ECONNRESET : 0 };
      }
      const bytes = drain(s, maxlen);
      return { bytes, status: bytes.length };
    },

    close(fd) {
      const s = fds.get(fd);
      if (s) {
        s.stream?.close();
        s.closed = true;
        wake(s);
        fds.delete(fd);
      }
    },

    async poll(fd, timeoutMs) {
      const s = fds.get(fd);
      if (!s) return POLL_CLOSED;
      if (s.rxLen > 0) return POLL_READABLE;
      if (s.closed) return POLL_CLOSED;
      if (timeoutMs <= 0) return 0;
      // Block until data/close arrives or the timeout elapses.
      const woke = await new Promise<boolean>((res) => {
        const t = setTimeout(() => {
          s.waiter = null;
          res(false);
        }, timeoutMs);
        s.waiter = () => {
          clearTimeout(t);
          res(true);
        };
      });
      if (!woke) return 0;
      return s.rxLen > 0 ? POLL_READABLE : POLL_CLOSED;
    },

    async resolve(host) {
      try {
        return await backend.resolve(host);
      } catch {
        return null;
      }
    },

    async localAddr() {
      try {
        return backend.localAddr ? await backend.localAddr() : null;
      } catch {
        return null;
      }
    },

    closeAll() {
      for (const s of fds.values()) {
        s.stream?.close();
        s.closed = true;
        wake(s);
      }
      fds.clear();
    },
  };
}
