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
  | { ack: true }
);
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
    { close(): void; ack(): void; write(bytes: Uint8Array): Promise<void> }
  >();
  channel.onmessage = ({ data: m }: MessageEvent<Frame>) => {
    const conn = active.get(m.c);
    if (!conn) return;
    if ("data" in m)
      void conn.write(m.data).then(
        () => {
          channel.postMessage({ c: m.c, ack: true });
        },
        () => {
          conn.close();
        },
      );
    if ("ack" in m) conn.ack();
    if ("close" in m) conn.close();
  };
  const listeners = ports.map((port) =>
    socket.listen(port, (conn) => {
      const c = ++next;
      const reader = conn.readable.getReader();
      const writer = conn.writable.getWriter();
      let resume: (() => void) | undefined;
      function close() {
        if (!active.delete(c)) return;
        resume?.();
        conn.close();
        void reader.cancel().catch(() => {});
        writer.releaseLock();
        channel.postMessage({ c, close: true });
      }
      active.set(c, {
        close,
        ack() {
          resume?.();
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
            const { done, value } = await reader.read();
            if (done || !active.has(c)) break;
            await new Promise<void>((resolve) => {
              resume = resolve;
              channel.postMessage({ c, data: value });
            });
          }
        } finally {
          reader.releaseLock();
          close();
        }
      })().catch(close);
    }),
  );
  return () => {
    for (const l of listeners) l.close();
    for (const conn of active.values()) conn.close();
    channel.close();
  };
}

export function pageVsockDevice(
  channel: MessagePort,
  // `[linux-unkernel-vsock]`: each guest connection's port, accept and close.
  log = unkernelLog("vsock"),
) {
  const listeners = new Map<number, (conn: PageConnection) => void>();
  const active = new Map<
    number,
    { port: number; receive(bytes: Uint8Array): void; end(): void; ack(): void }
  >();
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
      // Callback writers cannot await credit. Keep queued writes on the page
      // and allow only one outstanding MessagePort write per connection.
      const pending: Uint8Array[] = [];
      let busy = false,
        closing = false;
      function flush() {
        if (busy) return;
        const data = pending.shift();
        if (data) {
          busy = true;
          channel.postMessage({ c, data });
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
          if (!closing) {
            pending.push(b.slice());
            flush();
          }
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
        channel.postMessage({ c, ack: true });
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
    dispose() {
      listeners.clear();
      for (const [c, conn] of active) {
        channel.postMessage({ c, close: true });
        conn.end();
      }
      channel.close();
      active.clear();
    },
  };
}
