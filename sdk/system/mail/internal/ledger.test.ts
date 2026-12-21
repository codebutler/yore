import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../../../platform/storage-host.ts";
import { draftKind, filedLetter, forgetLetter, recordDraftKind, recordLetter } from "./ledger.ts";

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

test("a draft's kind is the one the service saved it with", () => {
  expect(draftKind("ledger-d")).toBe(null);
  recordDraftKind("ledger-d", "atlas-directions");
  expect(draftKind("ledger-d")).toBe("atlas-directions");
  recordDraftKind("ledger-d", null);
  expect(draftKind("ledger-d")).toBe(null);
});
