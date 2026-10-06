import type {
  ServiceDatabaseName,
  ServiceStorageHost,
  ServiceStorageTransaction,
  ServiceStoreName,
} from "./service-storage-host.ts";

const STORES: Record<ServiceDatabaseName, readonly ServiceStoreName[]> = {
  nostr: ["uploads"],
  web: ["kv", "kv-versions"],
};

function openBrowserDatabase(name: ServiceDatabaseName): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(
      name === "nostr" ? "yore-nostr" : "yore-netweb",
      name === "nostr" ? 1 : 2,
    );
    request.onupgradeneeded = () => {
      const database = request.result;
      if (name === "nostr") {
        if (!database.objectStoreNames.contains("uploads")) {
          const uploads = database.createObjectStore("uploads", { keyPath: "id" });
          uploads.createIndex("uploadedAt", "uploadedAt");
          uploads.createIndex("sha256", "sha256");
        }
      } else {
        for (const store of ["config", ...STORES.web]) {
          if (!database.objectStoreNames.contains(store)) database.createObjectStore(store);
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Service database open failed"));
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
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function runTransaction<T>(
  database: ServiceDatabaseName,
  stores: readonly ServiceStoreName[],
  mode: "readonly" | "readwrite",
  operation: (transaction: ServiceStorageTransaction) => Promise<T>,
): Promise<T> {
  if (!stores.length || stores.some((store) => !STORES[database].includes(store)))
    throw new TypeError(`Invalid ${database} service store`);
  const handle = await databaseHandle(database);
  const transaction = handle.transaction([...stores], mode);
  let admitting = true;
  let callbackSettled = false;
  let completedBeforeCallback = false;
  const finished = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => {
      admitting = false;
      completedBeforeCallback = !callbackSettled;
      resolve();
    };
    transaction.onerror = () => {
      admitting = false;
      reject(transaction.error);
    };
    transaction.onabort = () => {
      admitting = false;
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
      const value = await requestResult(access(store).get(key));
      return value === undefined ? null : value;
    },
    async put(store, key, value) {
      const objectStore = access(store);
      if (objectStore.keyPath === "id") {
        if (typeof value !== "object" || value === null || (value as { id?: unknown }).id !== key)
          throw new TypeError("Upload row id does not match its storage key");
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
    entries(store) {
      return new Promise((resolve, reject) => {
        const rows: [string, unknown][] = [];
        const request = access(store).openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return resolve(rows);
          rows.push([String(cursor.key), cursor.value]);
          cursor.continue();
        };
        request.onerror = () => reject(request.error);
      });
    },
  };
  try {
    const result = await operation(api);
    callbackSettled = true;
    admitting = false;
    await finished;
    if (completedBeforeCallback)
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
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    failures.push(
      ...handles.flatMap((handle) => (handle.status === "rejected" ? [handle.reason] : [])),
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
