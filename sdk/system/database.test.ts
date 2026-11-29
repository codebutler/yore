import { afterEach, beforeEach, expect, test } from "bun:test";
import { bindServiceStorageHost } from "../platform/service-storage-host.ts";
import { createTestServiceStorage } from "../platform/service-storage-test-fixture.ts";
import { orderedKey, orderedKeyPrefix, programDatabase } from "./database.ts";

let release = () => {};
beforeEach(() => {
  release = bindServiceStorageHost(createTestServiceStorage());
});
afterEach(() => {
  release();
});

test("a program database keeps rows per store and reads them back in key order", async () => {
  const db = programDatabase("beacon");
  await db.put("seen", "b", { id: "b", ts: 2 });
  await db.put("seen", "a", { id: "a", ts: 1 });
  await db.put("mine", "a", { id: "a", ts: 9 });
  expect(await db.get("seen", "a")).toEqual({ id: "a", ts: 1 });
  expect(await db.get("seen", "missing")).toBeNull();
  expect((await db.entries("seen")).map(([key]) => key)).toEqual(["a", "b"]);
  await db.delete("seen", "a");
  expect((await db.entries("seen")).map(([key]) => key)).toEqual(["b"]);
  expect((await db.entries("mine")).length).toBe(1);
});

test("a transaction commits together, or not at all", async () => {
  const db = programDatabase("chirp");
  {
    expect(
      db.transaction(["mine", "seen"], "readwrite", async (tx) => {
        await tx.put("mine", "x", 1);
        await tx.put("seen", "x", 1);
        throw new Error("abandon");
      }),
    ).rejects.toThrow("abandon");
    await Promise.resolve();
  }
  expect(await db.get("mine", "x")).toBeNull();
  expect(await db.get("seen", "x")).toBeNull();
});

test("a store the database does not declare is refused by name", async () => {
  const db = programDatabase("wire");
  // @ts-expect-error -- "seen" is not one of wire's stores
  {
    expect(db.get("seen", "k")).rejects.toThrow("wire has no store seen");
    await Promise.resolve();
  }
});

test("ordered keys sort as their parts do, and a prefix scan selects one leading part", async () => {
  const keys = [
    orderedKey("room:a", 20),
    orderedKey("room:a", 3),
    orderedKey("room:b", 1),
    orderedKey("room:a", 100),
  ].sort();
  expect(keys).toEqual([
    orderedKey("room:a", 3),
    orderedKey("room:a", 20),
    orderedKey("room:a", 100),
    orderedKey("room:b", 1),
  ]);
  const db = programDatabase("chat");
  for (const key of keys) await db.put("messages", key, key);
  // "room:a" must not also match a longer scope such as "room:ab".
  await db.put("messages", orderedKey("room:ab", 1), "other");
  expect((await db.entries("messages", orderedKeyPrefix("room:a"))).map(([, v]) => v)).toEqual(
    keys.slice(0, 3),
  );
  expect(() => orderedKey("a\0b")).toThrow("NUL");
  expect(() => orderedKey(1.5)).toThrow("non-negative integer");
});
