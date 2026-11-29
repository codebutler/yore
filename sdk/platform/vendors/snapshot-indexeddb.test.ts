import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { createSnapshotIndexedDB, type SnapshotRecord } from "./snapshot-indexeddb.ts";

// Drives the database the way ClassiCube's IDBFS glue does.
async function openDb(idb: ReturnType<typeof createSnapshotIndexedDB>) {
  const request = idb.open("/classicube", 21);
  await new Promise<void>((resolve) => {
    request.onupgradeneeded = () => {
      const db = requireFixture(
        request.result,
        "snapshot-indexeddb.test.ts:9: expected request.result",
      );
      const store = db.createObjectStore("FILE_DATA");
      if (!store.indexNames.contains("timestamp"))
        store.createIndex("timestamp", "timestamp", { unique: false });
    };
    request.onsuccess = () => {
      resolve();
    };
  });
  return requireFixture(request.result, "snapshot-indexeddb.test.ts:16: expected request.result");
}

test("IDBFS reads its snapshot through the key cursor and writes through onChange", async () => {
  const records = new Map<string, SnapshotRecord>([
    ["/classicube/b.cw", { timestamp: new Date(2), mode: 33206, contents: new Uint8Array([2]) }],
    ["/classicube/a.txt", { timestamp: 1, mode: 33206, contents: new Uint8Array([1]) }],
  ]);
  const changes: [string, SnapshotRecord | null][] = [];
  const idb = createSnapshotIndexedDB({ records, onChange: (k, r) => changes.push([k, r]) });
  const db = await openDb(idb);
  const store = db.transaction(["FILE_DATA"]).objectStore("FILE_DATA");

  const keys: string[] = [];
  await new Promise<void>((resolve) => {
    const cursor = store.index("timestamp").openKeyCursor();
    cursor.onsuccess = () => {
      const at = cursor.result as { primaryKey: string; continue(): void } | null;
      if (!at) {
        resolve();
        return;
      }
      keys.push(at.primaryKey);
      at.continue();
    };
  });
  expect(keys).toEqual(["/classicube/a.txt", "/classicube/b.cw"]);

  const get = store.get("/classicube/b.cw");
  await new Promise<void>(
    (resolve) =>
      (get.onsuccess = () => {
        resolve();
      }),
  );
  expect([
    ...requireFixture(
      requireFixture(get.result, "snapshot-indexeddb.test.ts:43: expected get.result").contents,
      "snapshot-indexeddb.test.ts:43: expected get.result!.contents",
    ),
  ]).toEqual([2]);

  const entry = { timestamp: new Date(3), mode: 33206, contents: new Uint8Array([9]) };
  const put = db.transaction("FILE_DATA").objectStore("FILE_DATA").put(entry, "/classicube/c");
  await new Promise<void>(
    (resolve) =>
      (put.onsuccess = () => {
        resolve();
      }),
  );
  expect(changes).toEqual([["/classicube/c", entry]]);
  expect(() => db.transaction(["OTHER"])).toThrow(/missing store/);
});

test("a transaction completes after its requests and their follow-ups, as IDBFS waits for", async () => {
  const changes: string[] = [];
  const idb = createSnapshotIndexedDB({
    records: new Map([
      ["/saves/a", { timestamp: new Date(1), mode: 0o100666, contents: new Uint8Array([1]) }],
    ]),
    onChange: (key) => changes.push(key),
  });
  const db = await openDb(idb);
  const order: string[] = [];
  await new Promise<void>((resolve) => {
    const tx = db.transaction(["FILE_DATA"]);
    const store = tx.objectStore("FILE_DATA");
    tx.oncomplete = () => {
      order.push("complete");
      resolve();
    };
    // A get whose handler makes a put: the transaction waits for both.
    store.get("/saves/a").onsuccess = () => {
      order.push("get");
      store.put({ timestamp: new Date(2), mode: 0o40755 }, "/saves/dir").onsuccess = () =>
        order.push("put");
    };
  });
  expect(order).toEqual(["get", "put", "complete"]);
  expect(changes).toEqual(["/saves/dir"]);

  // A cursor delivers every record, then null, before the transaction completes.
  const keys: string[] = [];
  await new Promise<void>((resolve) => {
    const tx = db.transaction(["FILE_DATA"]);
    const cursor = tx.objectStore("FILE_DATA").index("timestamp").openKeyCursor();
    cursor.onsuccess = () => {
      const at = cursor.result as { primaryKey: string; continue(): void } | null;
      if (at) {
        keys.push(at.primaryKey);
        at.continue();
      } else keys.push("end");
    };
    tx.oncomplete = () => {
      resolve();
    };
  });
  expect(keys).toEqual(["/saves/a", "/saves/dir", "end"]);
});
