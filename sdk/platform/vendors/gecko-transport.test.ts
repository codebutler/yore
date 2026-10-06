import { expect, test } from "bun:test";
import { createTcpTransport, type GeckoHostSocket } from "./gecko-transport.ts";

function socket() {
  let closed = 0;
  const sent: Uint8Array[] = [];
  const value: GeckoHostSocket = {
    send: (bytes) => sent.push(bytes),
    close: () => {
      closed++;
    },
    onData: null,
    onClose: null,
  };
  return { value, sent, closed: () => closed };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("closing an active engine detaches socket callbacks and ignores late delivery", async () => {
  const sock = socket(),
    events: string[] = [];
  const handle = createTcpTransport(async () => sock.value)("test", 80, {
    onConnected: () => events.push("connected"),
    onData: () => events.push("data"),
    onEof: () => events.push("eof"),
    onError: () => events.push("error"),
  });
  await flush();
  const lateData = sock.value.onData!,
    lateClose = sock.value.onClose!;
  handle.close();
  handle.close();
  lateData(new Uint8Array([1]));
  lateClose(false);
  expect(sock.value.onData).toBeNull();
  expect(sock.value.onClose).toBeNull();
  expect(sock.closed()).toBe(1);
  expect(events).toEqual(["connected"]);
});

test("closing before connection resolves closes the late socket without callbacks", async () => {
  const sock = socket(),
    events: string[] = [];
  let resolve!: (socket: GeckoHostSocket) => void;
  const connect = new Promise<GeckoHostSocket>((done) => {
    resolve = done;
  });
  const handle = createTcpTransport(() => connect)("test", 80, {
    onConnected: () => events.push("connected"),
    onData: () => events.push("data"),
    onEof: () => events.push("eof"),
    onError: () => events.push("error"),
  });
  handle.send(new Uint8Array([1]));
  handle.close();
  resolve(sock.value);
  await flush();
  expect(sock.closed()).toBe(1);
  expect(sock.sent).toEqual([]);
  expect(events).toEqual([]);
});

test("close from onConnected does not flush queued bytes into the closed socket", async () => {
  const sock = socket();
  const handle = createTcpTransport(async () => sock.value)("test", 80, {
    onConnected: () => handle.close(),
    onData() {},
    onEof() {},
    onError() {},
  });
  handle.send(new Uint8Array([1]));
  await flush();
  expect(sock.closed()).toBe(1);
  expect(sock.sent).toEqual([]);
});

test("a failing ready callback releases the connected socket", async () => {
  const sock = socket();
  let errors = 0;
  createTcpTransport(async () => sock.value)("test", 80, {
    onConnected() {
      throw new Error("ready callback failed");
    },
    onData() {},
    onEof() {},
    onError() {
      errors++;
    },
  });
  await flush();
  expect(sock.closed()).toBe(1);
  expect(sock.value.onData).toBeNull();
  expect(sock.value.onClose).toBeNull();
  expect(errors).toBe(1);
});
