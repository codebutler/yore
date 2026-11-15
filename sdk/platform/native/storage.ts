import type { KeyValueStorage, StorageHost, StorageChange } from "../storage-host.ts";
import type { RecordStore } from "./record-store-contract.ts";

/** Native storage policy shared by Bun and statically compiled hosts. The
 * supplied owner provides the persistent text records; session values remain
 * private to this host. Notifications follow successful transaction commits. */
export function createNativeStoragePolicy(
  records: RecordStore<string>,
): StorageHost & { dispose(): void } {
  const listeners = new Set<(change: StorageChange) => void>();
  const sessionValues = new Map<string, string>();
  let disposed = false;
  function live() {
    if (disposed) throw new Error("Native storage disposed");
  }
  function changed(key: string | null) {
    for (const listener of listeners) listener({ key, origin: "local" });
  }
  const local: KeyValueStorage = {
    entries(prefix = "") {
      let result: Array<[string, string]> = [];
      records.transaction("readonly", (tx) => {
        result = tx.entries([]).filter(([key]) => key.startsWith(prefix));
      });
      return result;
    },
    get(key: unknown) {
      let result: string | null = null;
      records.transaction("readonly", (tx) => {
        result = tx.get([], String(key));
      });
      return result;
    },
    set(key: unknown, value: unknown) {
      const stringKey = String(key);
      const stringValue = String(value);
      let mutated = false;
      records.transaction("readwrite", (tx) => {
        if (tx.get([], stringKey) === stringValue) return;
        tx.put([], stringKey, stringValue);
        mutated = true;
      });
      const wasMutated = () => mutated;
      if (wasMutated()) changed(stringKey);
    },
    delete(key: unknown) {
      const stringKey = String(key);
      let mutated = false;
      records.transaction("readwrite", (tx) => {
        if (tx.get([], stringKey) === null) return;
        tx.delete([], stringKey);
        mutated = true;
      });
      const wasMutated = () => mutated;
      if (wasMutated()) changed(stringKey);
    },
    clear() {
      let mutated = false;
      records.transaction("readwrite", (tx) => {
        if (!tx.entries([]).length) return;
        tx.clear([]);
        mutated = true;
      });
      const wasMutated = () => mutated;
      if (wasMutated()) changed(null);
    },
  };
  const session: KeyValueStorage = {
    entries(prefix = "") {
      live();
      return [...sessionValues].filter(([key]) => key.startsWith(prefix));
    },
    get(key: unknown) {
      live();
      return sessionValues.get(String(key)) ?? null;
    },
    set(key: unknown, value: unknown) {
      live();
      sessionValues.set(String(key), String(value));
    },
    delete(key: unknown) {
      live();
      sessionValues.delete(String(key));
    },
    clear() {
      live();
      sessionValues.clear();
    },
  };
  return {
    local,
    session,
    onLocalChange(listener) {
      live();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      sessionValues.clear();
      records.dispose();
    },
  };
}
