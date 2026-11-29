// vsock-mux.test.ts — the host-side virtio-vsock protocol (#644). Drives the
// mux with a fake "guest" that speaks raw vsock packets, asserting the
// handshake, credit flow control, RW delivery, and shutdown/RST paths, then a
// full /Ctl round-trip through serveCtlVsock over the mux.

import { expect, test } from "bun:test";
import {
  VsockMux,
  VSOCK_HDR_LEN,
  VMADDR_CID_HOST,
  VSOCK_GUEST_CID,
  VIRTIO_VSOCK_TYPE_STREAM,
  VIRTIO_VSOCK_OP_REQUEST,
  VIRTIO_VSOCK_OP_RESPONSE,
  VIRTIO_VSOCK_OP_RST,
  VIRTIO_VSOCK_OP_SHUTDOWN,
  VIRTIO_VSOCK_OP_RW,
  VIRTIO_VSOCK_OP_CREDIT_UPDATE,
  VIRTIO_VSOCK_SHUTDOWN_RCV,
  VIRTIO_VSOCK_SHUTDOWN_SEND,
} from "./vsock-mux.ts";
import { serveCtlVsock } from "../../../sdk/lib/emulator/internal/guest-ctl/vsock.ts";
import type { CtlSeams } from "../../../sdk/lib/emulator/internal/guest-ctl/protocol.ts";
import type { VsockConnection } from "./vsock-mux.ts";

const GUEST_PORT = 55000;
const GUEST_BUF = 64 * 1024;

interface Hdr {
  srcCid: bigint;
  dstCid: bigint;
  srcPort: number;
  dstPort: number;
  len: number;
  type: number;
  op: number;
  flags: number;
  bufAlloc: number;
  fwdCnt: number;
}

function decode(pkt: Uint8Array): Hdr {
  const dv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  return {
    srcCid: dv.getBigUint64(0, true),
    dstCid: dv.getBigUint64(8, true),
    srcPort: dv.getUint32(16, true),
    dstPort: dv.getUint32(20, true),
    len: dv.getUint32(24, true),
    type: dv.getUint16(28, true),
    op: dv.getUint16(30, true),
    flags: dv.getUint32(32, true),
    bufAlloc: dv.getUint32(36, true),
    fwdCnt: dv.getUint32(40, true),
  };
}

function payloadOf(pkt: Uint8Array): Uint8Array {
  const len = decode(pkt).len;
  return pkt.subarray(VSOCK_HDR_LEN, VSOCK_HDR_LEN + len);
}

/** Build a guest→host packet (src=guest, dst=host). */
function guestPkt(
  op: number,
  hostPort: number,
  payload: Uint8Array | null = null,
  { flags = 0, fwdCnt = 0, bufAlloc = GUEST_BUF, guestPort = GUEST_PORT } = {},
): Uint8Array {
  const plen = payload ? payload.length : 0;
  const pkt = new Uint8Array(VSOCK_HDR_LEN + plen);
  const dv = new DataView(pkt.buffer);
  dv.setBigUint64(0, BigInt(VSOCK_GUEST_CID), true); // src = guest
  dv.setBigUint64(8, BigInt(VMADDR_CID_HOST), true); // dst = host
  dv.setUint32(16, guestPort, true);
  dv.setUint32(20, hostPort, true);
  dv.setUint32(24, plen, true);
  dv.setUint16(28, VIRTIO_VSOCK_TYPE_STREAM, true);
  dv.setUint16(30, op, true);
  dv.setUint32(32, flags, true);
  dv.setUint32(36, bufAlloc, true);
  dv.setUint32(40, fwdCnt, true);
  if (payload) pkt.set(payload, VSOCK_HDR_LEN);
  return pkt;
}

function makeMux() {
  const sent: Uint8Array[] = [];
  const mux = new VsockMux({ send: (p) => sent.push(p), guestCid: VSOCK_GUEST_CID });
  return { mux, sent };
}

test("REQUEST to a listening port completes the handshake and fires onConnection", () => {
  const { mux, sent } = makeMux();
  let conn: VsockConnection | null = null;
  mux.listen(1024, (c) => {
    conn = c;
  });

  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));

  expect(conn).not.toBeNull();
  expect(sent).toHaveLength(1);
  const resp = decode(sent[0]);
  expect(resp.op).toBe(VIRTIO_VSOCK_OP_RESPONSE);
  expect(resp.srcCid).toBe(BigInt(VMADDR_CID_HOST));
  expect(resp.dstCid).toBe(BigInt(VSOCK_GUEST_CID));
  expect(resp.srcPort).toBe(1024); // host port
  expect(resp.dstPort).toBe(GUEST_PORT); // guest port
  expect(resp.type).toBe(VIRTIO_VSOCK_TYPE_STREAM);
});

test("REQUEST to an unlistened port is rejected with RST, no connection", () => {
  const { mux, sent } = makeMux();
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 9999));
  expect(sent).toHaveLength(1);
  expect(decode(sent[0]).op).toBe(VIRTIO_VSOCK_OP_RST);
});

test("guest RW delivers payload and acks with a credit update", () => {
  const { mux, sent } = makeMux();
  const chunks: Uint8Array[] = [];
  mux.listen(1024, (c) => c.onData((b) => chunks.push(b)));
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));
  sent.length = 0;

  const body = new TextEncoder().encode("hello vsock");
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_RW, 1024, body, { fwdCnt: 0 }));

  expect(chunks).toHaveLength(1);
  expect(new TextDecoder().decode(chunks[0])).toBe("hello vsock");
  // The host acks consumption with a credit update carrying its fwd_cnt.
  expect(sent).toHaveLength(1);
  const cu = decode(sent[0]);
  expect(cu.op).toBe(VIRTIO_VSOCK_OP_CREDIT_UPDATE);
  expect(cu.fwdCnt).toBe(body.length); // host has consumed those bytes
});

test("host write emits OP_RW with the payload and correct addressing", () => {
  const { mux, sent } = makeMux();
  let conn!: VsockConnection;
  mux.listen(1024, (c) => {
    conn = c;
  });
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));
  sent.length = 0;

  conn.write(new TextEncoder().encode("OK 0\n"));
  expect(sent).toHaveLength(1);
  const rw = decode(sent[0]);
  expect(rw.op).toBe(VIRTIO_VSOCK_OP_RW);
  expect(rw.srcPort).toBe(1024);
  expect(rw.dstPort).toBe(GUEST_PORT);
  expect(new TextDecoder().decode(payloadOf(sent[0]))).toBe("OK 0\n");
});

test("host writes over the guest's credit window queue, then flush on a credit update", () => {
  const { mux, sent } = makeMux();
  let conn!: VsockConnection;
  mux.listen(1024, (c) => {
    conn = c;
  });
  // Guest advertises a tiny 4-byte window.
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024, null, { bufAlloc: 4, fwdCnt: 0 }));
  sent.length = 0;

  conn.write(new TextEncoder().encode("ABCDEFGH")); // 8 bytes into a 4-byte window
  // Only the first 4 bytes go out; the rest is queued.
  expect(sent).toHaveLength(1);
  expect(new TextDecoder().decode(payloadOf(sent[0]))).toBe("ABCD");
  sent.length = 0;

  // Guest consumes 4 bytes (fwd_cnt=4) and re-advertises its window: credit
  // frees up, the queued tail flushes.
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_CREDIT_UPDATE, 1024, null, { bufAlloc: 4, fwdCnt: 4 }));
  expect(sent).toHaveLength(1);
  expect(new TextDecoder().decode(payloadOf(sent[0]))).toBe("EFGH");
});

test("guest SHUTDOWN(both) closes the connection and fires onClose", () => {
  const { mux, sent } = makeMux();
  let closed = false;
  let conn!: VsockConnection;
  mux.listen(1024, (c) => {
    conn = c;
    c.onClose(() => {
      closed = true;
    });
  });
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));
  sent.length = 0;

  mux.deliver(
    guestPkt(VIRTIO_VSOCK_OP_SHUTDOWN, 1024, null, {
      flags: VIRTIO_VSOCK_SHUTDOWN_RCV | VIRTIO_VSOCK_SHUTDOWN_SEND,
    }),
  );
  expect(closed).toBe(true);
  expect(conn.open).toBe(false);
  // A subsequent RW to the now-dead connection is rejected with RST.
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_RW, 1024, new Uint8Array([1, 2, 3])));
  expect(decode(sent[sent.length - 1]).op).toBe(VIRTIO_VSOCK_OP_RST);
});

test("host close() emits SHUTDOWN(both) + RST", () => {
  const { mux, sent } = makeMux();
  let conn!: VsockConnection;
  mux.listen(1024, (c) => {
    conn = c;
  });
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));
  sent.length = 0;

  conn.close();
  expect(sent).toHaveLength(2);
  expect(decode(sent[0]).op).toBe(VIRTIO_VSOCK_OP_SHUTDOWN);
  expect(decode(sent[0]).flags).toBe(VIRTIO_VSOCK_SHUTDOWN_RCV | VIRTIO_VSOCK_SHUTDOWN_SEND);
  expect(decode(sent[1]).op).toBe(VIRTIO_VSOCK_OP_RST);
});

test("short packets are ignored", () => {
  const { mux, sent } = makeMux();
  mux.listen(1024, () => {});
  mux.deliver(new Uint8Array(10)); // < VSOCK_HDR_LEN
  expect(sent).toHaveLength(0);
});

test("end-to-end: /Ctl over the mux via serveCtlVsock", async () => {
  const { mux, sent } = makeMux();
  const calls: string[] = [];
  const seams: CtlSeams = {
    openApp: (id) => calls.push(`openApp:${id}`),
    openPath: (p) => calls.push(`openPath:${p}`),
    isAppId: (s) => s === "calc",
    getClipboard: () => "clip-value",
    setClipboard: (s) => calls.push(`setClipboard:${s}`),
    notify: (s) => calls.push(`notify:${s}`),
  };
  serveCtlVsock(mux, seams, { port: 1024 });

  // Guest connects to CTL_PORT (1024).
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));
  sent.length = 0; // drop the RESPONSE

  // Collect host→guest payload bytes (the framed /Ctl replies) as they arrive.
  const replies: number[] = [];
  const drainReplies = () => {
    for (const pkt of sent) {
      if (decode(pkt).op === VIRTIO_VSOCK_OP_RW) replies.push(...payloadOf(pkt));
    }
    sent.length = 0;
  };

  // OPEN calc  →  launches the app, replies "OK 0\n"
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_RW, 1024, new TextEncoder().encode("OPEN 4\ncalc")));
  await Promise.resolve(); // let the async dispatch settle
  await Promise.resolve();
  drainReplies();
  expect(calls).toContain("openApp:calc");
  expect(new TextDecoder().decode(new Uint8Array(replies))).toBe("OK 0\n");
  replies.length = 0;

  // CLIPGET  →  replies "OK 10\nclip-value" ("clip-value" is 10 bytes)
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_RW, 1024, new TextEncoder().encode("CLIPGET 0\n")));
  await Promise.resolve();
  await Promise.resolve();
  drainReplies();
  expect(new TextDecoder().decode(new Uint8Array(replies))).toBe("OK 10\nclip-value");
});

test("destroy closes all peers before notifying them exactly once under reentrancy", () => {
  const { mux, sent } = makeMux();
  const connections: VsockConnection[] = [];
  const closed: number[] = [];
  mux.listen(1024, (conn) => {
    connections.push(conn);
    conn.onClose(function (this: VsockConnection) {
      expect(this).toBe(conn);
      expect(connections.every((peer) => !peer.open)).toBe(true);
      expect(conn.write(new Uint8Array([1]))).toBe(false);
      closed.push(conn.guestPort);
      mux.destroy();
      conn.close();
    });
  });
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024, null, { guestPort: GUEST_PORT + 1 }));
  sent.length = 0;
  mux.destroy();
  mux.destroy();
  expect(closed).toEqual([GUEST_PORT, GUEST_PORT + 1]);
  expect(sent).toHaveLength(0);
});

test("destroy attempts every close callback and preserves sole and aggregate failure identities", () => {
  const first = new Error("first native close failed"),
    second = new Error("second native close failed");
  const { mux } = makeMux();
  let calls = 0;
  mux.listen(1024, (conn) =>
    conn.onClose(() => {
      calls++;
      throw first;
    }),
  );
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));
  let observed: unknown;
  try {
    mux.destroy();
  } catch (error) {
    observed = error;
  }
  expect(observed).toBe(first);
  expect(calls).toBe(1);
  mux.destroy();
  expect(calls).toBe(1);

  mux.listen(1024, (conn) =>
    conn.onClose(() => {
      calls++;
      if (conn.guestPort === GUEST_PORT) throw first;
      throw second;
    }),
  );
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024, null, { guestPort: GUEST_PORT + 1 }));
  try {
    mux.destroy();
  } catch (error) {
    observed = error;
  }
  expect(calls).toBe(3);
  expect(observed).toBeInstanceOf(AggregateError);
  if (!(observed instanceof AggregateError)) throw new Error("expected both close failures");
  expect(observed.errors).toEqual([first, second]);
});

test("destroy notifies the real Ctl protocol before a deferred dispatch can consume buffered commands", async () => {
  const { mux, sent } = makeMux();
  const pending = Promise.withResolvers<undefined>();
  const opened: string[] = [];
  const seams: CtlSeams = {
    openApp(id) {
      opened.push(id);
      return pending.promise;
    },
    openPath() {},
    isAppId: () => true,
    getClipboard: () => "",
    setClipboard() {},
    notify() {},
  };
  serveCtlVsock(mux, seams, { port: 1024 });
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));
  sent.length = 0;
  try {
    mux.deliver(
      guestPkt(VIRTIO_VSOCK_OP_RW, 1024, new TextEncoder().encode("OPEN 4\ncalcOPEN 4\ntext")),
    );
    expect(opened).toEqual(["calc"]);
    mux.destroy();
    pending.resolve(undefined);
    for (let n = 0; n < 8; n++) await Promise.resolve();
    expect(opened).toEqual(["calc"]);
    expect(sent.some((packet) => decode(packet).op === VIRTIO_VSOCK_OP_RW)).toBe(false);
  } finally {
    pending.resolve(undefined);
    mux.destroy();
  }
});

test("legacy callback diagnostics retain native interpolation hints and receivers", () => {
  class DiagnosticFailure extends Error {
    readonly hints: string[] = [];
    [Symbol.toPrimitive](hint: string): string {
      this.hints.push(hint);
      return "native diagnostic";
    }
  }
  const failure = new DiagnosticFailure("fixture");
  const logged: string[] = [];
  const state: { mux?: VsockMux } = {};
  const mux = new VsockMux({
    send() {},
    log(this: VsockMux, message) {
      const owner = state.mux;
      if (!owner) throw new Error("Diagnostic fixture mux is not initialized");
      expect(this).toBe(owner);
      logged.push(message);
    },
  });
  state.mux = mux;
  mux.listen(1024, () => {
    throw failure;
  });
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1024));
  mux.listen(1025, (conn) => {
    conn.onClose(() => {
      throw failure;
    });
  });
  mux.deliver(guestPkt(VIRTIO_VSOCK_OP_REQUEST, 1025));
  mux.deliver(
    guestPkt(VIRTIO_VSOCK_OP_SHUTDOWN, 1025, null, {
      flags: VIRTIO_VSOCK_SHUTDOWN_RCV | VIRTIO_VSOCK_SHUTDOWN_SEND,
    }),
  );
  expect(logged).toEqual([
    "[vsock] listener threw: native diagnostic",
    "[vsock] onClose threw: native diagnostic",
  ]);
  expect(failure.hints).toEqual(["string", "string"]);
  mux.destroy();
});
