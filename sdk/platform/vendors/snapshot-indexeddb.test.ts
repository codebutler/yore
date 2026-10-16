import { expect, test } from "bun:test";
import { createSnapshotIndexedDB, type SnapshotRecord } from "./snapshot-indexeddb.ts";

// Drives the database the way ClassiCube's IDBFS glue does.
async function openDb(idb: ReturnType<typeof createSnapshotIndexedDB>) {
  const request = idb.open("/classicube", 21);
  await new Promise<void>((resolve) => {
    request.onupgradeneeded = () => {
      const db = request.result!;
      const store = db.createObjectStore("FILE_DATA");
      if (!store.indexNames.contains("timestamp"))
        store.createIndex("timestamp", "timestamp", { unique: false });
    };
    request.onsuccess = () => resolve();
  });
  return request.result!;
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
      if (!at) return resolve();
      keys.push(at.primaryKey);
      at.continue();
    };
  });
  expect(keys).toEqual(["/classicube/a.txt", "/classicube/b.cw"]);

  const get = store.get("/classicube/b.cw");
  await new Promise<void>((resolve) => (get.onsuccess = () => resolve()));
  expect([...get.result!.contents!]).toEqual([2]);

  const entry = { timestamp: new Date(3), mode: 33206, contents: new Uint8Array([9]) };
  const put = db.transaction("FILE_DATA").objectStore("FILE_DATA").put(entry, "/classicube/c");
  await new Promise<void>((resolve) => (put.onsuccess = () => resolve()));
  expect(changes).toEqual([["/classicube/c", entry]]);
  expect(() => db.transaction(["OTHER"])).toThrow(/missing store/);
});

test("a transaction completes once no request is pending, as IDBFS's restore waits for", async () => {
  const records = new Map<string, SnapshotRecord>([
    ["/data/saves/mGBA", { timestamp: new Date(1), mode: 16877 }],
  ]);
  const idb = createSnapshotIndexedDB({ records, onChange: () => {} });
  const db = await openDb(idb);
  const order: string[] = [];
  const tx = db.transaction(["FILE_DATA"], "readwrite");
  const done = new Promise<void>((resolve) => {
    tx.oncomplete = () => {
      order.push("complete");
      resolve();
    };
  });
  const store = tx.objectStore("FILE_DATA");
  const get = store.get("/data/saves/mGBA");
  get.onsuccess = () => {
    order.push("get");
    // A request made from a success handler keeps the transaction open.
    const put = store.put({ timestamp: new Date(2), mode: 33206 }, "/data/saves/mGBA/x.srm");
    put.onsuccess = () => order.push("put");
  };
  await done;
  expect(order).toEqual(["get", "put", "complete"]);

  const empty = db.transaction("FILE_DATA");
  await new Promise<void>((resolve) => (empty.oncomplete = () => resolve()));
});
