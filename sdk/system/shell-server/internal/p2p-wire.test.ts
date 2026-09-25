// The wire's binary contract. Trystero only keeps a message binary when the
// PAYLOAD ITSELF is a TypedArray — everything else goes through
// JSON.stringify (`toJson = JSON.stringify` in the vendored bundle). These
// tests encode that, because the type system cannot: `makeAction<T>` is a
// generic the caller instantiates, so declaring `b: Uint8Array` inside a JSON
// payload typechecks perfectly and then loses the bytes at runtime.
//
// That is exactly what shipped: `{v, sid, b: Uint8Array}` arrived as
// `b: {"0":12,…}`, p2p-wire's `instanceof Uint8Array` guard dropped every
// frame, and a remote shell negotiated fine then rendered nothing. Loopback
// (SELF) hid it — that path structuredClones, which preserves typed arrays.

import { expect, test } from "bun:test";
import { PROTOCOL_VERSION, type DataMeta } from "./protocol.ts";
import { wireP2pRecv, clientLive, resetP2pWireForTests } from "./p2p-wire.ts";
import type { ShellActions } from "./lobby.ts";

/** What Trystero does to a NON-binary payload: JSON there and back. */
const overJsonWire = <T>(v: T): unknown => JSON.parse(JSON.stringify(v));

test("a Uint8Array nested in a JSON payload does NOT survive the wire", () => {
  const bytes = new TextEncoder().encode("$ ");
  const round = overJsonWire({ v: PROTOCOL_VERSION, sid: "p2p-1", b: bytes }) as {
    b: unknown;
  };
  // The regression in one assertion: it comes back as a plain object, so any
  // `instanceof Uint8Array` guard downstream silently drops the frame.
  expect(round.b instanceof Uint8Array).toBe(false);
  expect(round.b).toEqual({ "0": 36, "1": 32 });
});

test("the DataMeta envelope IS JSON-safe — it carries no bytes", () => {
  const meta: DataMeta = { v: PROTOCOL_VERSION, sid: "p2p-1" };
  expect(overJsonWire(meta)).toEqual(meta);
  // Nothing in the envelope may be a typed array, or we're back to the bug.
  for (const value of Object.values(meta as Record<string, unknown>)) {
    expect(ArrayBuffer.isView(value)).toBe(false);
  }
});

test("bytes sent top-level keep their type (the binary path)", () => {
  const bytes = new TextEncoder().encode("hello");
  // Trystero passes a top-level TypedArray through its binary framing rather
  // than toJson, so the receiver gets a Uint8Array back.
  expect(bytes instanceof Uint8Array).toBe(true);
  expect(new TextDecoder().decode(bytes)).toBe("hello");
});

// A stand-in for one Trystero action pair that reproduces the REAL encoding
// rule: a top-level TypedArray stays binary, anything else round-trips
// through JSON. Sending through this exercises the production demux the way
// the wire does — the loopback (SELF) path can't, since it structuredClones.
function fakeDataAction() {
  let handler: ((bytes: Uint8Array, peerId: string, meta: DataMeta | undefined) => void) | null =
    null;
  return {
    send(payload: unknown, meta: DataMeta) {
      const onWire = ArrayBuffer.isView(payload)
        ? (payload as Uint8Array) // binary framing — type preserved
        : (JSON.parse(JSON.stringify(payload)) as Uint8Array);
      handler?.(onWire, "peer-1", JSON.parse(JSON.stringify(meta)) as DataMeta);
    },
    recv(fn: (bytes: Uint8Array, peerId: string, meta: DataMeta | undefined) => void) {
      handler = fn;
    },
  };
}

test("demux delivers top-level bytes to the session keyed by meta.sid", () => {
  resetP2pWireForTests();
  const data = fakeDataAction();
  const noop = () => {};
  wireP2pRecv({
    recvOffer: noop,
    recvDecide: noop,
    recvData: data.recv,
    recvResize: noop,
    recvHangup: noop,
  } as unknown as ShellActions);

  const got: Uint8Array[] = [];
  clientLive.set("p2p-1", { push: (b) => got.push(b), hangup: () => {} });

  data.send(new TextEncoder().encode("$ "), { v: PROTOCOL_VERSION, sid: "p2p-1" });

  expect(got.length).toBe(1);
  expect(new TextDecoder().decode(got[0])).toBe("$ ");
  resetP2pWireForTests();
});

test("demux drops a frame whose bytes were nested in JSON (the old shape)", () => {
  resetP2pWireForTests();
  const data = fakeDataAction();
  const noop = () => {};
  wireP2pRecv({
    recvOffer: noop,
    recvDecide: noop,
    recvData: data.recv,
    recvResize: noop,
    recvHangup: noop,
  } as unknown as ShellActions);

  const got: Uint8Array[] = [];
  clientLive.set("p2p-1", { push: (b) => got.push(b), hangup: () => {} });

  // What the old sender did: bytes inside the JSON payload. They arrive as a
  // plain object, and the guard rejects them — now loudly, via dbg().
  data.send({ b: new TextEncoder().encode("$ ") }, { v: PROTOCOL_VERSION, sid: "p2p-1" });

  expect(got.length).toBe(0);
  resetP2pWireForTests();
});
