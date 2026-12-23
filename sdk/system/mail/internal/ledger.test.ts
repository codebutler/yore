import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../../../platform/storage-host.ts";
import {
  draftKind,
  filedLetter,
  forgetDraftKind,
  forgetLetter,
  recordDraftKind,
  recordLetter,
} from "./ledger.ts";

const map = new Map<string, string>();
const local: KeyValueStorage = {
  get: (key) => map.get(key) ?? null,
  set: (key, value) => {
    map.set(key, value);
  },
  delete: (key) => {
    map.delete(key);
  },
  clear: () => {
    map.clear();
  },
  entries: () => [...map],
};
let release: (() => void) | undefined;
beforeAll(() => {
  release = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
});
afterAll(() => {
  release?.();
});

test("the service remembers the letters it filed, and forgets removed ones", () => {
  expect(filedLetter("ledger-1")).toBe(null);
  recordLetter("ledger-1", "received", "abc");
  expect(filedLetter("ledger-1")).toEqual({ role: "received", signature: "abc" });
  forgetLetter("ledger-1");
  expect(filedLetter("ledger-1")).toBe(null);
});

test("a draft's kind is the one the service saved it with, with its digest", () => {
  expect(draftKind("ledger-d")).toBe(null);
  recordDraftKind("ledger-d", "atlas-directions", "d1");
  expect(draftKind("ledger-d")).toEqual({ kind: "atlas-directions", digest: "d1" });
  recordDraftKind("ledger-d", null);
  expect(draftKind("ledger-d")).toBe(null);
  recordDraftKind("ledger-d", "atlas-directions", "d2");
  forgetDraftKind("ledger-d");
  expect(draftKind("ledger-d")).toBe(null);
});

test("letters recorded in the one former key are known until they go", () => {
  map.set(
    "yore.mail.ledger",
    JSON.stringify({
      a: { role: "sent", signature: "s1" },
      b: { role: "received", signature: "s2" },
      c: { role: "stolen", signature: "s3" },
    }),
  );
  expect(filedLetter("a")).toEqual({ role: "sent", signature: "s1" });
  expect(filedLetter("c")).toBe(null);
  expect(filedLetter("toString")).toBe(null);
  recordLetter("b", "received", "s4");
  expect(filedLetter("b")).toEqual({ role: "received", signature: "s4" });
  forgetLetter("b");
  expect(filedLetter("b")).toBe(null);
  expect(filedLetter("a")).toEqual({ role: "sent", signature: "s1" });
});
