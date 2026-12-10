import { unkernelLog } from "./debug.ts";

interface GuestConnection {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): void;
}
interface Socket {
  listen(port: number, accept: (conn: GuestConnection) => void): { close(): void };
}
type Frame = { c: number } & (
  | { port: number }
  | { data: Uint8Array }
  | { close: true }
  | { ack: true; bytes?: number }
);
const TX_BATCH_BYTES = 64 * 1024;
const RX_WINDOW_BYTES = 256 * 1024;
const DEFAULT_MAX_PENDING_BYTES = 4 * 1024 * 1024;

function transferable(bytes: Uint8Array): { data: Uint8Array; transfer: ArrayBuffer[] } {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  )
    return { data: bytes, transfer: [bytes.buffer] };
  const copy = bytes.slice();
  return { data: copy, transfer: [copy.buffer] };
}

interface PageConnection {
  onData(cb: (bytes: Uint8Array) => void): void;
  onClose(cb: () => void): void;
  write(bytes: Uint8Array): void;
  close(): void;
}

export function bridgeVsock(socket: Socket, channel: MessagePort, ports: number[]) {
  let next = 0;
  const active = new Map<
    number,
    { close(): void; ack(bytes?: number): void; write(bytes: Uint8Array): Promise<void> }
  >();
  channel.onmessage = ({ data: m }: MessageEvent<Frame>) => {
    const conn = active.get(m.c);
    if (!conn) return;
    if ("data" in m)
      void conn.write(m.data).then(
        () => {
          channel.postMessage({ c: m.c, ack: true, bytes: m.data.byteLength });
        },
        () => {
          conn.close();
        },
      );
    if ("ack" in m) conn.ack(m.bytes);
    if ("close" in m) conn.close();
  };
  const listeners = ports.map((port) =>
    socket.listen(port, (conn) => {
      const c = ++next;
      const reader = conn.readable.getReader();
      const writer = conn.writable.getWriter();
      let inFlight = 0;
      let resume: (() => void) | undefined;
      function close() {
        if (!active.delete(c)) return;
        resume?.();
        resume = undefined;
        conn.close();
        void reader.cancel().catch(() => {});
        writer.releaseLock();
        channel.postMessage({ c, close: true });
      }
      active.set(c, {
        close,
        ack(bytes) {
          inFlight = Math.max(0, inFlight - (bytes ?? RX_WINDOW_BYTES));
          if (inFlight < RX_WINDOW_BYTES) {
            const wake = resume;
            resume = undefined;
            wake?.();
          }
        },
        async write(bytes) {
          await writer.ready;
          await writer.write(bytes);
        },
      });
      channel.postMessage({ c, port });
      void (async () => {
        try {
          while (active.has(c)) {
            while (inFlight >= RX_WINDOW_BYTES && active.has(c)) {
              await new Promise<void>((resolve) => {
                resume = resolve;
              });
            }
            if (!active.has(c)) break;
            const { done, value } = await reader.read();
            if (done || !active.has(c)) break;
            inFlight += value.byteLength;
            const { data, transfer } = transferable(value);
            channel.postMessage({ c, data }, transfer);
          }
        } finally {
          reader.releaseLock();
          close();
        }
      })().catch(close);
    }),
  );
  function stop() {
    for (const l of listeners) l.close();
    for (const conn of Array.from(active.values())) conn.close();
    channel.close();
  }
  channel.onmessageerror = () => {
    console.warn("[linux] vsock worker port messageerror; closing bridge");
    stop();
  };
  return stop;
}

export function pageVsockDevice(
  channel: MessagePort,
  // `[linux-unkernel-vsock]`: each guest connection's port, accept and close.
  log = unkernelLog("vsock"),
  opts: { maxPendingBytes?: number } = {},
) {
  const maxPendingBytes = opts.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES;
  const listeners = new Map<number, (conn: PageConnection) => void>();
  const active = new Map<
    number,
    { port: number; receive(bytes: Uint8Array): void; end(): void; ack(): void }
  >();
  function dispose() {
    listeners.clear();
    for (const [c, conn] of active) {
      channel.postMessage({ c, close: true });
      conn.end();
    }
    channel.close();
    active.clear();
  }
  channel.onmessageerror = () => {
    console.warn("[linux] vsock page port messageerror; closing device");
    dispose();
  };
  channel.onmessage = ({ data: m }: MessageEvent<Frame>) => {
    const { c } = m;
    if ("port" in m) {
      const accept = listeners.get(m.port);
      if (!accept) {
        log("refused", "port", m.port, "conn", c, "(no listener)");
        channel.postMessage({ c, close: true });
        return;
      }
      log("connect", "port", m.port, "conn", c);
      let receive: (b: Uint8Array) => void = () => {};
      let ended: () => void = () => {};
      // Callback writers cannot await credit. Keep queued writes bounded on
      // the page, coalesce queued chunks per send, and allow one outstanding
      // MessagePort write per connection.
      const pending: Uint8Array[] = [];
      let pendingBytes = 0;
      let busy = false,
        closing = false;
      function dequeueBatch(): Uint8Array | undefined {
        const first = pending.shift();
        if (!first) return undefined;
        if (first.byteLength >= TX_BATCH_BYTES || pending.length === 0) {
          pendingBytes -= first.byteLength;
          return first;
        }
        const batch: Uint8Array[] = [first];
        let total = first.byteLength;
        while (pending.length > 0) {
          const head = pending[0];
          if (!head || total + head.byteLength > TX_BATCH_BYTES) break;
          pending.shift();
          batch.push(head);
          total += head.byteLength;
        }
        pendingBytes -= total;
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const part of batch) {
          merged.set(part, offset);
          offset += part.byteLength;
        }
        return merged;
      }
      function flush() {
        if (busy) return;
        const nextChunk = dequeueBatch();
        if (nextChunk) {
          busy = true;
          const { data, transfer } = transferable(nextChunk);
          channel.postMessage({ c, data }, transfer);
        } else if (closing) channel.postMessage({ c, close: true });
      }
      active.set(c, {
        port: m.port,
        receive(b) {
          receive(b);
        },
        end() {
          closing = true;
          pending.length = 0;
          pendingBytes = 0;
          ended();
        },
        ack() {
          busy = false;
          flush();
        },
      });
      accept({
        onData(cb) {
          receive = cb;
        },
        onClose(cb) {
          ended = cb;
        },
        write(b) {
          if (closing) return;
          if (pendingBytes + b.byteLength > maxPendingBytes) {
            log("overflow", "port", m.port, "conn", c, "closing");
            closing = true;
            pending.length = 0;
            pendingBytes = 0;
            active.delete(c);
            channel.postMessage({ c, close: true });
            ended();
            return;
          }
          const copy = b.slice();
          pending.push(copy);
          pendingBytes += copy.byteLength;
          flush();
        },
        close() {
          if (!closing) log("close", "port", m.port, "conn", c, "by host");
          closing = true;
          flush();
        },
      });
    } else {
      const conn = active.get(c);
      if ("data" in m) {
        conn?.receive(m.data);
        channel.postMessage({ c, ack: true, bytes: m.data.byteLength });
      } else if ("ack" in m) conn?.ack();
      else {
        active.delete(c);
        if (conn) log("close", "port", conn.port, "conn", c, "by guest");
        conn?.end();
      }
    }
  };
  return {
    listen(port: number, cb: (conn: PageConnection) => void) {
      listeners.set(port, cb);
    },
    unlisten(port: number) {
      listeners.delete(port);
    },
    dispose,
  };
}
