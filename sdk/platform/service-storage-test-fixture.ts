import { promiseFrom } from "../std/promise.ts";
import { validateServiceStores, validateServiceRow } from "./service-storage-host.ts";
// Explicit in-memory transaction host for unit tests. Never bound by production.
import type {
  ServiceStorageHost,
  ServiceStorageTransaction,
  ServiceDatabaseName,
  ServiceStoreName,
} from "./service-storage-host.ts";

export function createTestServiceStorage(): ServiceStorageHost {
  let values = new Map<string, unknown>();
  const id = (name: ServiceDatabaseName, store: ServiceStoreName, key: string) =>
    `${name}\0${store}\0${key}`;
  let queue: Promise<unknown> = Promise.resolve();
  return {
    transaction(name, stores, mode, operation) {
      const work = queue.then(async () => {
        validateServiceStores(name, stores);
        const next = new Map(values);
        let admitting = true;
        const access = (store: ServiceStoreName, write = false) => {
          if (!admitting) throw new Error("Service transaction has ended");
          if (!stores.includes(store)) throw new TypeError(`Store ${store} is outside transaction`);
          if (write && mode !== "readwrite") throw new TypeError("Service transaction is readonly");
        };
        const tx: ServiceStorageTransaction = {
          get(store, key) {
            return promiseFrom(() => {
              access(store);
              return structuredClone(next.get(id(name, store, key)) ?? null);
            });
          },
          put(store, key, value) {
            return promiseFrom(() => {
              access(store, true);
              validateServiceRow(store, key, value);
              next.set(id(name, store, key), structuredClone(value));
            });
          },
          delete(store, key) {
            return promiseFrom(() => {
              access(store, true);
              next.delete(id(name, store, key));
            });
          },
          clear(store) {
            return promiseFrom(() => {
              access(store, true);
              for (const key of next.keys())
                if (key.startsWith(`${name}\0${store}\0`)) next.delete(key);
            });
          },
          entries(store, keyPrefix = "") {
            return promiseFrom(() => {
              access(store);
              const prefix = `${name}\0${store}\0`;
              return [...next.entries()]
                .filter(([key]) => key.startsWith(prefix + keyPrefix))
                .map(([key, value]): [string, unknown] => [
                  key.slice(prefix.length),
                  structuredClone(value),
                ])
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
            });
          },
        };
        try {
          const result = await operation(tx);
          admitting = false;
          if (mode === "readwrite") values = next;
          return result;
        } catch (error) {
          admitting = false;
          throw error;
        }
      });
      queue = work.catch(() => {});
      return work;
    },
  };
}
