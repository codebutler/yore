// Callback-shaped adapter for host applications using the shared lwIP stack.
// Address resolution happens in vnet/index.ts and routing stays entirely in
// tcpip.js/lwIP's forwarding table.

export interface HostSocket {
  send(bytes: Uint8Array): void;
  close(): void;
  /** What came before this was set is handed over then. */
  onData: ((bytes: Uint8Array) => void) | null;
  /** The other side closed; heard at once when it already has. */
  onClose: ((error: boolean) => void) | null;
}

export interface ByteDuplex {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  /** Close both TCP directions, including unread response data. */
  close?(): void | Promise<void>;
}

export function adaptByteStream(duplex: ByteDuplex): HostSocket {
  const writer = duplex.writable.getWriter();
  const reader = duplex.readable.getReader();
  let closed = false;
  let onData: HostSocket["onData"] = null;
  let onClose: HostSocket["onClose"] = null;
  const early: Uint8Array[] = [];
  let ended: { error: boolean } | null = null;
  const end = (error: boolean): void => {
    ended = { error };
    onClose?.(error);
  };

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
      writer.write(bytes).catch(() => {});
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
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (onData) onData(value);
          else early.push(value);
        }
        if (!closed) end(false);
      } catch {
        if (!closed) end(true);
      }
    })();
  });

  return sock;
}
