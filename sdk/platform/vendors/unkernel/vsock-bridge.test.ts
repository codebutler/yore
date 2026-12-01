import { expect, test } from "bun:test";
import { bridgeVsock, pageVsockDevice } from "./vsock-bridge.ts";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

test("guest connections exchange ordered bytes and propagate EOF in either direction", async () => {
  const { port1, port2 } = new MessageChannel();
  const guest = new TransformStream<Uint8Array>();
  const output: number[] = [];
  const ended = signal();
  const conn = {
    readable: guest.readable,
    writable: new WritableStream<Uint8Array>({
      write(b) {
        output.push(...b);
      },
    }),
    close() {
      ended.resolve();
    },
  };
  let dial!: () => void;
  const stop = bridgeVsock(
    {
      listen(port, cb) {
        expect(port).toBe(1025);
        dial = () => {
          cb(conn);
        };
        return { close() {} };
      },
    },
    port1,
    [1025],
  );
  const page = pageVsockDevice(port2);
  const received: number[] = [];
  const closed = signal();
  page.listen(1025, (c) => {
    c.onData((b) => {
      received.push(...b);
      c.write(b);
      if (received.length === 2) c.close();
    });
    c.onClose(closed.resolve);
  });
  try {
    dial();
    const writer = guest.writable.getWriter();
    await writer.write(Uint8Array.of(1));
    await writer.write(Uint8Array.of(2));
    await ended.promise;
    expect(received).toEqual([1, 2]);
    expect(output).toEqual([1, 2]);
    await closed.promise;
  } finally {
    stop();
    page.dispose();
  }
});

test("guest EOF fires onClose and an unlistened port rejects the next guest", async () => {
  const { port1, port2 } = new MessageChannel();
  const closed = signal();
  let dial!: (end: () => void, guestEof: boolean) => void;
  const stop = bridgeVsock(
    {
      listen(_port, cb) {
        dial = (end, guestEof) => {
          cb({
            readable: new ReadableStream({
              start(c) {
                if (guestEof) c.close();
              },
            }),
            writable: new WritableStream(),
            close: end,
          });
        };
        return { close() {} };
      },
    },
    port1,
    [1025],
  );
  const page = pageVsockDevice(port2);
  let count = 0;
  page.listen(1025, (c) => {
    count++;
    c.onClose(closed.resolve);
  });
  try {
    dial(() => {}, true);
    await closed.promise;
    page.unlisten(1025);
    const rejected = signal();
    dial(rejected.resolve, false);
    await rejected.promise;
    expect(count).toBe(1);
  } finally {
    stop();
    page.dispose();
  }
});
