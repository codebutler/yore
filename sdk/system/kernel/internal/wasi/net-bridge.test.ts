import { fixturePromise } from "../../../../std/testing/promise.ts";
// net-bridge.test.ts — the servicer-side socket table (createNetBridge) driven
// by a fake NetBackend. Covers the connect/send/recv/poll/close/resolve state
// machine end-to-end without any SAB or worker (that layer is the futex codec,
// tested in futex.test.ts). Mirrors winsock.test.ts's approach for the Wine
// bridge.

import { describe, test, expect } from "bun:test";
import { createNetBridge, type NetBackend, type SockStream } from "./net-bridge.ts";
import { NET_ERR, POLL_READABLE, POLL_CLOSED } from "../../futex.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

/** A controllable fake stream + backend: the test pushes inbound data / closes
 *  and inspects what was sent. */
function makeFakeBackend(
  opts: { resolveTo?: string | null; failConnect?: boolean; localAddr?: string | null } = {},
) {
  const streams: FakeStream[] = [];
  class FakeStream implements SockStream {
    sent: Uint8Array[] = [];
    onData: ((b: Uint8Array) => void) | null = null;
    onClose: ((err: boolean) => void) | null = null;
    closed = false;
    constructor(
      readonly host: string,
      readonly port: number,
    ) {}
    send(b: Uint8Array) {
      this.sent.push(b);
    }
    close() {
      this.closed = true;
    }
    deliver(b: Uint8Array) {
      this.onData?.(b);
    }
    remoteClose(err = false) {
      this.onClose?.(err);
    }
  }
  const backend: NetBackend = {
    connect(host, port) {
      return fixturePromise(() => {
        if (opts.failConnect) throw new Error("refused");
        const s = new FakeStream(host, port);
        streams.push(s);
        return s;
      });
    },
    resolve(_host) {
      return fixturePromise(() => {
        return opts.resolveTo === undefined ? `93.184.216.34` : opts.resolveTo;
      });
    },
    localAddr() {
      return fixturePromise(() => {
        return opts.localAddr === undefined ? "10.0.2.1" : opts.localAddr;
      });
    },
  };
  return { backend, streams };
}

describe("createNetBridge", () => {
  test("connect opens a stream to host:port and returns 0", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const rc = await net.connect(0x40000001, "example.com", 443);
    expect(rc).toBe(0);
    expect(streams).toHaveLength(1);
    expect(streams[0].host).toBe("example.com");
    expect(streams[0].port).toBe(443);
  });

  test("connect failure returns -ECONNREFUSED and marks the fd closed", async () => {
    const { backend } = makeFakeBackend({ failConnect: true });
    const net = createNetBridge(backend);
    const fd = 5;
    expect(await net.connect(fd, "nope.invalid", 80)).toBe(-NET_ERR.ECONNREFUSED);
    // A recv on the dead fd sees the reset, not a hang.
    expect((await net.recv(fd, 100, false)).status).toBe(-NET_ERR.ECONNRESET);
  });

  test("send before connect is ENOTCONN", async () => {
    const { backend } = makeFakeBackend();
    const net = createNetBridge(backend);
    expect(await net.send(9, enc("x"))).toBe(-NET_ERR.ENOTCONN);
  });

  test("send forwards bytes to the stream and returns the count", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 1;
    await net.connect(fd, "h", 80);
    const n = await net.send(fd, enc("GET / HTTP/1.0\r\n\r\n"));
    expect(n).toBe(18);
    expect(dec(streams[0].sent[0])).toBe("GET / HTTP/1.0\r\n\r\n");
  });

  test("nonblock recv returns EAGAIN with no data, then the data once delivered", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 2;
    await net.connect(fd, "h", 80);
    expect((await net.recv(fd, 100, true)).status).toBe(-NET_ERR.EAGAIN);
    streams[0].deliver(enc("hello"));
    const r = await net.recv(fd, 100, true);
    expect(r.status).toBe(5);
    expect(dec(r.bytes)).toBe("hello");
  });

  test("blocking recv parks until data arrives", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 3;
    await net.connect(fd, "h", 80);
    const pending = net.recv(fd, 100, false);
    // Deliver on a later tick — the recv must be waiting, not resolved.
    let settled = false;
    const observed = pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    streams[0].deliver(enc("world"));
    const r = await pending;
    await observed;
    expect(dec(r.bytes)).toBe("world");
  });

  test("recv splits a large buffered chunk across maxlen-bounded reads", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 4;
    await net.connect(fd, "h", 80);
    streams[0].deliver(enc("abcdefghij"));
    expect(dec((await net.recv(fd, 4, false)).bytes)).toBe("abcd");
    expect(dec((await net.recv(fd, 4, false)).bytes)).toBe("efgh");
    expect(dec((await net.recv(fd, 4, false)).bytes)).toBe("ij");
  });

  test("graceful remote close after draining is EOF (status 0)", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 6;
    await net.connect(fd, "h", 80);
    streams[0].deliver(enc("tail"));
    streams[0].remoteClose(false);
    expect(dec((await net.recv(fd, 100, false)).bytes)).toBe("tail"); // buffered bytes first
    expect((await net.recv(fd, 100, false)).status).toBe(0); // then EOF
  });

  test("error remote close is ECONNRESET", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 7;
    await net.connect(fd, "h", 80);
    streams[0].remoteClose(true);
    expect((await net.recv(fd, 100, false)).status).toBe(-NET_ERR.ECONNRESET);
  });

  test("poll reflects readable / timeout / closed", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 8;
    await net.connect(fd, "h", 80);
    expect(await net.poll(fd, 0)).toBe(0); // nothing yet, immediate
    streams[0].deliver(enc("x"));
    expect(await net.poll(fd, 0)).toBe(POLL_READABLE);
    await net.recv(fd, 100, false);
    streams[0].remoteClose(false);
    expect(await net.poll(fd, 0)).toBe(POLL_CLOSED);
  });

  test("poll blocks up to the timeout, waking early on data", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 9;
    await net.connect(fd, "h", 80);
    const p = net.poll(fd, 1000);
    setTimeout(() => {
      streams[0].deliver(enc("z"));
    }, 5);
    expect(await p).toBe(POLL_READABLE);
  });

  test("close tears the stream down and drops the fd", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 10;
    await net.connect(fd, "h", 80);
    await net.close(fd);
    expect(streams[0].closed).toBe(true);
    // A send after close is ENOTCONN (fd gone).
    expect(await net.send(fd, enc("x"))).toBe(-NET_ERR.ENOTCONN);
  });

  test("resolve delegates to the backend; null on failure", async () => {
    const ok = createNetBridge(makeFakeBackend({ resolveTo: "1.2.3.4" }).backend);
    expect(await ok.resolve("example.com")).toBe("1.2.3.4");
    const bad = createNetBridge(makeFakeBackend({ resolveTo: null }).backend);
    expect(await bad.resolve("nope.invalid")).toBe(null);
  });

  test("localAddr delegates to the backend; null when the backend lacks it", async () => {
    const ok = createNetBridge(makeFakeBackend({ localAddr: "10.0.2.1" }).backend);
    expect(await ok.localAddr()).toBe("10.0.2.1");
    // A backend without localAddr (older shape) reports null, not a throw.
    const backend = makeFakeBackend().backend;
    const bare = createNetBridge({
      connect: (host, port) => backend.connect(host, port),
      resolve: () => fixturePromise(() => null),
    });
    expect(await bare.localAddr()).toBe(null);
  });

  test("closeAll closes every live stream", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    await net.connect(1, "a", 80);
    await net.connect(2, "b", 80);
    net.closeAll();
    expect(streams.every((s) => s.closed)).toBe(true);
  });

  test("duplicate connect to same host:port is a no-op (no second stream)", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 11;
    expect(await net.connect(fd, "10.0.2.1", 23)).toBe(0);
    expect(await net.connect(fd, "10.0.2.1", 23)).toBe(0);
    expect(streams).toHaveLength(1);
    streams[0].deliver(enc("hello"));
    // A phantom second stream must not also fill rx.
    expect(dec((await net.recv(fd, 100, true)).bytes)).toBe("hello");
  });

  test("reconnect to a different host closes the previous stream", async () => {
    const { backend, streams } = makeFakeBackend();
    const net = createNetBridge(backend);
    const fd = 12;
    await net.connect(fd, "a", 80);
    await net.connect(fd, "b", 80);
    expect(streams).toHaveLength(2);
    expect(streams[0].closed).toBe(true);
    expect(streams[1].closed).toBe(false);
    // Stale onData from the first stream must not reach recv.
    streams[0].deliver(enc("stale"));
    expect((await net.recv(fd, 100, true)).status).toBe(-NET_ERR.EAGAIN);
    streams[1].deliver(enc("fresh"));
    expect(dec((await net.recv(fd, 100, true)).bytes)).toBe("fresh");
  });
});
