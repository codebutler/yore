import { fixturePromise } from "../../../sdk/std/testing/promise.ts";
import { test, expect, describe } from "bun:test";
import {
  SyncSockClient,
  createSockServicer,
  createSockSab,
  addrToDotted,
  dottedToAddr,
  INADDR_NONE,
  SOCK_OP,
  WSA,
  FD,
  _encodeRequest,
  _decodeResponse,
  type NetBackend,
  type SockStream,
} from "./winsock.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

// A fake upstream stream + backend the servicer drives. `push`/`end` simulate
// bytes/close arriving from the network; `sent` records the guest's writes.
function fakeNet() {
  const streams: FakeStream[] = [];
  let failNext = false;
  const backend: NetBackend = {
    connect: (host, port) => {
      return fixturePromise(() => {
        if (failNext) {
          failNext = false;
          throw new Error("refused");
        }
        const s = new FakeStream(host, port);
        streams.push(s);
        return s;
      });
    },
  };
  return {
    backend,
    streams,
    failConnect() {
      failNext = true;
    },
  };
}

class FakeStream implements SockStream {
  onData: ((b: Uint8Array) => void) | null = null;
  onClose: ((error: boolean) => void) | null = null;
  sent: Uint8Array[] = [];
  closed = false;
  constructor(
    readonly host: string,
    readonly port: number,
  ) {}
  send(b: Uint8Array): void {
    this.sent.push(b.slice());
  }
  close(): void {
    this.closed = true;
  }
  push(bytes: number[]): void {
    this.onData?.(new Uint8Array(bytes));
  }
  end(error = false): void {
    this.onClose?.(error);
  }
}

// Drive the servicer directly for one op (the client's own Atomics.wait can't
// run on the test main loop). Returns the decoded response.
async function round(
  sab: SharedArrayBuffer,
  servicer: { service: () => Promise<unknown> },
  req: Parameters<typeof _encodeRequest>[1],
) {
  _encodeRequest(sab, req);
  await servicer.service();
  return _decodeResponse(sab);
}

describe("address codecs", () => {
  test("s_addr ⇄ dotted-quad round-trips (little-endian, as the guest stores sin_addr)", () => {
    // 1.2.3.4 → bytes [1,2,3,4] → LE u32 0x04030201.
    expect(dottedToAddr("1.2.3.4")).toBe(0x04030201);
    expect(addrToDotted(0x04030201)).toBe("1.2.3.4");
    expect(addrToDotted(dottedToAddr("255.255.255.0"))).toBe("255.255.255.0");
  });
  test("malformed dotted-quads are INADDR_NONE", () => {
    expect(dottedToAddr("1.2.3")).toBe(INADDR_NONE);
    expect(dottedToAddr("1.2.3.256")).toBe(INADDR_NONE);
    expect(dottedToAddr("a.b.c.d")).toBe(INADDR_NONE);
    expect(dottedToAddr("1.2.3.x")).toBe(INADDR_NONE);
  });
});

describe("worker-side DNS (gethostbyname ⇄ connect)", () => {
  const mkClient = () =>
    new SyncSockClient(createSockSab(), { onGo: () => {}, heartbeat: () => {} });

  test("assignAddr hands out stable synthetic addresses in 10.255/16", () => {
    const c = mkClient();
    const a1 = c.assignAddr("example.com");
    const a2 = c.assignAddr("example.com"); // same name → same address
    const a3 = c.assignAddr("other.net");
    expect(a1).toBe(a2);
    expect(a1).not.toBe(a3);
    expect(addrToDotted(a1).startsWith("10.255.")).toBe(true);
    // connect() recovers the original hostname from the synthetic address; the
    // host-socket seam (hostConnect) then routes it — a name in Yore's local DNS
    // records resolves on-LAN, any other name is resolved by the Wisp relay.
    expect(c.hostForAddr(a1)).toBe("example.com");
    expect(c.hostForAddr(a3)).toBe("other.net");
  });

  test("an un-assigned address passes through as a literal IP for the seam to route", () => {
    const c = mkClient();
    // Off-LAN literal → the seam sends it out the Wisp uplink…
    expect(c.hostForAddr(dottedToAddr("93.184.216.34"))).toBe("93.184.216.34");
    // …and an on-LAN literal passes through identically — hostConnect, not
    // winsock, makes the LAN-vs-uplink decision, so a guest connecting to a peer
    // by its 10.0.2.x address now reaches it over the bridge (the reachability
    // the host-socket rewire added). winsock just hands the seam the dotted IP.
    expect(c.hostForAddr(dottedToAddr("10.0.2.150"))).toBe("10.0.2.150");
  });

  test("an empty hostname resolves to 0 (lookup failed)", () => {
    expect(mkClient().assignAddr("")).toBe(0);
  });
});

describe("servicer: connect / send / recv / close", () => {
  test("connect opens a stream to the requested host:port", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);

    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    expect(fd).toBeGreaterThan(0);

    const r = await round(sab, srv, {
      op: SOCK_OP.CONNECT,
      fd,
      a: 80,
      payload: enc.encode("example.com"),
    });
    expect(r.status).toBe(0);
    expect(net.streams).toHaveLength(1);
    expect(net.streams[0].host).toBe("example.com");
    expect(net.streams[0].port).toBe(80);
  });

  test("a backend that rejects surfaces WSAECONNREFUSED", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    net.failConnect();
    const r = await round(sab, srv, { op: SOCK_OP.CONNECT, fd, a: 443, payload: enc.encode("x") });
    expect(r.status).toBe(-WSA.ECONNREFUSED);
  });

  test("send forwards bytes to the stream; recv returns buffered data", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await round(sab, srv, { op: SOCK_OP.CONNECT, fd, a: 80, payload: enc.encode("h") });

    const sr = await round(sab, srv, { op: SOCK_OP.SEND, fd, payload: enc.encode("GET /\r\n") });
    expect(sr.status).toBe(7);
    expect(dec.decode(net.streams[0].sent[0])).toBe("GET /\r\n");

    // Data already buffered → recv returns it without blocking.
    net.streams[0].push([...enc.encode("HTTP/1.0 200")]);
    const rr = await round(sab, srv, { op: SOCK_OP.RECV, fd, a: 1024, b: 0 });
    expect(dec.decode(rr.bytes)).toBe("HTTP/1.0 200");
    expect(rr.status).toBe(12);
  });

  test("recv splits a chunk larger than maxlen, keeping the remainder", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await round(sab, srv, { op: SOCK_OP.CONNECT, fd, a: 80, payload: enc.encode("h") });
    net.streams[0].push([...enc.encode("abcdef")]);

    const r1 = await round(sab, srv, { op: SOCK_OP.RECV, fd, a: 4, b: 0 });
    expect(dec.decode(r1.bytes)).toBe("abcd");
    const r2 = await round(sab, srv, { op: SOCK_OP.RECV, fd, a: 4, b: 0 });
    expect(dec.decode(r2.bytes)).toBe("ef");
  });

  test("a blocking recv parks until data arrives, then returns it", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await round(sab, srv, { op: SOCK_OP.CONNECT, fd, a: 80, payload: enc.encode("h") });

    // Kick off recv with no data buffered — service() awaits internally.
    _encodeRequest(sab, { op: SOCK_OP.RECV, fd, a: 1024, b: 0 });
    const pending = srv.service();
    // Deliver bytes; the parked recv wakes and completes.
    net.streams[0].push([...enc.encode("late")]);
    await pending;
    expect(dec.decode(_decodeResponse(sab).bytes)).toBe("late");
  });

  test("a non-blocking recv with no data returns WSAEWOULDBLOCK immediately", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await round(sab, srv, { op: SOCK_OP.CONNECT, fd, a: 80, payload: enc.encode("h") });
    const r = await round(sab, srv, { op: SOCK_OP.RECV, fd, a: 1024, b: 1 });
    expect(r.status).toBe(-WSA.EWOULDBLOCK);
  });

  test("recv after a graceful close returns 0 (EOF); a reset returns WSAECONNRESET", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);

    // Graceful: close with no buffered data → 0.
    const fd1 = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await round(sab, srv, { op: SOCK_OP.CONNECT, fd: fd1, a: 80, payload: enc.encode("h") });
    net.streams[0].end(false);
    expect((await round(sab, srv, { op: SOCK_OP.RECV, fd: fd1, a: 64, b: 0 })).status).toBe(0);

    // Reset: close with error → WSAECONNRESET.
    const fd2 = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await round(sab, srv, { op: SOCK_OP.CONNECT, fd: fd2, a: 80, payload: enc.encode("h") });
    net.streams[1].end(true);
    expect((await round(sab, srv, { op: SOCK_OP.RECV, fd: fd2, a: 64, b: 0 })).status).toBe(
      -WSA.ECONNRESET,
    );
  });

  test("buffered data outlives a close — recv drains it before signalling EOF", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await round(sab, srv, { op: SOCK_OP.CONNECT, fd, a: 80, payload: enc.encode("h") });
    net.streams[0].push([...enc.encode("tail")]);
    net.streams[0].end(false);
    expect(dec.decode((await round(sab, srv, { op: SOCK_OP.RECV, fd, a: 64, b: 0 })).bytes)).toBe(
      "tail",
    );
    expect((await round(sab, srv, { op: SOCK_OP.RECV, fd, a: 64, b: 0 })).status).toBe(0);
  });

  test("poll reports connected sockets writable, then readable and EOF", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await round(sab, srv, { op: SOCK_OP.CONNECT, fd, a: 80, payload: enc.encode("h") });
    expect((await round(sab, srv, { op: SOCK_OP.POLL, fd })).status).toBe(2); // writable
    net.streams[0].push([1, 2, 3]);
    expect((await round(sab, srv, { op: SOCK_OP.POLL, fd })).status).toBe(3); // read + write
    net.streams[0].end(false);
    await round(sab, srv, { op: SOCK_OP.RECV, fd, a: 8, b: 0 }); // drain
    expect((await round(sab, srv, { op: SOCK_OP.POLL, fd })).status).toBe(1); // EOF readable
  });

  test("send / recv on an unknown fd fail rather than throw", async () => {
    const sab = createSockSab();
    const srv = createSockServicer(sab, fakeNet().backend);
    expect(
      (await round(sab, srv, { op: SOCK_OP.SEND, fd: 999, payload: enc.encode("x") })).status,
    ).toBe(-WSA.ENOTCONN);
    expect((await round(sab, srv, { op: SOCK_OP.RECV, fd: 999, a: 8, b: 1 })).status).toBe(
      -WSA.EINVAL,
    );
  });

  test("closeAll tears down every live stream", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await round(sab, srv, { op: SOCK_OP.CONNECT, fd, a: 80, payload: enc.encode("h") });
    srv.closeAll();
    expect(net.streams[0].closed).toBe(true);
  });

  test("onSockEvent fires FD_READ then FD_CLOSE for WSAAsyncSelect", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const events: Array<{ fd: number; event: number; err?: number }> = [];
    const srv = createSockServicer(sab, net.backend, (fd, event, err) => {
      events.push({ fd, event, err });
    });
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await round(sab, srv, { op: SOCK_OP.CONNECT, fd, a: 80, payload: enc.encode("h") });
    net.streams[0].push([9]);
    expect(events.some((e) => e.fd === fd && e.event === FD.READ)).toBe(true);
    net.streams[0].end(false);
    expect(events.some((e) => e.fd === fd && e.event === FD.CLOSE && e.err === 0)).toBe(true);
  });

  test("connectAsync posts FD_CONNECT + FD_WRITE without a SAB round", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const events: Array<{ fd: number; event: number; err?: number }> = [];
    const srv = createSockServicer(sab, net.backend, (fd, event, err) => {
      events.push({ fd, event, err });
    });
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET })).status;
    await srv.connectAsync(fd, "127.0.0.1", 23);
    expect(net.streams[0].host).toBe("127.0.0.1");
    expect(net.streams[0].port).toBe(23);
    expect(events.some((e) => e.fd === fd && e.event === FD.CONNECT && !e.err)).toBe(true);
    expect(events.some((e) => e.fd === fd && e.event === FD.WRITE)).toBe(true);
  });
});

describe("client ⇄ servicer turn protocol (synchronous ops)", () => {
  // A synchronous op's service() flips the turn before it yields, so the
  // client's Atomics.wait returns without ever parking — provable on one thread.
  test("socket() and poll() complete a full SAB round trip", () => {
    const sab = createSockSab();
    const srv = createSockServicer(sab, fakeNet().backend);
    const client = new SyncSockClient(sab, {
      onGo: () => void srv.service(),
      heartbeat: () => {},
    });
    const fd = client.socket(2, 1, 0);
    expect(fd).toBeGreaterThan(0);
    // An unconnected fd polls not-ready (0), and close() cleans it up.
    expect(client.poll(fd)).toBe(0);
    client.close(fd);
    expect(client.poll(fd)).toBe(1); // gone → recv can surface the error
  });

  test("SOCK_DGRAM without udpConnect returns WSAEPROTOTYPE", async () => {
    const sab = createSockSab();
    const net = fakeNet();
    const srv = createSockServicer(sab, net.backend);
    const st = (await round(sab, srv, { op: SOCK_OP.SOCKET, a: 2, b: 2, c: 0 })).status;
    expect(st).toBe(-WSA.EPROTOTYPE);
  });

  test("SOCK_DGRAM connect uses udpConnect backend", async () => {
    const sab = createSockSab();
    const streams: FakeStream[] = [];
    const observed: { receiver?: unknown } = {};
    const backend: NetBackend = {
      connect: () => {
        return fixturePromise(() => {
          throw new Error("tcp should not be used");
        });
      },
      udpConnect(host, port) {
        observed.receiver = this;
        return fixturePromise(() => {
          const s = new FakeStream(host, port);
          streams.push(s);
          return s;
        });
      },
    };
    const srv = createSockServicer(sab, backend);
    const fd = (await round(sab, srv, { op: SOCK_OP.SOCKET, a: 2, b: 2, c: 0 })).status;
    expect(fd).toBeGreaterThan(0);
    const host = enc.encode("10.0.2.1");
    const conn = await round(sab, srv, {
      op: SOCK_OP.CONNECT,
      fd,
      a: 53,
      payload: host,
    });
    expect(conn.status).toBe(0);
    expect(observed.receiver).toBe(backend);
    expect(streams[0]?.host).toBe("10.0.2.1");
    expect(streams[0]?.port).toBe(53);
  });

  test("ioctlsocket(FIONBIO) toggles the per-fd non-blocking flag", () => {
    const client = new SyncSockClient(createSockSab(), { onGo: () => {}, heartbeat: () => {} });
    expect(client.isNonblocking(5)).toBe(false);
    client.setNonblocking(5, true);
    expect(client.isNonblocking(5)).toBe(true);
    client.setNonblocking(5, false);
    expect(client.isNonblocking(5)).toBe(false);
  });
});
