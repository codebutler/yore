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
}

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
