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
  for (const kind of ["hello", "manGet", "manPut", "need", "chunk", "chg", "ack"] as const) {
    for (const malformed of [null, undefined, "message", [], { shareId: "room" }]) {
      expect(wirePayload(kind, malformed)).toBeUndefined();
    }
  }
});
