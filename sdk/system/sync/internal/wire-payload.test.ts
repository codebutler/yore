import { expect, test } from "bun:test";
import { wirePayload } from "./wire-payload.ts";

test("wire validation preserves signed objects and rejects malformed nested values", () => {
  const hello = {
    v: 2,
    shareId: "room",
    pubkey: "pubkey",
    hostname: "host",
    vectorClock: { peer: 2 },
    ts: 1,
    sig: "signature",
    extension: "signed too",
  };
  expect(wirePayload("hello", hello)).toBe(hello);
  expect(wirePayload("hello", { ...hello, vectorClock: { peer: "2" } })).toBeUndefined();
  const entry = {
    path: "file",
    type: "file",
    size: 3,
    mtime: 1,
    hash: "hash",
    peer: "peer",
    seq: 1,
  };
  const manifest = { v: 2, shareId: "room", reqId: "request", entries: [entry] };
  expect(wirePayload("manPut", manifest)).toBe(manifest);
  expect(wirePayload("manPut", { ...manifest, entries: [null] })).toBeUndefined();
  expect(
    wirePayload("manPut", { ...manifest, entries: [{ ...entry, deleted: "false" }] }),
  ).toBeUndefined();
  expect(
    wirePayload("manPut", { ...manifest, entries: [{ ...entry, deleted: true, deletedAt: 1234 }] }),
  ).toBeDefined();
  expect(
    wirePayload("manPut", {
      ...manifest,
      entries: [{ ...entry, deleted: true, deletedAt: "1234" }],
    }),
  ).toBeUndefined();
  const versioned = { ...manifest, entries: [{ ...entry, rev: 3, past: ["older", "-older"] }] };
  expect(wirePayload("manPut", versioned)).toBe(versioned);
  for (const wrong of [{ rev: -1 }, { rev: "3" }, { past: "older" }, { past: [1] }])
    expect(
      wirePayload("manPut", { ...manifest, entries: [{ ...entry, ...wrong }] }),
    ).toBeUndefined();
  const need = { v: 2, shareId: "room", reqId: "r1", path: "a.bin", hash: "abc" };
  expect(wirePayload("need", need)).toBe(need);
  expect(wirePayload("need", { ...need, offset: 65536 })).toBeDefined();
  expect(wirePayload("need", { ...need, offset: -1 })).toBeUndefined();
  expect(wirePayload("need", { ...need, offset: 1.5 })).toBeUndefined();
  expect(wirePayload("need", { ...need, offset: "65536" })).toBeUndefined();
  for (const kind of [
    "hello",
    "manGet",
    "manPut",
    "need",
    "chunk",
    "chg",
    "ack",
    "devHello",
    "pairReq",
    "pairPut",
  ] as const) {
    for (const malformed of [null, undefined, "message", [], { shareId: "room" }]) {
      expect(wirePayload(kind, malformed)).toBeUndefined();
    }
  }
});

test("wire validation accepts Phase 4 role, writeSig, blobRef, and device roster payloads", () => {
  expect(
    wirePayload("hello", {
      v: 2,
      shareId: "room",
      pubkey: "pk",
      hostname: "Studio",
      vectorClock: {},
      ts: 1,
      sig: "sig",
      deviceId: "dev-1",
      role: "read-only",
      writeSig: "wsig",
    }),
  ).toBeDefined();
  expect(
    wirePayload("hello", {
      v: 2,
      shareId: "room",
      pubkey: "pk",
      hostname: "Studio",
      vectorClock: {},
      ts: 1,
      sig: "sig",
      role: "admin",
    }),
  ).toBeUndefined();

  const blobEntry = {
    path: "a.bin",
    type: "file",
    size: 10,
    mtime: 1,
    hash: "h",
    peer: "p",
    seq: 1,
    blobRef: { url: "https://blossom.test/abc", cipherHash: "abc", size: 42 },
  };
  expect(
    wirePayload("manPut", { v: 2, shareId: "room", reqId: "r1", entries: [blobEntry] }),
  ).toBeDefined();
  expect(
    wirePayload("manPut", {
      v: 2,
      shareId: "room",
      reqId: "r1",
      entries: [{ ...blobEntry, blobRef: { url: "", cipherHash: "abc", size: 42 } }],
    }),
  ).toBeUndefined();

  const devHello = {
    v: 2,
    pubkey: "pk",
    deviceId: "dev-1",
    hostname: "Studio",
    shares: [{ roomId: "rm1", name: "Docs", role: "read-write" }],
    ts: 1,
    sig: "sig",
  };
  expect(wirePayload("devHello", devHello)).toBe(devHello);
  expect(
    wirePayload("devHello", {
      ...devHello,
      shares: [{ roomId: "rm1", name: "Docs", role: "owner" }],
    }),
  ).toBeUndefined();

  const pairReq = {
    v: 2,
    reqId: "req1",
    pubkey: "pk",
    deviceId: "dev-2",
    targetDeviceId: "dev-1",
    roomId: "rm1",
    ts: 1,
    sig: "sig",
  };
  expect(wirePayload("pairReq", pairReq)).toBe(pairReq);

  const pairPut = {
    v: 2,
    reqId: "req1",
    pubkey: "pk",
    deviceId: "dev-1",
    roomId: "rm1",
    name: "Docs",
    inviteUrl: "sync:join?s=a&k=b",
    ts: 1,
    sig: "sig",
  };
  expect(wirePayload("pairPut", pairPut)).toBe(pairPut);
});
