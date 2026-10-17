// database.ts — a program's own durable database, on every host (#1829).
//
// A program database is a few named stores of string keys and structured
// values (plain data, numbers, strings, arrays, Uint8Array; not Blobs or
// class instances), read and written in transactions. The host binds the
// storage: IndexedDB in the browser, the profile's SQLite store on the native
// desktop. Each database and its stores are declared in
// sdk/platform/service-storage-host.ts, where a new program adds its own.
//
// Data a program kept in its own IndexedDB before this is copied into its
// program database once, by the browser host, the first time it is opened.

import {
  STORES,
  orderedKey,
  orderedKeyPrefix,
  orderedKeyTime,
  serviceStorageHost,
} from "../platform/service-storage-host.ts";
import type {
  ServiceStorageTransaction,
  ServiceStoreName,
} from "../platform/service-storage-host.ts";

export { orderedKey, orderedKeyPrefix, orderedKeyTime };

/** The program databases there are, and each one's stores. */
export type ProgramDatabases = {
  readonly beacon: "mine" | "seen" | "read" | "meta";
  readonly chirp: "mine" | "seen" | "media" | "meta" | "profiles";
  readonly wire: "partials";
  readonly chat: "buddies" | "messages" | "roomMeta" | "warnings";
};

/** One transaction's reads and writes; valid only while its callback runs. */
export interface ProgramTransaction<S extends ServiceStoreName> {
  get<T>(store: S, key: string): Promise<T | null>;
  put(store: S, key: string, value: unknown): Promise<void>;
  delete(store: S, key: string): Promise<void>;
  clear(store: S): Promise<void>;
  /** Every row in key order; with `prefix`, the rows whose key starts with it. */
  entries<T>(store: S, prefix?: string): Promise<Array<[string, T]>>;
}

/** A program database. Single operations run in a transaction of their own. */
export interface ProgramDatabase<S extends ServiceStoreName> {
  transaction<R>(
    stores: readonly S[],
    mode: "readonly" | "readwrite",
    operation: (tx: ProgramTransaction<S>) => Promise<R>,
  ): Promise<R>;
  get<T>(store: S, key: string): Promise<T | null>;
  put(store: S, key: string, value: unknown): Promise<void>;
  delete(store: S, key: string): Promise<void>;
  entries<T>(store: S, prefix?: string): Promise<Array<[string, T]>>;
}

/** The program database `name`. */
export function programDatabase<N extends keyof ProgramDatabases>(
  name: N,
): ProgramDatabase<ProgramDatabases[N]> {
  type S = ProgramDatabases[N];
  const declared: readonly ServiceStoreName[] = STORES[name];
  // Values are what the program stored; the caller names their type.
  const wrap = (tx: ServiceStorageTransaction): ProgramTransaction<S> => ({
    get: async <T>(store: S, key: string) => (await tx.get(store, key)) as T | null,
    put: (store, key, value) => tx.put(store, key, value),
    delete: (store, key) => tx.delete(store, key),
    clear: (store) => tx.clear(store),
    entries: async <T>(store: S, prefix?: string) =>
      (await tx.entries(store, prefix)) as Array<[string, T]>,
  });
  const transaction = <R>(
    stores: readonly S[],
    mode: "readonly" | "readwrite",
    operation: (tx: ProgramTransaction<S>) => Promise<R>,
  ): Promise<R> => {
    for (const store of stores)
      if (!declared.includes(store))
        return Promise.reject(new TypeError(`${name} has no store ${store}`));
    return serviceStorageHost().transaction(name, stores, mode, (tx) => operation(wrap(tx)));
  };
  return {
    transaction,
    get: (store, key) => transaction([store], "readonly", (tx) => tx.get(store, key)),
    put: (store, key, value) =>
      transaction([store], "readwrite", (tx) => tx.put(store, key, value)),
    delete: (store, key) => transaction([store], "readwrite", (tx) => tx.delete(store, key)),
    entries: (store, prefix) => transaction([store], "readonly", (tx) => tx.entries(store, prefix)),
  };
}
