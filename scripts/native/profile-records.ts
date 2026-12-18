// A native profile's record databases: the services' records and the
// identity, each one SQLite file in the profile folder. The Bun desktop and
// the iOS desktop open them alike.
import { resolve } from "node:path";
import { serialize, deserialize } from "node:v8";
import { promiseFrom } from "../../sdk/std/promise.ts";
import {
  validateServiceStores,
  validateServiceRow,
  type ServiceDatabaseName,
  type ServiceStorageHost,
  type ServiceStorageTransaction,
  type ServiceStoreName,
} from "../../sdk/platform/service-storage-host.ts";
import type { IdentityPersistence } from "../../sdk/system/identity/internal/identity-persistence.ts";
import type { IdentityRecord } from "../../sdk/system/identity/internal/identity-storage.ts";
import type { NetFsIdentity } from "../../sdk/system/neighbors/identity.ts";
import { createRecordStore } from "./record-store.ts";

/** One profile-owned database for service records. The contract keeps the
 * Nostr and YoreWeb policies above this adapter; SQLite only supplies atomic
 * transactions and structured values. */
export function createNativeServiceStorage(
  directory: string,
): ServiceStorageHost & { dispose(): Promise<void> } {
  const records = createRecordStore<unknown>({
    path: resolve(directory, "yore-service-storage.sqlite3"),
    table: "service_records",
    scope: ["database_name", "store_name"],
    valueType: "BLOB",
    name: "Native service storage",
    transactionName: "Service transaction",
    encode: serialize,
    decode(value): unknown {
      if (!(value instanceof Uint8Array))
        throw new TypeError("Native serialized record is not binary");
      return deserialize(value);
    },
  });
  return {
    transaction<T>(
      name: ServiceDatabaseName,
      stores: readonly ServiceStoreName[],
      mode: "readonly" | "readwrite",
      operation: (transaction: ServiceStorageTransaction) => Promise<T>,
    ): Promise<T> {
      try {
        validateServiceStores(name, stores);
      } catch (error) {
        return promiseFrom(() => {
          throw error;
        });
      }
      return records.transactionAsync(mode, async (tx) => {
        function scope(store: ServiceStoreName) {
          if (!stores.includes(store)) throw new TypeError(`Store ${store} is outside transaction`);
          return [name, store];
        }
        return operation({
          get(store, key) {
            return promiseFrom(() => {
              return tx.get(scope(store), key) ?? null;
            });
          },
          put(store, key, value) {
            return promiseFrom(() => {
              validateServiceRow(store, key, value);
              tx.put(scope(store), key, value);
            });
          },
          delete(store, key) {
            return promiseFrom(() => {
              tx.delete(scope(store), key);
            });
          },
          clear(store) {
            return promiseFrom(() => {
              tx.clear(scope(store));
            });
          },
          entries(store, prefix) {
            return promiseFrom(() => {
              const rows = tx.entries(scope(store));
              return prefix ? rows.filter(([key]) => key.startsWith(prefix)) : rows;
            });
          },
        });
      });
    },
    dispose: () => records.disposeAsync(),
  };
}

/** Bun's structured serialization preserves nested identity preferences and byte
 * views. The format is explicit in each row; no JSON coercion of the secret key. */
export function createNativeIdentity(directory: string): IdentityPersistence & { dispose(): void } {
  const records = createRecordStore<unknown>({
    path: resolve(directory, "yore-identity.sqlite3"),
    table: "records",
    valueType: "BLOB",
    encoding: "bun-v8-serialize-v1",
    name: "Native identity persistence",
    encode: serialize,
    decode(value): unknown {
      if (!(value instanceof Uint8Array))
        throw new TypeError("Native serialized record is not binary");
      return deserialize(value);
    },
  });
  function read(key: string): unknown {
    return records.transaction("readonly", (tx) => tx.get([], key));
  }
  function write(key: string, record: unknown): void {
    records.transaction("readwrite", (tx) => {
      tx.put([], key, record);
    });
  }
  return {
    getIdentity() {
      return promiseFrom(() => {
        return read("identity") as IdentityRecord | null;
      });
    },
    setIdentity(record) {
      return promiseFrom(() => {
        write("identity", record);
      });
    },
    readNeighborIdentity() {
      return promiseFrom(() => {
        return read("neighbors") as NetFsIdentity | null;
      });
    },
    writeNeighborIdentity(record) {
      return promiseFrom(() => {
        write("neighbors", record);
      });
    },
    dispose: () => {
      records.dispose();
    },
  };
}
