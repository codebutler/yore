// The metadata store (tree-store.ts) over IndexedDB: one database whose
// object stores and indexes are the tree storage's schema. A transaction's
// callback awaits only these requests, so IndexedDB commits it as soon as
// nothing is pending.
//
// This database is new and owned by the tree storage alone. It never opens,
// reads or upgrades the old `yore-vfs` store.

import { homeDatabaseError } from "../home-database.ts";
import {
  META_KEY_PATHS,
  metaKey,
  type MetaIndexes,
  type MetaPrimaryKey,
  type MetaSchema,
  type MetaStore,
  type MetaStoreName,
  type MetaTx,
} from "./tree-store.ts";

export const TREE_META_DATABASE = "yore-files";
// 2: the `creating` store (pending creates, #2558). An upgrade only adds
// what is missing.
const VERSION = 2;
const STORES = Object.keys(META_KEY_PATHS) as MetaStoreName[];

const INDEXES: { store: keyof MetaIndexes; name: string; keyPath: string | string[] }[] = [
  { store: "entries", name: "byLocation", keyPath: ["parentId", "name"] },
  { store: "entries", name: "byParent", keyPath: "parentId" },
  { store: "versions", name: "byRecord", keyPath: "recordId" },
  { store: "sessions", name: "byRecord", keyPath: "recordId" },
];

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error("IndexedDB request failed"));
    };
  });
}

function openDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      for (const store of STORES)
        if (!db.objectStoreNames.contains(store))
          db.createObjectStore(store, { keyPath: META_KEY_PATHS[store] });
      const tx = open.transaction;
      if (!tx) return;
      for (const index of INDEXES) {
        const store = tx.objectStore(index.store);
        if (!store.indexNames.contains(index.name)) store.createIndex(index.name, index.keyPath);
      }
    };
    open.onsuccess = () => {
      resolve(open.result);
    };
    open.onerror = () => {
      reject(homeDatabaseError(open.error));
    };
    open.onblocked = () => {
      reject(new Error(`The ${name} database is held open elsewhere`));
    };
  });
}

export function createIdbMetaStore(name = TREE_META_DATABASE): MetaStore {
  let db: Promise<IDBDatabase> | null = null;
  const database = () => (db ??= openDatabase(name));

  return {
    async transact<T>(
      mode: "readonly" | "readwrite",
      operation: (tx: MetaTx) => Promise<T>,
      options?: { readonly durable?: boolean },
    ) {
      const idb = await database();
      const t = idb.transaction(STORES, mode, {
        durability: options?.durable ? "strict" : "default",
      });
      const done = new Promise<void>((resolve, reject) => {
        t.oncomplete = () => {
          resolve();
        };
        t.onerror = () => {
          reject(t.error ?? new Error("IndexedDB transaction failed"));
        };
        t.onabort = () => {
          reject(t.error ?? new Error("IndexedDB transaction aborted"));
        };
      });
      const store = (s: MetaStoreName) => t.objectStore(s);
      const tx: MetaTx = {
        get<S extends MetaStoreName>(s: S, key: MetaPrimaryKey) {
          return request(store(s).get(key)) as Promise<MetaSchema[S] | undefined>;
        },
        getAll<S extends MetaStoreName>(s: S) {
          return request(store(s).getAll()) as Promise<MetaSchema[S][]>;
        },
        getAllBy<S extends keyof MetaIndexes>(s: S, index: string, key: unknown) {
          return request(
            store(s)
              .index(index)
              .getAll(key as IDBValidKey),
          ) as Promise<MetaSchema[S][]>;
        },
        async put<S extends MetaStoreName>(s: S, value: MetaSchema[S]) {
          metaKey(s, value);
          await request(store(s).put(value));
        },
        async delete(s: MetaStoreName, key: MetaPrimaryKey) {
          await request(store(s).delete(key));
        },
      };
      let result: T;
      try {
        result = await operation(tx);
      } catch (error) {
        try {
          t.abort();
        } catch {
          /* already finished */
        }
        await done.catch(() => undefined);
        throw error;
      }
      await done;
      return result;
    },
    async close() {
      if (!db) return;
      const open = db;
      db = null;
      (await open.catch(() => null))?.close();
    },
  };
}
