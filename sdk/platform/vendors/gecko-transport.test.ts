import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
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
  const handle = createTcpTransport(() => fixturePromise(() => sock.value))("test", 80, {
    onConnected: () => events.push("connected"),
    onData: () => events.push("data"),
    onEof: () => events.push("eof"),
    onError: () => events.push("error"),
  });
  await flush();
  const lateData = requireFixture(
      sock.value.onData,
      "gecko-transport.test.ts:29: expected sock.value.onData",
    ),
    lateClose = requireFixture(
      sock.value.onClose,
      "gecko-transport.test.ts:30: expected sock.value.onClose",
    );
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
  const handle = createTcpTransport(() => fixturePromise(() => sock.value))("test", 80, {
    onConnected: () => {
      handle.close();
    },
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
  createTcpTransport(() => fixturePromise(() => sock.value))("test", 80, {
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

test("the Gecko factory opts into numeric scopes and passes an exact host interface", async () => {
  const seen: { host: string; port: number; scope?: number }[] = [];
  const sock = socket();
  const factory = createTcpTransport((host, port, scope) => {
    return fixturePromise(() => {
      seen.push({ host, port, scope });
      return sock.value;
    });
  });
  expect(factory.supportsScopes).toBe(true);
  const events: string[] = [];
  const callbacks = {
    onConnected: () => events.push("connected"),
    onData() {},
    onEof() {},
    onError() {},
  };
  factory("fe80::2", 8080, callbacks, 41);
  factory("fdcb::2", 8080, callbacks, 0);
  factory("192.0.2.7", 8080, callbacks, 0);
  factory("local.yore.internal", 80, callbacks);
  await flush();
  expect(seen).toEqual([
    { host: "fe80::2", port: 8080, scope: 41 },
    { host: "fdcb::2", port: 8080, scope: undefined },
    { host: "192.0.2.7", port: 8080, scope: undefined },
    { host: "local.yore.internal", port: 80, scope: undefined },
  ]);
  expect(events).toEqual(["connected", "connected", "connected", "connected"]);
});

test("scope failures keep target libc errno while ordinary failures stay refused", async () => {
  const errors: number[] = [];
  const callbacks = {
    onConnected() {},
    onData() {},
    onEof() {},
    onError: (code?: number) => errors.push(code ?? 0),
  };
  const factory = createTcpTransport((_host, _port, scope) => {
    return fixturePromise(() => {
      // Retain the original failure value in this propagation/cleanup regression.
      // oxlint-disable-next-line typescript/only-throw-error
      throw { code: scope === 41 ? "ENODEV" : scope === 42 ? "EINVAL" : "OTHER" };
    });
  });
  factory("fe80::2", 8080, callbacks, 41);
  factory("fe80::2", 8080, callbacks, 42);
  factory("192.0.2.7", 8080, callbacks);
  factory("fe80::2", 8080, callbacks, -1);
  await flush();
  expect(errors).toEqual([43, 28, 14, 28]);
});
