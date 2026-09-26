// Browser IndexedDB storage adapter for the shared userFS inode engine.
//
// IndexedDB schema (version 3) remains unchanged:
//   files(id) with byParent + byParentName indexes
//   versions(vid autoIncrement) with byRecord index
//
// Browser composition owns the default `userFS` instance below. Native
// composition must create its own backend; there is no mutable installer.

import { createUserFs } from "./user-fs-core.ts";
import {
  USER_FS_ROOT_ID,
  UserFsTransactionInactiveError,
  type UserFsReadTransaction,
  type UserFsStorage,
  type UserFsWriteTransaction,
  type UserRecord,
  type VersionRow,
} from "./user-fs-contract.ts";

export type { UserRecord, VersionListRow, VersionRow } from "./user-fs-contract.ts";
export { USER_FS_ROOT_ID as ROOT_ID } from "./user-fs-contract.ts";

export const USER_FS_INDEXED_DB_NAME = "yore-vfs";
export const USER_FS_INDEXED_DB_VERSION = 3;

const STORE = "files";
const INDEX_PARENT = "byParent";
const INDEX_PARENT_NAME = "byParentName";
const VERSIONS = "versions";
const INDEX_BY_RECORD = "byRecord";

type V1Record = {
  path?: string;
  parent?: string;
  name?: string;
  type?: string;
  modifiedAt?: number;
  [key: string]: unknown;
};

function migrationId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "r-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function basename(path: string) {
  if (path === "/" || !path) return "";
  return path.slice(path.lastIndexOf("/") + 1);
}

function dirname(path: string) {
  if (path === "/" || !path) return "/";
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

function createV2Store(db: IDBDatabase) {
  const store = db.createObjectStore(STORE, { keyPath: "id" });
  store.createIndex(INDEX_PARENT, "parentId", { unique: false });
  // Existing v1 migration tolerated collisions, so the browser schema remains
  // non-unique. The shared engine keeps all new writes functionally unique.
  store.createIndex(INDEX_PARENT_NAME, ["parentId", "name"], { unique: false });
  return store;
}

function migrateRecordsInto(store: IDBObjectStore, oldRecords: V1Record[]) {
  store.add({
    id: USER_FS_ROOT_ID,
    parentId: null,
    name: "",
    type: "folder",
    modifiedAt: Date.now(),
  });
  if (!oldRecords?.length) return;
  const byPath = new Map<string, string>([["/", USER_FS_ROOT_ID]]);
  const records = oldRecords
    .slice()
    .sort(
      (left, right) => (left.path || "").split("/").length - (right.path || "").split("/").length,
    );
  for (const record of records) {
    if (!record?.path) continue;
    const id = migrationId();
    byPath.set(record.path, id);
    const next: Record<string, unknown> = {
      id,
      parentId: byPath.get(record.parent || dirname(record.path)) || USER_FS_ROOT_ID,
      name: record.name || basename(record.path),
      type: record.type || "folder",
      modifiedAt: record.modifiedAt || Date.now(),
    };
    for (const key of Object.keys(record)) {
      if (["path", "parent", "name", "type", "modifiedAt"].includes(key)) continue;
      next[key] = record[key];
    }
    try {
      store.add(next);
    } catch {
      // Preserve the v1 migration's collision tolerance.
    }
  }
}

function upgradeIndexedDb(event: IDBVersionChangeEvent) {
  const request = event.target as IDBOpenDBRequest;
  const db = request.result;
  const upgradeTransaction = request.transaction;
  if (event.oldVersion < 2) {
    if (db.objectStoreNames.contains(STORE)) {
      const oldStore = upgradeTransaction!.objectStore(STORE);
      const getAll = oldStore.getAll();
      getAll.onsuccess = () => {
        const oldRecords = getAll.result;
        db.deleteObjectStore(STORE);
        migrateRecordsInto(createV2Store(db), oldRecords);
      };
    } else {
      migrateRecordsInto(createV2Store(db), []);
    }
  }
  if (!db.objectStoreNames.contains(VERSIONS)) {
    const versions = db.createObjectStore(VERSIONS, {
      keyPath: "vid",
      autoIncrement: true,
    });
    versions.createIndex(INDEX_BY_RECORD, "recordId", { unique: false });
  }
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** One explicit IndexedDB storage owner. Opening remains lazy until ready(). */
export function createIndexedDbUserFsStorage({
  databaseName = USER_FS_INDEXED_DB_NAME,
}: {
  databaseName?: string;
} = {}): UserFsStorage {
  let databasePromise: Promise<IDBDatabase> | null = null;
  let openCompletionPromise: Promise<void> | null = null;
  let rejectPendingOpen: ((error: unknown) => void) | null = null;
  let openedDatabase: IDBDatabase | null = null;
  const activeTransactions = new Set<Promise<void>>();
  let disposed = false;
  let disposePromise: Promise<void> | null = null;

  const disposedError = () => new Error("IndexedDB user filesystem is disposed");
  const assertNotDisposed = () => {
    if (disposed) throw disposedError();
  };

  const open = () => {
    if (disposed) return Promise.reject(disposedError());
    if (databasePromise) return databasePromise;
    let finishOpen!: () => void;
    openCompletionPromise = new Promise((resolve) => {
      finishOpen = resolve;
    });
    databasePromise = new Promise((resolve, reject) => {
      let consumerSettled = false;
      const resolveConsumer = (database: IDBDatabase) => {
        if (consumerSettled) return false;
        consumerSettled = true;
        rejectPendingOpen = null;
        resolve(database);
        return true;
      };
      const rejectConsumer = (error: unknown) => {
        if (consumerSettled) return false;
        consumerSettled = true;
        rejectPendingOpen = null;
        reject(error);
        return true;
      };
      rejectPendingOpen = rejectConsumer;
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(databaseName, USER_FS_INDEXED_DB_VERSION);
      } catch (error) {
        rejectConsumer(error);
        finishOpen();
        return;
      }
      request.onupgradeneeded = upgradeIndexedDb;
      request.onsuccess = () => {
        const database = request.result;
        if (disposed || !resolveConsumer(database)) {
          database.close();
        } else {
          openedDatabase = database;
        }
        finishOpen();
      };
      request.onerror = () => {
        rejectConsumer(request.error || new Error("IDB open failed"));
        finishOpen();
      };
      request.onblocked = () => {
        // A blocked open is not a terminal request event. Reject the caller,
        // but retain ownership until a later success/error so a late database
        // connection can be closed instead of leaked.
        rejectConsumer(new Error("IDB open blocked"));
      };
    });
    return databasePromise;
  };

  function transact<T>(
    mode: "readonly",
    operation: (tx: UserFsReadTransaction) => Promise<T>,
  ): Promise<T>;
  function transact<T>(
    mode: "readwrite",
    operation: (tx: UserFsWriteTransaction) => Promise<T>,
  ): Promise<T>;
  async function transact<T>(
    mode: "readonly" | "readwrite",
    operation:
      | ((tx: UserFsReadTransaction) => Promise<T>)
      | ((tx: UserFsWriteTransaction) => Promise<T>),
  ): Promise<T> {
    const database = await open();
    // `dispose()` can run while this operation is suspended on the lazy open.
    // No transaction may be created after disposal owns the connection.
    assertNotDisposed();
    return new Promise<T>((resolve, reject) => {
      const raw = database.transaction([STORE, VERSIONS], mode);
      let finishTransaction!: () => void;
      const transactionCompletion = new Promise<void>((complete) => {
        finishTransaction = complete;
      });
      activeTransactions.add(transactionCompletion);
      const finishTrackedTransaction = () => {
        activeTransactions.delete(transactionCompletion);
        finishTransaction();
      };
      const files = raw.objectStore(STORE);
      const versions = raw.objectStore(VERSIONS);
      let rawActive = true;
      let callbackOpen = true;
      let operationSettled = false;
      let operationFailed = false;
      let operationResult: T;
      let operationError: unknown;
      let promiseSettled = false;

      const settleResolve = (value: T) => {
        if (promiseSettled) return;
        promiseSettled = true;
        resolve(value);
      };
      const settleReject = (error: unknown) => {
        if (promiseSettled) return;
        promiseSettled = true;
        reject(error);
      };
      const assertLive = () => {
        if (!rawActive || !callbackOpen) throw new UserFsTransactionInactiveError();
      };
      const request = <R>(create: () => IDBRequest<R>) => {
        assertLive();
        try {
          return requestResult(create());
        } catch (error) {
          if (!rawActive || !callbackOpen) throw new UserFsTransactionInactiveError();
          throw error;
        }
      };

      const readTransaction: UserFsReadTransaction = {
        getRecord: async (id) => (await request(() => files.get(id))) || null,
        getChild: async (parentId, name) =>
          (await request(() => files.index(INDEX_PARENT_NAME).get([parentId as string, name]))) ||
          null,
        listChildren: (parentId) =>
          request(() => files.index(INDEX_PARENT).getAll(parentId)) as Promise<UserRecord[]>,
        getVersion: async (vid) => (await request(() => versions.get(vid))) || null,
        listVersions: (recordId) =>
          request(() => versions.index(INDEX_BY_RECORD).getAll(recordId)) as Promise<VersionRow[]>,
      };

      const writeTransaction: UserFsWriteTransaction = {
        ...readTransaction,
        async putRecord(record) {
          await request(() => files.put(record));
          return record;
        },
        async deleteRecord(id) {
          await request(() => files.delete(id));
        },
        async addVersionSnapshot(input) {
          const key = await request(() => versions.add(input));
          if (typeof key !== "number" || !Number.isSafeInteger(key)) {
            throw new Error("IndexedDB returned an invalid version id");
          }
          return key;
        },
        async deleteVersion(vid) {
          await request(() => versions.delete(vid));
        },
        async purgeVersions(recordId) {
          const keys = await request(() => versions.index(INDEX_BY_RECORD).getAllKeys(recordId));
          for (const key of keys) await request(() => versions.delete(key));
        },
      };

      raw.oncomplete = () => {
        rawActive = false;
        callbackOpen = false;
        finishTrackedTransaction();
        if (!operationSettled) {
          settleReject(
            new Error("IndexedDB transaction completed before the inode engine settled"),
          );
        } else if (operationFailed) {
          settleReject(operationError);
        } else {
          settleResolve(operationResult);
        }
      };
      raw.onabort = () => {
        rawActive = false;
        callbackOpen = false;
        finishTrackedTransaction();
        settleReject(
          operationFailed ? operationError : raw.error || new Error("IDB transaction aborted"),
        );
      };
      raw.onerror = () => {
        // Request errors normally lead to abort. Settlement intentionally waits
        // for onabort so callers never observe failure before rollback finishes.
      };

      let operationPromise: Promise<T>;
      try {
        operationPromise = (
          operation as (tx: UserFsReadTransaction | UserFsWriteTransaction) => Promise<T>
        )(mode === "readwrite" ? writeTransaction : readTransaction);
      } catch (error) {
        operationPromise = Promise.reject(error);
      }
      void operationPromise.then(
        (value) => {
          operationSettled = true;
          operationResult = value;
          callbackOpen = false;
        },
        (error) => {
          operationSettled = true;
          operationFailed = true;
          operationError = error;
          callbackOpen = false;
          if (!rawActive) {
            settleReject(error);
            return;
          }
          try {
            raw.abort();
          } catch {
            // The transaction may already be entering its terminal state.
            // Its completion/abort event still owns settlement so rejection is
            // never observed before IndexedDB has committed or rolled back.
          }
        },
      );
    });
  }

  return {
    name: `indexeddb:${databaseName}`,
    ready: async () => {
      await open();
    },
    prepareInput: async (input) => {
      assertNotDisposed();
      return structuredClone(input) as Record<string, unknown>;
    },
    read: (operation) => transact("readonly", operation),
    write: (operation) => transact("readwrite", operation),
    dispose() {
      if (disposePromise) return disposePromise;
      disposed = true;
      rejectPendingOpen?.(disposedError());
      disposePromise = (async () => {
        // An IDB open request cannot be canceled. Its handlers retain
        // ownership and close a late success; disposal waits for that terminal
        // request event so completion means no connection can appear later.
        await openCompletionPromise;
        await Promise.allSettled(activeTransactions);
        openedDatabase?.close();
        openedDatabase = null;
      })();
      return disposePromise;
    },
  };
}

export function createIndexedDbUserFs(options: { databaseName?: string } = {}) {
  return createUserFs({ storage: createIndexedDbUserFsStorage(options) });
}

/** Browser default; kept at the historical import path for existing callers. */
export const userFS = createIndexedDbUserFs();
