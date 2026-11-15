import { resolve } from "node:path";
import { createNativeStoragePolicy } from "../../../sdk/platform/native/storage.ts";
import type {
  RecordMode,
  RecordStore,
  RecordTransaction,
} from "../../../sdk/platform/native/record-store-contract.ts";

declare function yprefOpen(path: string): bigint;
declare function yprefClose(handle: bigint): number;
declare function yprefErrorLength(): number;
declare function yprefErrorCopy(out: Uint8Array): void;
declare function yprefBegin(handle: bigint, write: number): number;
declare function yprefCommit(handle: bigint): number;
declare function yprefRollback(handle: bigint): number;
declare function yprefPut(handle: bigint, key: string, value: string): number;
declare function yprefDelete(handle: bigint, key: string): number;
declare function yprefClear(handle: bigint): number;
declare function yprefGet(
  handle: bigint,
  key: string,
  row: (key: string, value: string) => void,
): number;
declare function yprefEntries(handle: bigint, row: (key: string, value: string) => void): number;

function failure(): Error {
  const bytes = new Uint8Array(yprefErrorLength());
  yprefErrorCopy(bytes);
  return new Error(new TextDecoder().decode(bytes));
}
function check(code: number): void {
  if (code === -2) throw new TypeError(failure().message);
  if (code < 0) throw failure();
}

/** Own one SQLite connection. The synchronous contract matches the Bun record
 * store: callbacks cannot escape a transaction and failed work rolls back. */
export function createScriptcPreferenceRecords(path: string): RecordStore<string> {
  const handle = yprefOpen(path);
  if (handle === 0n) throw failure();
  let disposed = false;
  let active = false;
  return {
    transaction(
      mode: RecordMode,
      operation: (records: RecordTransaction<string>) => unknown,
    ): void {
      if (disposed) throw new Error("Native storage disposed");
      if (active) throw new Error("Record transaction already active");
      check(yprefBegin(handle, mode === "readwrite" ? 1 : 0));
      active = true;
      let admitting = true;
      function access(scope: readonly string[], write = false) {
        if (!admitting) throw new Error("Record transaction has ended");
        if (scope.length !== 0) throw new TypeError("Invalid record scope");
        if (write && mode !== "readwrite") throw new TypeError("Record transaction is readonly");
      }
      const records: RecordTransaction<string> = {
        get(scope, key) {
          access(scope);
          let result: string | null = null;
          check(
            yprefGet(handle, key, (_key, value) => {
              result = value;
            }),
          );
          return result;
        },
        put(scope, key, value) {
          access(scope, true);
          check(yprefPut(handle, key, value));
        },
        delete(scope, key) {
          access(scope, true);
          check(yprefDelete(handle, key));
        },
        clear(scope) {
          access(scope, true);
          check(yprefClear(handle));
        },
        entries(scope) {
          access(scope);
          const result: Array<[string, string]> = [];
          check(
            yprefEntries(handle, (key, value) => {
              result.push([key, value]);
            }),
          );
          return result;
        },
      };
      try {
        const result = operation(records);
        if (result instanceof Promise)
          throw new TypeError("Use transactionAsync for async operations");
        admitting = false;
        active = false;
        check(yprefCommit(handle));
      } catch (error) {
        admitting = false;
        active = false;
        if (yprefRollback(handle) < 0)
          throw new AggregateError([error, failure()], "Record transaction and rollback failed");
        throw error;
      }
    },
    dispose() {
      if (disposed) return;
      if (active) throw new Error("Record transactions still active");
      check(yprefClose(handle));
      disposed = true;
    },
  };
}

/** Real persistent preferences, with the same filename/schema as the Bun host. */
export function createScriptcStorage(directory: string) {
  return createNativeStoragePolicy(
    createScriptcPreferenceRecords(resolve(directory, "yore-preferences.sqlite3")),
  );
}
