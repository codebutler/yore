import { requiredValue as checkedInvariant } from "./required-value.ts";
import {
  STORES,
  orderedKey,
  orderedKeyTime,
  validateServiceStores,
  validateServiceRow,
} from "./service-storage-host.ts";
import type {
  ServiceDatabaseName,
  ServiceStorageHost,
  ServiceStorageTransaction,
  ServiceStoreName,
} from "./service-storage-host.ts";

/** How one legacy IndexedDB database (a program's own, from before #1829)
 *  maps onto the program's declared stores. Copied once, into the new
 *  database; the legacy database is left as it was. */
interface LegacyDatabase {
  readonly name: string;
  /** Legacy store → declared store, with the row's new key and value. */
  readonly stores: Readonly<
    Record<
      string,
      {
        readonly to: ServiceStoreName;
        readonly key?: (key: IDBValidKey, value: unknown) => string;
        readonly value?: (value: unknown) => unknown;
      }
    >
  >;
}

/** A Blob held in a legacy row becomes bytes: every host can store bytes. */
async function blobField(value: unknown, field: string): Promise<unknown> {
  const row = value as Record<string, unknown> | null;
  const blob = row?.[field];
  if (!(blob instanceof Blob)) return value;
  return { ...row, [field]: new Uint8Array(await blob.arrayBuffer()) };
}

const LEGACY: Partial<Record<ServiceDatabaseName, LegacyDatabase>> = {
  beacon: {
    name: "yore-beacon",
    stores: {
      mine: { to: "mine" },
      seen: { to: "seen" },
      read: { to: "read" },
      meta: { to: "meta" },
    },
  },
  chirp: {
    name: "yore-chirp",
    stores: {
      mine: { to: "mine" },
      seen: { to: "seen" },
      media: { to: "media", value: (value) => blobField(value, "blob") },
      meta: { to: "meta" },
      profiles: { to: "profiles" },
    },
  },
  wire: {
    name: "wire",
    stores: { wire_partials: { to: "partials", value: (value) => blobField(value, "blob") } },
  },
  chat: {
    name: "yore-chat",
    stores: {
      buddies: { to: "buddies" },
      roomMeta: { to: "roomMeta" },
      messages: {
        to: "messages",
        key: (_key, value) => {
          const row = value as { scope: string; ts: unknown };
          const ts = orderedKeyTime(row.ts);
          if (ts === null) throw new TypeError("message without a usable ts");
          return orderedKey(row.scope, ts);
        },
      },
      warnings: {
        to: "warnings",
        key: (_key, value) => {
          const row = value as { target: string; signer: string; ts: unknown };
          const ts = orderedKeyTime(row.ts);
          if (ts === null) throw new TypeError("warning without a usable ts");
          return orderedKey(row.target, row.signer, ts);
        },
      },
    },
  },
};

/** The adapter-private store that records a finished legacy copy. */
const MIGRATION_STORE = "_migration";

function idbName(name: ServiceDatabaseName): string {
  if (name === "nostr") return "yore-nostr";
  if (name === "web") return "yore-netweb";
  return `yore-program-${name}`;
}

function openBrowserDatabase(name: ServiceDatabaseName): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(idbName(name), name === "web" ? 2 : 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (name === "nostr") {
        if (!database.objectStoreNames.contains("uploads")) {
          const uploads = database.createObjectStore("uploads", { keyPath: "id" });
          uploads.createIndex("uploadedAt", "uploadedAt");
          uploads.createIndex("sha256", "sha256");
        }
      } else if (name === "web") {
        for (const store of ["config", ...STORES.web]) {
          if (!database.objectStoreNames.contains(store)) database.createObjectStore(store);
        }
      } else {
        for (const store of [...STORES[name], MIGRATION_STORE])
          if (!database.objectStoreNames.contains(store)) database.createObjectStore(store);
      }
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("Service database open failed"));
    };
  }).then(async (database) => {
    const legacy = LEGACY[name];
    // A failed copy must never keep the program's database from opening:
    // it is retried on the next open (no marker was written).
    if (legacy)
      await migrateLegacy(database, legacy).catch((error: unknown) => {
        console.warn(`[service-storage] copying ${legacy.name} failed; retrying next open`, error);
      });
    return database;
  });
}

/** Copies a program's legacy database into its new one, once. The copy and
 *  the marker that ends it commit in one transaction, so a copy cut short is
 *  repeated (every write is a put) rather than half-recorded. A browser that
 *  never had the legacy database copies nothing and is not given one. */
async function migrateLegacy(database: IDBDatabase, legacy: LegacyDatabase): Promise<void> {
  const done: unknown = await requestResult(
    database.transaction(MIGRATION_STORE, "readonly").objectStore(MIGRATION_STORE).get("done"),
  );
  if (done) return;
  const known = typeof indexedDB.databases === "function" ? await indexedDB.databases() : null;
  const exists = known ? known.some((info) => info.name === legacy.name) : true;
  const rows: Array<{ to: ServiceStoreName; key: string; value: unknown }> = [];
  let skipped = 0;
  if (exists) {
    const source = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(legacy.name);
      // Opening a name that does not exist would create it: abort that.
      request.onupgradeneeded = () => request.transaction?.abort();
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error ?? new Error("Legacy database open failed"));
      };
    }).catch(() => null);
    if (source) {
      try {
        const names = Object.keys(legacy.stores).filter((store) =>
          source.objectStoreNames.contains(store),
        );
        for (const store of names) {
          const spec = checkedInvariant(legacy.stores[store], "required legacy.stores[store]");
          const read = await new Promise<Array<[IDBValidKey, unknown]>>((resolve, reject) => {
            const out: Array<[IDBValidKey, unknown]> = [];
            const cursor = source.transaction(store, "readonly").objectStore(store).openCursor();
            cursor.onsuccess = () => {
              const at = cursor.result;
              if (!at) {
                resolve(out);
                return;
              }
              out.push([at.primaryKey, at.value]);
              at.continue();
            };
            cursor.onerror = () => {
              // IndexedDB owns the rejection, including null on explicit abort; keep its identity.
              // oxlint-disable-next-line typescript/prefer-promise-reject-errors
              reject(cursor.error);
            };
          });
          for (const [key, value] of read) {
            // One row that cannot be carried over (an old message with no
            // usable timestamp) is skipped and counted, never fatal.
            try {
              rows.push({
                to: spec.to,
                // Preserve the legacy IndexedDB key spelling, including compound/binary keys.
                // oxlint-disable-next-line typescript/no-base-to-string
                key: spec.key ? spec.key(key, value) : String(key),
                value: spec.value ? await spec.value(value) : value,
              });
            } catch {
              skipped++;
            }
          }
        }
      } finally {
        source.close();
      }
    }
  }
  const targets = [...new Set(rows.map((row) => row.to)), MIGRATION_STORE];
  const write = database.transaction(targets, "readwrite");
  for (const row of rows) write.objectStore(row.to).put(row.value, row.key);
  write.objectStore(MIGRATION_STORE).put({ from: legacy.name, rows: rows.length, skipped }, "done");
  if (skipped)
    console.warn(`[service-storage] ${legacy.name}: ${String(skipped)} rows could not be copied`);
  await new Promise<void>((resolve, reject) => {
    write.oncomplete = () => {
      resolve();
    };
    write.onerror = () => {
      // IndexedDB owns the rejection, including null on explicit abort; keep its identity.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(write.error);
    };
    write.onabort = () => {
      reject(write.error ?? new Error("Legacy copy aborted"));
    };
  });
}

const opens = new Map<ServiceDatabaseName, Promise<IDBDatabase>>();

function databaseHandle(name: ServiceDatabaseName): Promise<IDBDatabase> {
  let pending = opens.get(name);
  if (!pending) {
    pending = openBrowserDatabase(name);
    opens.set(name, pending);
  }
  return pending;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      // IndexedDB owns the rejection, including null on explicit abort; keep its identity.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(request.error);
    };
  });
}

async function runTransaction<T>(
  database: ServiceDatabaseName,
  stores: readonly ServiceStoreName[],
  mode: "readonly" | "readwrite",
  operation: (transaction: ServiceStorageTransaction) => Promise<T>,
): Promise<T> {
  validateServiceStores(database, stores);
  const handle = await databaseHandle(database);
  const transaction = handle.transaction([...stores], mode);
  let admitting = true;
  let callbackSettled = false;
  let completedBeforeCallback = false;
  const completedEarly = () => completedBeforeCallback;
  const finished = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => {
      admitting = false;
      completedBeforeCallback = !callbackSettled;
      resolve();
    };
    transaction.onerror = () => {
      admitting = false;
      // IndexedDB owns the rejection, including null on explicit abort; keep its identity.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(transaction.error);
    };
    transaction.onabort = () => {
      admitting = false;
      // IndexedDB owns the rejection, including null on explicit abort; keep its identity.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(transaction.error);
    };
  });
  // A callback failure can abort before the completion promise is awaited.
  void finished.catch(() => {});
  const access = (store: ServiceStoreName) => {
    if (!admitting) throw new Error("Service transaction has ended");
    if (!stores.includes(store)) throw new TypeError(`Store ${store} is outside transaction`);
    return transaction.objectStore(store);
  };
  const api: ServiceStorageTransaction = {
    async get(store, key) {
      const value: unknown = await requestResult(access(store).get(key));
      return value === undefined ? null : value;
    },
    async put(store, key, value) {
      validateServiceRow(store, key, value);
      const objectStore = access(store);
      if (objectStore.keyPath === "id") {
        await requestResult(objectStore.put(value));
      } else {
        await requestResult(objectStore.put(value, key));
      }
    },
    async delete(store, key) {
      await requestResult(access(store).delete(key));
    },
    async clear(store) {
      await requestResult(access(store).clear());
    },
    entries(store, prefix) {
      return new Promise((resolve, reject) => {
        const rows: [string, unknown][] = [];
        const range = prefix ? IDBKeyRange.bound(prefix, prefix + "\uffff") : undefined;
        const request = access(store).openCursor(range);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) {
            resolve(rows);
            return;
          }
          // The service adapter historically exposes every IndexedDB key with String(key).
          // oxlint-disable-next-line typescript/no-base-to-string
          rows.push([String(cursor.key), cursor.value]);
          cursor.continue();
        };
        request.onerror = () => {
          // IndexedDB owns the rejection, including null on explicit abort; keep its identity.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(request.error);
        };
      });
    },
  };
  try {
    const result = await operation(api);
    callbackSettled = true;
    admitting = false;
    await finished;
    if (completedEarly())
      throw new Error("Browser service transaction completed before callback finished");
    return result;
  } catch (error) {
    callbackSettled = true;
    admitting = false;
    try {
      transaction.abort();
    } catch {
      // A failed request may already have aborted the transaction.
    }
    await finished.catch(() => {});
    throw error;
  }
}

const active = new Set<Promise<unknown>>();
let retiring: Promise<void> | null = null;

export const browserServiceStorage: ServiceStorageHost = {
  assertExportComplete() {
    if (retiring) return Promise.reject(new Error("Browser service storage session has ended"));
    const pending = (async () => {
      for (const name of Object.keys(LEGACY) as ServiceDatabaseName[]) {
        const database = await databaseHandle(name);
        const marker = (await requestResult(
          database
            .transaction(MIGRATION_STORE, "readonly")
            .objectStore(MIGRATION_STORE)
            .get("done"),
        )) as { from?: unknown; skipped?: unknown } | undefined;
        const legacy = LEGACY[name];
        if (!legacy) throw new Error(`Missing legacy database mapping: ${name}`);
        if (marker?.from !== legacy.name || marker.skipped !== 0)
          throw new Error(`Cannot export ${name}: legacy database copy is incomplete`);
      }
    })();
    active.add(pending);
    void pending.finally(() => active.delete(pending)).catch(() => {});
    return pending;
  },
  transaction(database, stores, mode, operation) {
    if (retiring) return Promise.reject(new Error("Browser service storage session has ended"));
    const pending = runTransaction(database, stores, mode, operation);
    active.add(pending);
    void pending.finally(() => active.delete(pending)).catch(() => {});
    return pending;
  },
};

/** Stop admission, wait for committed or failed operations, then close our handles. */
export function retireBrowserServiceStorage(): Promise<void> {
  return (retiring ??= Promise.resolve().then(async () => {
    const results = await Promise.allSettled(active);
    const handles = await Promise.allSettled(opens.values());
    const failures = results.flatMap((result): unknown[] =>
      result.status === "rejected" ? [result.reason] : [],
    );
    failures.push(
      ...handles.flatMap((handle): unknown[] =>
        handle.status === "rejected" ? [handle.reason] : [],
      ),
    );
    for (const handle of handles) {
      if (handle.status !== "fulfilled") continue;
      try {
        handle.value.close();
      } catch (error) {
        failures.push(error);
      }
    }
    opens.clear();
    if (failures.length === 1) throw failures[0];
    if (failures.length)
      throw new AggregateError(failures, "Browser service storage cleanup failed");
  }));
}
