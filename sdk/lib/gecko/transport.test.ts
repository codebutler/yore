import { fixturePromise } from "../../std/testing/promise.ts";
import { describe, expect, test } from "bun:test";
import { createTcpTransport, type TcpTransportHandlers } from "./transport.ts";
import type { HostSocket } from "../../system/vnet/internal/host-socket.ts";

function mockConnect(sock: HostSocket, delayMs = 0) {
  return (_host: string, _port: number) =>
    new Promise<HostSocket>((resolve) => {
      if (delayMs <= 0) resolve(sock);
      else
        setTimeout(() => {
          resolve(sock);
        }, delayMs);
    });
}

function makeSock(): HostSocket & { sent: Uint8Array[]; closed: boolean } {
  const s: HostSocket & { sent: Uint8Array[]; closed: boolean } = {
    sent: [],
    closed: false,
    send(bytes) {
      this.sent.push(bytes);
    },
    close() {
      this.closed = true;
    },
    onData: null,
    onClose: null,
  };
  return s;
}

function handlers(): TcpTransportHandlers & {
  events: string[];
  data: Uint8Array[];
} {
  const events: string[] = [];
  const data: Uint8Array[] = [];
  return {
    events,
    data,
    onData: (c) => {
      data.push(c);
      events.push("data");
    },
    onConnected: () => events.push("connected"),
    onEof: () => events.push("eof"),
    onError: () => events.push("error"),
  };
}

describe("createTcpTransport", () => {
  test("fires onConnected and forwards send/onData", async () => {
    const sock = makeSock();
    const h = handlers();
    const factory = createTcpTransport(mockConnect(sock));
    const handle = factory("example.com", 80, h);

    // Wait for the async connect to settle.
    await new Promise((r) => setTimeout(r, 0));
    expect(h.events).toEqual(["connected"]);

    handle.send(new Uint8Array([1, 2, 3]));
    expect(sock.sent).toEqual([new Uint8Array([1, 2, 3])]);

    sock.onData?.(new Uint8Array([9]));
    expect(h.data).toEqual([new Uint8Array([9])]);

    sock.onClose?.(false);
    expect(h.events).toContain("eof");
  });

  test("buffers sends until connected", async () => {
    const sock = makeSock();
    const h = handlers();
    const factory = createTcpTransport(mockConnect(sock, 5));
    const handle = factory("10.0.2.1", 80, h);
    handle.send(new Uint8Array([7]));
    expect(sock.sent).toEqual([]);
    await new Promise((r) => setTimeout(r, 15));
    expect(h.events[0]).toBe("connected");
    expect(sock.sent).toEqual([new Uint8Array([7])]);
  });

  test("onError when connect rejects", async () => {
    const h = handlers();
    const factory = createTcpTransport(() => {
      return fixturePromise(() => {
        throw new Error("down");
      });
    });
    factory("x", 80, h);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.events).toEqual(["error"]);
  });

  test("close before connect settles is quiet", async () => {
    const sock = makeSock();
    const h = handlers();
    const factory = createTcpTransport(mockConnect(sock, 10));
    const handle = factory("x", 80, h);
    handle.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(h.events).toEqual([]);
    expect(sock.closed).toBe(true);
  });
});
