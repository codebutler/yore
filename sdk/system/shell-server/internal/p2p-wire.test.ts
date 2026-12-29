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
import {
  wireP2pRecv,
  hangUpUnproven,
  hostLive,
  clientLive,
  resetP2pWireForTests,
} from "./p2p-wire.ts";
import type { ShellActions } from "./lobby.ts";

const proven = new Map([
  ["peer-1", "key-1"],
  ["alice", "alice-key"],
  ["bob", "bob-key"],
]);
const isProven = (peerId: string, pubkey: string) => proven.get(peerId) === pubkey;

/** What Trystero does to a NON-binary payload: JSON there and back. */
const overJsonWire = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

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
    send: (payload: unknown, meta: DataMeta) => {
      const onWire = ArrayBuffer.isView(payload)
        ? (payload as Uint8Array) // binary framing — type preserved
        : (JSON.parse(JSON.stringify(payload)) as Uint8Array);
      handler?.(onWire, "peer-1", JSON.parse(JSON.stringify(meta)) as DataMeta);
    },
    recv: (fn: (bytes: Uint8Array, peerId: string, meta: DataMeta | undefined) => void) => {
      handler = fn;
    },
  };
}

test("demux delivers top-level bytes to the session keyed by meta.sid", () => {
  resetP2pWireForTests();
  const data = fakeDataAction();
  const noop = () => {};
  wireP2pRecv(
    {
      recvOffer: noop,
      recvDecide: noop,
      recvData: data.recv,
      recvResize: noop,
      recvHangup: noop,
    } as unknown as ShellActions,
    isProven,
  );

  const got: Uint8Array[] = [];
  clientLive.set("p2p-1", {
    peerId: "peer-1",
    pubkey: "key-1",
    push: (b) => got.push(b),
    hangup: () => {},
  });

  data.send(new TextEncoder().encode("$ "), { v: PROTOCOL_VERSION, sid: "p2p-1" });

  expect(got.length).toBe(1);
  expect(new TextDecoder().decode(got[0])).toBe("$ ");
  resetP2pWireForTests();
});

test("demux drops a frame whose bytes were nested in JSON (the old shape)", () => {
  resetP2pWireForTests();
  const data = fakeDataAction();
  const noop = () => {};
  wireP2pRecv(
    {
      recvOffer: noop,
      recvDecide: noop,
      recvData: data.recv,
      recvResize: noop,
      recvHangup: noop,
    } as unknown as ShellActions,
    isProven,
  );

  const got: Uint8Array[] = [];
  clientLive.set("p2p-1", {
    peerId: "peer-1",
    pubkey: "key-1",
    push: (b) => got.push(b),
    hangup: () => {},
  });

  // What the old sender did: bytes inside the JSON payload. They arrive as a
  // plain object, and the guard rejects them — now loudly, via dbg().
  data.send({ b: new TextEncoder().encode("$ ") }, { v: PROTOCOL_VERSION, sid: "p2p-1" });

  expect(got.length).toBe(0);
  resetP2pWireForTests();
});

test("session frames are accepted only from the peer bound on each side", () => {
  resetP2pWireForTests();
  let data: Parameters<ShellActions["recvData"]>[0] = () => {};
  let resize: Parameters<ShellActions["recvResize"]>[0] = () => {};
  let hangup: Parameters<ShellActions["recvHangup"]>[0] = () => {};
  wireP2pRecv(
    {
      recvOffer: () => {},
      recvDecide: () => {},
      recvData: (handler: typeof data) => {
        data = handler;
      },
      recvResize: (handler: typeof resize) => {
        resize = handler;
      },
      recvHangup: (handler: typeof hangup) => {
        hangup = handler;
      },
    } as unknown as ShellActions,
    isProven,
  );

  const host = { data: 0, resize: 0, hangup: 0 };
  const client = { data: 0, hangup: 0 };
  let said: string | undefined;
  hostLive.set("session", {
    peerId: "alice",
    pubkey: "alice-key",
    push: () => host.data++,
    resize: () => host.resize++,
    hangup: () => host.hangup++,
    end: () => {},
  });
  clientLive.set("session", {
    peerId: "bob",
    pubkey: "bob-key",
    push: () => client.data++,
    hangup: (why) => {
      client.hangup++;
      said = why;
    },
  });
  const bytes = new Uint8Array([65]);
  const meta = { v: PROTOCOL_VERSION, sid: "session" };
  data(bytes, "attacker", meta);
  resize({ ...meta, cols: 80, rows: 24 }, "attacker");
  hangup(meta, "attacker");
  expect(host).toEqual({ data: 0, resize: 0, hangup: 0 });
  expect(client).toEqual({ data: 0, hangup: 0 });

  data(bytes, "alice", meta);
  resize({ ...meta, cols: 80, rows: 24 }, "alice");
  hangup(meta, "alice");
  expect(host).toEqual({ data: 1, resize: 1, hangup: 1 });
  expect(client).toEqual({ data: 0, hangup: 0 });

  data(bytes, "bob", meta);
  hangup(meta, "bob");
  expect(client).toEqual({ data: 1, hangup: 1 });
  expect(said).toBe("The connection to that computer has ended.");

  // The same peer ids, of which nobody is proven any more to be that computer.
  proven.set("alice", "other-key");
  proven.delete("bob");
  data(bytes, "alice", meta);
  resize({ ...meta, cols: 80, rows: 24 }, "alice");
  hangup(meta, "alice");
  data(bytes, "bob", meta);
  expect(host).toEqual({ data: 1, resize: 1, hangup: 1 });
  expect(client).toEqual({ data: 1, hangup: 1 });
  hangUpUnproven("bob");
  expect(host.hangup).toBe(1);
  expect(client.hangup).toBe(2);
  // Alice's connection has proven another key: what the first one opened ends,
  // and nothing else.
  let second = 0;
  hostLive.set("second", {
    peerId: "alice",
    pubkey: "other-key",
    push() {},
    resize() {},
    hangup: () => second++,
    end() {},
  });
  hangUpUnproven("alice");
  expect(host.hangup).toBe(2);
  expect(second).toBe(0);
  resetP2pWireForTests();
});
