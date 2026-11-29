import { promiseFrom } from "../../sdk/std/promise.ts";
import { expect, test } from "bun:test";
import { createRecordStore, type RecordTransaction } from "./record-store.ts";

function fixture() {
  return createRecordStore<string>({
    path: ":memory:",
    table: "records",
    scope: ["namespace"],
    valueType: "TEXT",
    name: "Test records",
    encode: (value) => value,
    decode: (value) => {
      if (typeof value !== "string") throw new TypeError("Expected text");
      return value;
    },
  });
}

test("synchronous records isolate scopes, roll back atomically, and retire transaction handles", () => {
  const store = fixture();
  let retained!: RecordTransaction<string>;
  try {
    store.transaction("readwrite", (tx) => {
      retained = tx;
      tx.put(["a"], "key", "before");
      tx.put(["b"], "key", "other");
    });
    expect(() => retained.get(["a"], "key")).toThrow("has ended");
    const failure = new Error("abort both scopes");
    expect(() =>
      store.transaction("readwrite", (tx) => {
        retained = tx;
        tx.put(["a"], "key", "after");
        tx.clear(["b"]);
        throw failure;
      }),
    ).toThrow(failure);
    expect(() => {
      retained.delete(["a"], "key");
    }).toThrow("has ended");
    store.transaction("readonly", (tx) => {
      expect(tx.entries(["a"])).toEqual([["key", "before"]]);
      expect(tx.get(["b"], "key")).toBe("other");
      expect(() => {
        tx.put(["a"], "key", "escaped");
      }).toThrow("readonly");
      expect(() => {
        tx.clear(["a"]);
      }).toThrow("readonly");
      expect(() => tx.get([], "key")).toThrow("scope");
      expect(() => {
        store.dispose();
      }).toThrow("active");
    });
    store.transaction("readwrite", (tx) => {
      tx.delete(["a"], "key");
    });
    expect(store.transaction("readonly", (tx) => tx.get(["a"], "key"))).toBeNull();
  } finally {
    store.dispose();
  }
  store.dispose();
  expect(() => {
    store.transaction("readonly", () => {});
  }).toThrow("disposed");
});

test("queued transactions survive rollback, serialize awaits, and drain before disposal", async () => {
  const store = fixture();
  let unblock!: () => void;
  const events: string[] = [];
  const first = store.transactionAsync("readwrite", async (tx) => {
    tx.put(["a"], "key", "rolled back");
    events.push("first");
    await new Promise<void>((resolve) => {
      unblock = resolve;
    });
    throw new Error("abort");
  });
  const rejected = first.catch((error: unknown) => {
    if (!(error instanceof Error)) throw error;
    expect(error.message).toBe("abort");
  });
  const second = store.transactionAsync("readwrite", (tx) => {
    return promiseFrom(() => {
      events.push("second");
      expect(tx.get(["a"], "key")).toBeNull();
      tx.put(["a"], "key", "committed");
    });
  });
  const third = store.transactionAsync("readonly", (tx) => {
    return promiseFrom(() => {
      events.push("third");
      expect(tx.get(["a"], "key")).toBe("committed");
    });
  });
  await Promise.resolve();
  expect(events).toEqual(["first"]);
  expect(() => {
    store.transaction("readonly", () => {});
  }).toThrow("queued");
  expect(() => {
    store.dispose();
  }).toThrow("active");
  const closing = store.disposeAsync().then(() => {
    events.push("closed");
  });
  {
    expect(store.transactionAsync("readonly", async () => {})).rejects.toThrow("disposed");
    await Promise.resolve();
  }
  unblock();
  await Promise.all([rejected, second, third, closing]);
  expect(events).toEqual(["first", "second", "third", "closed"]);
});
