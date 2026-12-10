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

type Accept = Parameters<Parameters<typeof bridgeVsock>[0]["listen"]>[1];
function bridge() {
  const { port1, port2 } = new MessageChannel();
  const listeners = new Map<number, Accept>();
  const stop = bridgeVsock(
    {
      listen(port, cb) {
        listeners.set(port, cb);
        return {
          close() {
            listeners.delete(port);
          },
        };
      },
    },
    port1,
    [1025, 1026],
  );
  const page = pageVsockDevice(port2);
  function dial(port: number, writable = new WritableStream<Uint8Array>()) {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({
      start(c) {
        source = c;
      },
    });
    const ended = signal();
    const accept = listeners.get(port);
    if (!accept) throw Error("No guest listener");
    accept({ readable, writable, close: ended.resolve });
    return { source, readable, ended };
  }
  return { stop, page, dial, port1, port2 };
}

test("blocked guest writer withholds credit and close while a second connection drains", async () => {
  const { stop, page, dial, port1, port2 } = bridge();
  const credit = signal();
  const finishWrite = signal();
  const writing = signal();
  const writes: number[] = [];
  const writable = new WritableStream<Uint8Array>({
    async write(bytes) {
      writes.push(...bytes);
      if (bytes[0] === 0) await credit.promise;
      if (bytes[0] === 1) {
        writing.resolve();
        await finishWrite.promise;
      }
    },
  });
  const oldWriter = writable.getWriter();
  const filling = oldWriter.write(Uint8Array.of(0));
  oldWriter.releaseLock();
  const outgoing: number[] = [];
  const replies: string[] = [];
  port1.addEventListener(
    "message",
    ({ data }: MessageEvent<{ c: number; data?: Uint8Array; close?: boolean }>) => {
      if (data.c === 1) {
        if (data.data) outgoing.push(...data.data);
        if (data.close) outgoing.push(-1);
      }
    },
  );
  port2.addEventListener("message", ({ data }: MessageEvent<{ c: number; ack?: boolean }>) => {
    if (data.c === 1 && data.ack) replies.push("ack");
  });
  page.listen(1025, (c) => {
    for (const n of [1, 2, 3]) c.write(Uint8Array.of(n));
    c.close();
  });
  page.listen(1026, (c) => {
    c.write(Uint8Array.of(8));
    c.close();
  });
  const slow = dial(1025, writable);
  const other: number[] = [];
  const fast = dial(
    1026,
    new WritableStream({
      write(b) {
        other.push(...b);
      },
    }),
  );
  try {
    await fast.ended.promise;
    expect(other).toEqual([8]);
    expect(writes).toEqual([0]);
    expect(outgoing).toEqual([1]);
    expect(replies).toEqual([]);
    credit.resolve();
    await filling;
    await writing.promise;
    expect(outgoing).toEqual([1]);
    expect(replies).toEqual([]);
    finishWrite.resolve();
    await slow.ended.promise;
    expect(writes).toEqual([0, 1, 2, 3]);
    expect(outgoing).toEqual([1, 2, 3, -1]);
  } finally {
    credit.resolve();
    finishWrite.resolve();
    stop();
    page.dispose();
  }
});

for (const teardown of ["stop", "dispose"] as const) {
  test(teardown + " closes both peers of an active connection", async () => {
    const { stop, page, dial } = bridge();
    const accepted = signal(),
      closed = signal();
    page.listen(1025, (c) => {
      c.onClose(closed.resolve);
      accepted.resolve();
    });
    const guest = dial(1025);
    try {
      await accepted.promise;
      if (teardown === "stop") stop();
      else page.dispose();
      await Promise.all([closed.promise, guest.ended.promise]);
    } finally {
      stop();
      page.dispose();
    }
  });
}

test("close between read settlement and continuation releases the reader", async () => {
  const { stop, page, dial } = bridge();
  const guest = dial(1025);
  guest.source.enqueue(Uint8Array.of(1));
  stop();
  await Promise.resolve();
  try {
    expect(guest.readable.locked).toBe(false);
  } finally {
    page.dispose();
  }
});

test("removed 1026 listener receives no connection while 1025 stays available", async () => {
  const { stop, page, dial } = bridge();
  const accepted: number[] = [];
  page.listen(1026, () => {
    accepted.push(1026);
  });
  page.listen(1025, (c) => {
    accepted.push(1025);
    c.close();
  });
  page.unlisten(1026);
  try {
    await dial(1026).ended.promise;
    expect(accepted).toEqual([]);
    await dial(1025).ended.promise;
    expect(accepted).toEqual([1025]);
  } finally {
    stop();
    page.dispose();
  }
});

test("page-side queue overflow closes the stalled connection cleanly", async () => {
  const { port1, port2 } = new MessageChannel();
  const listeners = new Map<number, Accept>();
  const stop = bridgeVsock(
    {
      listen(port, cb) {
        listeners.set(port, cb);
        return { close() {} };
      },
    },
    port1,
    [1025],
  );
  const page = pageVsockDevice(port2, undefined, { maxPendingBytes: 16 });
  const gate = signal();
  const guestClosed = signal();
  const pageClosed = signal();
  page.listen(1025, (c) => {
    c.onClose(pageClosed.resolve);
    c.write(new Uint8Array(8)); // sent immediately (in-flight)
    c.write(new Uint8Array(12)); // queued (pendingBytes = 12)
    c.write(new Uint8Array(8)); // exceeds 16 -> closes connection cleanly
  });
  try {
    const accept = listeners.get(1025);
    if (!accept) throw new Error("expected listener");
    accept({
      readable: new ReadableStream(),
      writable: new WritableStream({
        async write() {
          await gate.promise;
        },
      }),
      close: guestClosed.resolve,
    });
    await Promise.all([pageClosed.promise, guestClosed.promise]);
  } finally {
    gate.resolve();
    stop();
    page.dispose();
  }
});

test("queued page writes coalesce into a single MessagePort frame on flush", async () => {
  const { stop, page, dial, port1 } = bridge();
  const release = signal();
  const receivedFrames: Uint8Array[] = [];
  port1.addEventListener("message", ({ data }: MessageEvent<{ c: number; data?: Uint8Array }>) => {
    if (data.c === 1 && data.data) receivedFrames.push(data.data);
  });
  page.listen(1025, (c) => {
    c.write(Uint8Array.of(1));
    c.write(Uint8Array.of(2));
    c.write(Uint8Array.of(3));
    c.write(Uint8Array.of(4));
    c.close();
  });
  const guest = dial(
    1025,
    new WritableStream({
      async write(bytes) {
        if (bytes[0] === 1) await release.promise;
      },
    }),
  );
  try {
    await Bun.sleep(10);
    release.resolve();
    await guest.ended.promise;
    // First write sent immediately, remaining 3 coalesced into one frame
    expect(receivedFrames.map((f) => [...f])).toEqual([[1], [2, 3, 4]]);
  } finally {
    release.resolve();
    stop();
    page.dispose();
  }
});
