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
