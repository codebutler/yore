// Callback-shaped adapter for host applications using the shared lwIP stack.
// Address resolution happens in vnet/index.ts and routing stays entirely in
// tcpip.js/lwIP's forwarding table.

export interface HostSocket {
  send(bytes: Uint8Array): void;
  close(): void;
  onData: ((bytes: Uint8Array) => void) | null;
  onClose: ((error: boolean) => void) | null;
}

export interface ByteDuplex {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  /** Close both TCP directions, including unread response data. */
  close?(): void | Promise<void>;
}

/** How long what is on its way may take once the other end has closed. */
const LAST_SEND_MS = 30_000;

export function adaptByteStream(duplex: ByteDuplex, lastSendMs = LAST_SEND_MS): HostSocket {
  const writer = duplex.writable.getWriter();
  const reader = duplex.readable.getReader();
  let closed = false;
  let sent: Promise<void> = Promise.resolve();

  const sock: HostSocket = {
    onData: null,
    onClose: null,
    send(bytes) {
      sent = writer.write(bytes).catch(() => {});
    },
    close() {
      if (closed) return;
      closed = true;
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
    },
  };

  queueMicrotask(() => {
    void (async () => {
      let error = false;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          sock.onData?.(value);
        }
      } catch {
        error = true;
      }
      if (closed) return;
      // To its user the socket is over now. The stack holds the connection until
      // this end is closed too, and has room for 128. The send on its way goes
      // first, unless the other end does not read it.
      try {
        sock.onClose?.(error);
      } finally {
        if (!error) {
          const limit = setTimeout(() => {
            sock.close();
          }, lastSendMs);
          await sent;
          clearTimeout(limit);
        }
        sock.close();
      }
    })();
  });

  return sock;
}
