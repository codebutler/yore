import { fixturePromise } from "../../sdk/std/testing/promise.ts";
// mactcp-servicer.test.ts — the browser-main MacTCP servicer (#711) driven over
// a REAL SharedArrayBuffer ring + the futex codec, the way the C `.IPP` driver
// (codebutler/executor mactcp_bridge.cpp) drives it. We encode SOCK_* /
// RESOLVE / LOCAL_ADDR requests into the ring exactly as the C side does
// (control slots + data region), flip the turn, run serviceOnce(), and assert
// the response — proving the wire contract the C driver depends on.
//
// autoDrain:false so the test pumps serviceOnce() itself (no waitAsync loop).

import { describe, test, expect } from "bun:test";
import { createMacTcpServicer } from "./mactcp-servicer.ts";
import type { NetBackend, SockStream } from "../../sdk/system/kernel/internal/wasi/net-bridge.ts";

// Ring layout — MUST match sdk/system/kernel/futex.ts (and mactcp_bridge.cpp).
const I_TURN = 0,
  I_OP = 1,
  I_STATUS = 2,
  I_REQ_LEN = 3,
  I_RES_LEN = 4,
  I_ARG_OFF = 5,
  I_ARG_LEN = 6,
  I_WROTE = 7;
const HEADER_SLOTS = 9;
const DATA_OFFSET = HEADER_SLOTS * 4;
const TURN_WORKER = 0,
  TURN_SERVICER = 1;
const OP = {
  SOCK_CONNECT: 21,
  SOCK_SEND: 22,
  SOCK_RECV: 23,
  SOCK_CLOSE: 24,
  SOCK_POLL: 25,
  RESOLVE: 26,
  LOCAL_ADDR: 27,
};
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

const DATA_BYTES = 64 * 1024;

function makeRing() {
  const buffer = new SharedArrayBuffer(DATA_OFFSET + DATA_BYTES);
  const ctrl = new Int32Array(buffer, 0, HEADER_SLOTS);
  const data = new Uint8Array(buffer, DATA_OFFSET, DATA_BYTES);
  return { buffer, ctrl, data };
}

// Emulate one C-side round-trip: write the request, flip to SERVICER, run the
// servicer once (it writes the response + flips back to WORKER), read it out.
async function round(
  servicer: { serviceOnce(): Promise<void> },
  ring: ReturnType<typeof makeRing>,
  op: number,
  { fd = 0, arg = 0, wrote = 0, data = null as Uint8Array | null } = {},
) {
  const { ctrl } = ring;
  ctrl[I_OP] = op;
  ctrl[I_ARG_OFF] = fd;
  ctrl[I_ARG_LEN] = arg;
  ctrl[I_WROTE] = wrote;
  ctrl[I_REQ_LEN] = data ? data.length : 0;
  if (data) ring.data.set(data, 0);
  ctrl[I_TURN] = TURN_SERVICER;
  await servicer.serviceOnce();
  expect(ctrl[I_TURN]).toBe(TURN_WORKER); // servicer flipped it back
  return {
    status: ctrl[I_STATUS],
    wrote: ctrl[I_WROTE],
    resLen: ctrl[I_RES_LEN],
    data: ring.data.slice(0, ctrl[I_RES_LEN]),
  };
}

function fakeBackend() {
  const streams: FakeStream[] = [];
  class FakeStream implements SockStream {
    sent: Uint8Array[] = [];
    onData: ((b: Uint8Array) => void) | null = null;
    onClose: ((e: boolean) => void) | null = null;
    constructor(
      readonly host: string,
      readonly port: number,
    ) {}
    send(b: Uint8Array) {
      this.sent.push(b);
    }
    close() {}
    deliver(b: Uint8Array) {
      this.onData?.(b);
    }
  }
  const backend: NetBackend = {
    connect(host, port) {
      return fixturePromise(() => {
        const s = new FakeStream(host, port);
        streams.push(s);
        return s;
      });
    },
    resolve(host) {
      return fixturePromise(() => {
        return host === "example.com" ? "93.184.216.34" : null;
      });
    },
    localAddr() {
      return fixturePromise(() => {
        return "10.0.2.1";
      });
    },
  };
  return { backend, streams };
}

describe("createMacTcpServicer", () => {
  test("CONNECT → SEND → RECV round-trips through the ring to the net bridge", async () => {
    const ring = makeRing();
    const { backend, streams } = fakeBackend();
    const servicer = createMacTcpServicer(backend, {
      ring: { buffer: ring.buffer, byteOffset: 0, byteLength: ring.buffer.byteLength },
      autoDrain: false,
    });

    // TCPActiveOpen: connect fd 600 to 93.184.216.34:80 (a literal dotted host).
    const fd = 600;
    let r = await round(servicer, ring, OP.SOCK_CONNECT, {
      fd,
      arg: 80,
      data: enc("93.184.216.34"),
    });
    expect(r.wrote).toBe(0); // success
    expect(streams).toHaveLength(1);
    expect(streams[0].port).toBe(80);

    // TCPSend: forward request bytes. The count rides I_ARG_LEN (arg), exactly
    // as mactcp_bridge.cpp's net_round emits it.
    const body = enc("GET / HTTP/1.0\r\n\r\n");
    r = await round(servicer, ring, OP.SOCK_SEND, { fd, arg: body.length, data: body });
    expect(r.wrote).toBe(18);
    expect(dec(streams[0].sent[0])).toBe("GET / HTTP/1.0\r\n\r\n");

    // TCPRcv (blocking): deliver on a later tick, the recv parks then completes.
    const pending = round(servicer, ring, OP.SOCK_RECV, { fd, arg: 100, wrote: 0 });
    await Promise.resolve();
    streams[0].deliver(enc("HTTP/1.1 200 OK"));
    const got = await pending;
    expect(got.wrote).toBe(15);
    expect(dec(got.data)).toBe("HTTP/1.1 200 OK");

    servicer.stop();
  });

  test("RESOLVE returns the dotted IP; unknown host is a negative errno", async () => {
    const ring = makeRing();
    const { backend } = fakeBackend();
    const servicer = createMacTcpServicer(backend, {
      ring: { buffer: ring.buffer, byteOffset: 0, byteLength: ring.buffer.byteLength },
      autoDrain: false,
    });
    const ok = await round(servicer, ring, OP.RESOLVE, { data: enc("example.com") });
    expect(ok.wrote).toBe(0);
    expect(dec(ok.data)).toBe("93.184.216.34");
    const bad = await round(servicer, ring, OP.RESOLVE, { data: enc("nope.invalid") });
    expect(bad.wrote).toBeLessThan(0);
    servicer.stop();
  });

  test("LOCAL_ADDR answers with Yore's gateway IP (ipctlGetAddr)", async () => {
    const ring = makeRing();
    const { backend } = fakeBackend();
    const servicer = createMacTcpServicer(backend, {
      ring: { buffer: ring.buffer, byteOffset: 0, byteLength: ring.buffer.byteLength },
      autoDrain: false,
    });
    const r = await round(servicer, ring, OP.LOCAL_ADDR, {});
    expect(r.wrote).toBe(0);
    expect(dec(r.data)).toBe("10.0.2.1");
    servicer.stop();
  });

  test("POLL reports readable after data is delivered", async () => {
    const ring = makeRing();
    const { backend, streams } = fakeBackend();
    const servicer = createMacTcpServicer(backend, {
      ring: { buffer: ring.buffer, byteOffset: 0, byteLength: ring.buffer.byteLength },
      autoDrain: false,
    });
    const fd = 601;
    await round(servicer, ring, OP.SOCK_CONNECT, { fd, arg: 80, data: enc("1.2.3.4") });
    expect((await round(servicer, ring, OP.SOCK_POLL, { fd, arg: 0 })).wrote).toBe(0);
    streams[0].deliver(enc("x"));
    expect((await round(servicer, ring, OP.SOCK_POLL, { fd, arg: 0 })).wrote).toBe(1); // POLL_READABLE
    servicer.stop();
  });

  test("shares a ring carved out of a larger buffer at a byteOffset", async () => {
    // The production ring lives inside the guest wasm heap at _yore_mactcp_ring();
    // prove the servicer honors a non-zero byteOffset.
    const OFFSET = 4096;
    const buffer = new SharedArrayBuffer(OFFSET + DATA_OFFSET + DATA_BYTES);
    const ctrl = new Int32Array(buffer, OFFSET, HEADER_SLOTS);
    const data = new Uint8Array(buffer, OFFSET + DATA_OFFSET, DATA_BYTES);
    const { backend } = fakeBackend();
    const servicer = createMacTcpServicer(backend, {
      ring: { buffer, byteOffset: OFFSET, byteLength: DATA_OFFSET + DATA_BYTES },
      autoDrain: false,
    });
    ctrl[I_OP] = OP.LOCAL_ADDR;
    ctrl[I_TURN] = TURN_SERVICER;
    await servicer.serviceOnce();
    expect(ctrl[I_TURN]).toBe(TURN_WORKER);
    expect(dec(data.slice(0, ctrl[I_RES_LEN]))).toBe("10.0.2.1");
    servicer.stop();
  });
});
