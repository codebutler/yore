// Callback-shaped adapter for host applications using the shared lwIP stack.
// Address resolution happens in vnet/index.ts and routing stays entirely in
// tcpip.js/lwIP's forwarding table.

import type { HostSocket } from "../../../platform/sockets.ts";
import { LastWrites, LAST_WRITES_MS } from "./last-writes.ts";
export type { HostSocket };

export interface ByteDuplex {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  /** Close both TCP directions, including unread response data. */
  close?(): void | Promise<void>;
  /** Break the connection off, also one that is closed and has bytes left. */
  abort?(): void;
}

/** `duplex` as a socket. What came before `onData` was set is handed over then,
 *  and `onClose` is heard at once when the other side already closed. What was
 *  sent before `close()` goes out first. */
export function adaptByteStream(duplex: ByteDuplex, lastWritesMs = LAST_WRITES_MS): HostSocket {
  const writer = duplex.writable.getWriter();
  const reader = duplex.readable.getReader();
  let closed = false;
  /** Nothing more is sent, and the other end may still have something to say. */
  let done = false;
  /** The last bytes that are not with the stack yet, if any. */
  let sending: Promise<void> | null = null;
  let onData: HostSocket["onData"] = null;
  let onClose: HostSocket["onClose"] = null;
  const early: Uint8Array[] = [];
  let ended: { error: boolean } | null = null;
  const end = (error: boolean): void => {
    ended = { error };
    onClose?.(error);
  };

  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    if (duplex.close) {
      // A canceled request must release the connection, not leave its peer
      // sending into a readable stream that no longer advances the TCP window.
      // tcpip.js exposes full close separately from writable's half-close.
      try {
        void Promise.resolve(duplex.close()).catch(() => {});
      } catch {
        /* best-effort teardown */
      }
      return;
    }
    writer.close().catch(() => {});
    reader.cancel().catch(() => {});
  };
  const last = new LastWrites(
    writer,
    () => {
      if (duplex.abort) duplex.abort();
      else release();
    },
    lastWritesMs,
  );

  const sock: HostSocket = {
    get onData() {
      return onData;
    },
    set onData(handler) {
      onData = handler;
      if (handler) for (const bytes of early.splice(0)) handler(bytes);
    },
    get onClose() {
      return onClose;
    },
    set onClose(handler) {
      onClose = handler;
      if (ended) handler?.(ended.error);
    },
    send(bytes) {
      if (closed || done) return;
      const sent = last
        .write(bytes)
        .catch(() => {})
        .then(() => {
          if (sending === sent) sending = null;
        });
      sending = sent;
    },
    end(moved) {
      if (closed || done) return;
      done = true;
      last.moved = moved ?? null;
      // After all that was sent
      writer.close().catch(() => {});
    },
    close() {
      if (closed) return;
      closed = true;
      const leave = () => {
        release();
        // The stack may still hold the last of it: it has a while for that.
        last.wait();
      };
      if (sending) {
        last.wait();
        void sending.then(leave);
      } else leave();
    },
  };

  queueMicrotask(() => {
    void (async () => {
      let error = false;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          // Read all the same, or the other end may never get to its own end
          if (closed) continue;
          if (onData) onData(value);
          else early.push(value);
        }
      } catch {
        error = true;
      }
      if (closed) return;
      // To its user the socket is over now. The stack holds the connection until
      // this end is closed too, and has room for a limited number.
      try {
        end(error);
      } finally {
        sock.close();
        // Nothing goes out any more on one that failed
        if (error) release();
      }
    })();
  });

  return sock;
}
