import { expect, test } from "bun:test";
import { contentChanged, payloadSize } from "./versions-policy.ts";
import type { LedgerRecord } from "./version-ledger.ts";

test("content policy reads a ledger dictionary without requiring inode metadata", () => {
  const resource = new Blob([new Uint8Array([1, 2, 3])]);
  const forks = { rsrc: resource };
  const record: LedgerRecord = {
    id: "note",
    type: "note",
    modifiedAt: 1,
    body: "hello",
    forks,
    custom: { retained: true },
  };
  const keys = Object.keys(record);
  expect(payloadSize(record)).toBe(8);
  expect(contentChanged(record, { ...record, modifiedAt: 2, name: "renamed" })).toBe(false);
  expect(contentChanged(record, { ...record, body: "edited" })).toBe(true);
  expect(contentChanged(record, { ...record, forks: { rsrc: resource } })).toBe(true);
  expect(Object.keys(record)).toEqual(keys);
  expect(record.forks).toBe(forks);
  expect(record.custom).toEqual({ retained: true });
});

test("content policy retains multipart precedence and nullable input behavior", () => {
  const first = new Blob([new Uint8Array([1, 2])]);
  const second = new Blob([new Uint8Array([3, 4, 5, 6])]);
  const record: Readonly<Record<string, unknown>> = Object.freeze({
    blobs: [first, second],
    blob: new Blob(["ignored"]),
    body: "also ignored",
    forks: { rsrc: new Blob([new Uint8Array([7, 8, 9])]) },
  });
  expect(payloadSize(record)).toBe(9);
  expect(payloadSize(null)).toBe(0);
  expect(payloadSize(undefined)).toBe(0);
  expect(contentChanged(null, undefined)).toBe(false);
  expect(contentChanged(undefined, { body: "new" })).toBe(true);
});
