import { describe, expect, test } from "bun:test";
import { adaptByteStream } from "./host-socket.ts";

describe("adaptByteStream", () => {
  function makeDuplex() {
    let ctrl: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        ctrl = controller;
      },
    });
    const written: Uint8Array[] = [];
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        written.push(chunk);
      },
    });
    return {
      readable,
      writable,
      written,
      push: (bytes: Uint8Array) => {
        ctrl.enqueue(bytes);
      },
      end: () => {
        ctrl.close();
      },
      error: () => {
        ctrl.error(new Error("reset"));
      },
    };
  }

  test("delivers inbound chunks in order, then graceful close", async () => {
    const duplex = makeDuplex();
    const socket = adaptByteStream(duplex);
    const got: number[] = [];
    let closeError: boolean | null = null;
    socket.onData = (bytes) => got.push(...bytes);
    socket.onClose = (error) => {
      closeError = error;
    };
    duplex.push(new Uint8Array([1, 2, 3]));
    duplex.push(new Uint8Array([4, 5]));
    duplex.end();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(got).toEqual([1, 2, 3, 4, 5]);
    expect(closeError).toBe(false);
  });

  test("reports a readable error as a reset", async () => {
    const duplex = makeDuplex();
    const socket = adaptByteStream(duplex);
    let closeError: boolean | null = null;
    socket.onClose = (error) => {
      closeError = error;
    };
    duplex.error();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closeError).toBe(true);
  });

  test("forwards writes", async () => {
    const duplex = makeDuplex();
    const socket = adaptByteStream(duplex);
    socket.send(new Uint8Array([9, 8, 7]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(duplex.written.map((bytes) => [...bytes])).toEqual([[9, 8, 7]]);
  });

  test("after end() nothing more is sent, and what the other side says still comes", async () => {
    const duplex = makeDuplex();
    const events: string[] = [];
    const writable = new WritableStream<Uint8Array>({
      write: (chunk) => void events.push(`sent ${String(chunk)}`),
      close: () => void events.push("ended"),
    });
    const socket = adaptByteStream({
      readable: duplex.readable,
      writable,
      close: () => void events.push("released"),
    });
    socket.onData = (bytes) => events.push(`heard ${String(bytes)}`);
    socket.onClose = () => events.push("closed");
    socket.send(new Uint8Array([1]));
    socket.end?.();
    socket.end?.();
    socket.send(new Uint8Array([2]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["sent 1", "ended"]);

    duplex.push(new Uint8Array([3]));
    duplex.end();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["sent 1", "ended", "heard 3", "closed", "released"]);
  });

  test("a connection the other end is done with is released, once what was sent has gone", async () => {
    for (const how of ["end", "error"] as const) {
      const duplex = makeDuplex();
      const events: string[] = [];
      let written!: () => void;
      const writable = new WritableStream<Uint8Array>({
        write: () =>
          new Promise<void>((resolve) => {
            written = resolve;
          }),
      });
      const socket = adaptByteStream({
        readable: duplex.readable,
        writable,
        close: () => void events.push("released"),
      });
      socket.onClose = (error) => events.push(`closed ${String(error)}`);
      socket.send(new Uint8Array([1]));
      duplex[how]();
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (how === "end") {
        expect(events).toEqual(["closed false"]);
        written();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(events).toEqual(["closed false", "released"]);
      } else expect(events).toEqual(["closed true", "released"]);
      socket.close();
      expect(events).toHaveLength(2);
    }
  });

  test("an end that closes and does not read what is sent is not waited for forever", async () => {
    const duplex = makeDuplex();
    let released = 0;
    const socket = adaptByteStream(
      {
        readable: duplex.readable,
        writable: new WritableStream<Uint8Array>({ write: () => new Promise<void>(() => {}) }),
        close: () => void released++,
      },
      20,
    );
    socket.send(new Uint8Array([1]));
    duplex.end();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(released).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(released).toBe(1);
  });

  test("what was sent before a close goes out first, and nothing after it", async () => {
    const duplex = makeDuplex();
    const events: string[] = [];
    let written!: () => void;
    const socket = adaptByteStream({
      readable: duplex.readable,
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          events.push(`sent ${String(chunk[0])}`);
          return new Promise<void>((resolve) => {
            written = resolve;
          });
        },
      }),
      close: () => void events.push("closed"),
    });
    socket.send(new Uint8Array([1]));
    socket.close();
    socket.send(new Uint8Array([2]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["sent 1"]);
    written();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["sent 1", "closed"]);
  });

  test("a closed connection is broken off when the other end takes nothing", async () => {
    const duplex = makeDuplex();
    let aborted = 0;
    const socket = adaptByteStream(
      {
        readable: duplex.readable,
        writable: new WritableStream<Uint8Array>({ write: () => new Promise<void>(() => {}) }),
        close() {},
        abort: () => void aborted++,
      },
      20,
    );
    socket.send(new Uint8Array([1]));
    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(aborted).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(aborted).toBe(1);
  });

  test("closing a TCP duplex uses its full close operation once", async () => {
    const duplex = makeDuplex();
    let closes = 0;
    const socket = adaptByteStream({
      ...duplex,
      close() {
        closes++;
        duplex.error();
      },
    });
    socket.close();
    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closes).toBe(1);
  });
});
