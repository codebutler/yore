import { promiseFrom } from "../../../../../sdk/std/promise.ts";
import { createSqliteRecordStore } from "../../../record-store-core.ts";
import type { SqliteFileHost } from "../../../../../sdk/system/files/internal/backends/sqlite-host.ts";

function expect(value: boolean, message: string): void {
  if (!value) throw new Error(message);
}

export async function exerciseRecords(host: SqliteFileHost, root: string, readOnly: boolean) {
  const strings = createSqliteRecordStore<string>({
    host,
    path: root + "/strings.sqlite3",
    table: "records",
    scope: ["namespace"],
    valueType: "TEXT",
    encoding: "probe-text-v1",
    name: "Record probe",
    encode: (value) => value,
    decode: (value) => {
      if (typeof value !== "string") throw new TypeError("Expected text record");
      return value;
    },
  });
  try {
    const bytes = createSqliteRecordStore<Uint8Array>({
      host,
      path: root + "/bytes.sqlite3",
      table: "records",
      valueType: "BLOB",
      encoding: "probe-bytes-v1",
      name: "Byte record probe",
      encode: (value) => value,
      decode: (value) => {
        if (!(value instanceof Uint8Array)) throw new TypeError("Expected byte record");
        return value;
      },
    });
    try {
      if (!readOnly) {
        strings.transaction("readwrite", (tx) => {
          tx.put(["a"], "key", "before\u0000雪");
          tx.put(["b"], "key", "separate");
        });
        const failed = strings
          .transactionAsync("readwrite", async (tx) => {
            tx.put(["a"], "key", "must roll back");
            await Promise.resolve();
            throw new Error("abort probe transaction");
          })
          .then(
            () => {
              throw new Error("Failed transaction committed");
            },
            (error: unknown) => {
              expect(
                error instanceof Error && error.message === "abort probe transaction",
                "Wrong rollback error",
              );
            },
          );
        const next = strings.transactionAsync("readwrite", (tx) => {
          return promiseFrom(() => {
            expect(tx.get(["a"], "key") === "before\u0000雪", "Rollback leaked");
            tx.put(["a"], "key", "after\u0000雪");
          });
        });
        await Promise.all([failed, next]);
        const source = new Uint8Array([99, 4, 0, 255, 99]);
        bytes.transaction("readwrite", (tx) => {
          tx.put([], "key", source.subarray(1, 4));
        });
        source.fill(8);
      }
      strings.transaction("readonly", (tx) => {
        expect(tx.get(["a"], "key") === "after\u0000雪", "Persisted text changed");
        expect(tx.get(["b"], "key") === "separate", "Scope isolation changed");
        const entries = tx.entries(["a"]);
        expect(entries.length === 1 && entries[0]?.[0] === "key", "Record enumeration changed");
      });
      bytes.transaction("readonly", (tx) => {
        const value = tx.get([], "key");
        expect(
          value !== null &&
            value.length === 3 &&
            value[0] === 4 &&
            value[1] === 0 &&
            value[2] === 255,
          "Persisted bytes changed",
        );
      });
    } finally {
      await bytes.disposeAsync();
    }
  } finally {
    await strings.disposeAsync();
  }
  console.log(
    readOnly
      ? "records reopen: scoped text and byte views preserved"
      : "records write: real transactions, rollback and queued writes passed",
  );
}
