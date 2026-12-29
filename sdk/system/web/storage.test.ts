import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  bindServiceStorageHost,
  type ServiceStorageTransaction,
} from "../../platform/service-storage-host.ts";
import { kvGet, kvKeep, kvSet, kvSnapshot, kvVersions } from "./storage.ts";

let release = () => {};
beforeEach(() => {
  const stores = new Map<string, Map<string, unknown>>();
  const rows = (store: string) => {
    const found = stores.get(store) ?? new Map<string, unknown>();
    stores.set(store, found);
    return found;
  };
  const tx: ServiceStorageTransaction = {
    get: (store, key) => Promise.resolve(rows(store).get(key) ?? null),
    put: (store, key, value) => {
      rows(store).set(key, value);
      return Promise.resolve();
    },
    delete: (store, key) => {
      rows(store).delete(key);
      return Promise.resolve();
    },
    clear: (store) => {
      rows(store).clear();
      return Promise.resolve();
    },
    entries: (store) => Promise.resolve([...rows(store)]),
  };
  release = bindServiceStorageHost({
    transaction: (_database, _stores, _mode, operation) => operation(tx),
  });
});
afterEach(() => {
  release();
});

const text = (length: number, letter = "x") => letter.repeat(length);
const kept = async (key: string) =>
  (await kvVersions(key)).map(({ value }) => String(value).slice(0, 1));

test("the values a page replaced are kept, and make room when the store is full", async () => {
  for (const letter of "abcd") await kvKeep([["book", text(300_000, letter)]]);
  // d, and of the old ones those that fit beside it.
  expect(await kept("book")).toEqual(["c", "b"]);
  await kvKeep([["other", text(500_000)]]);
  expect(await kept("book")).toEqual([]);
  expect(Object.keys(await kvSnapshot())).toEqual(["book", "other"]);
});

test("a full store takes no more, of one page all or nothing, and may shrink", async () => {
  await kvSet("big", text(1_200_000));
  const more = kvKeep([
    ["a", 1],
    ["b", 2],
  ]);
  expect(await more.catch(String)).toBe("Error: The site's store is full");
  expect(Object.keys(await kvSnapshot())).toEqual(["big"]);
  await kvKeep([["big", text(1_100_000)]]);
  await kvKeep([["big", "small"]]);
  await kvKeep([["a", 1]]);
  expect([await kvGet("big"), await kvGet("a")]).toEqual(["small", 1]);
});
