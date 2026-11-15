import { itemAt } from "../../std/array.ts";
// The IndexedDB subset Emscripten IDBFS-style stores use (open, one object
// store with a "timestamp" index, get/put/delete, a key cursor, transactions
// that complete), served from an in-memory snapshot. Engines that persist
// through IndexedDB run in a worker whose host may have none (native) or whose
// saves belong in the desktop's files instead; their host seeds the snapshot
// from the VFS and writes each change back through `onChange`. Anything
// outside this subset throws so a new caller cannot silently lose data.

/** A stored record: what IDBFS keeps per path. */
export interface SnapshotRecord {
  /** IDBFS stores a Date; MEMFS-sourced records carry milliseconds. */
  readonly timestamp: Date | number;
  readonly mode: number;
  readonly contents?: Uint8Array;
}

export interface SnapshotIndexedDBOptions {
  /** Records by key, as the database starts. */
  readonly records: Map<string, SnapshotRecord>;
  /** A record was written (`record`) or deleted (`null`). */
  onChange(key: string, record: SnapshotRecord | null): void;
}

type Handler = ((event: { target: unknown }) => void) | null;

// The result type models IDBRequest.result even before asynchronous delivery.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
class Request<T> {
  result: T | undefined;
  error: Error | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;
  transaction: unknown = null;
}

function unsupported(what: string): never {
  throw new Error(`snapshot IndexedDB does not support ${what}`);
}

/** A transaction completes, as IndexedDB's does, once every request made in
 *  it has delivered its result and those handlers queued no more requests.
 *  IDBFS reports a sync finished only from `oncomplete`. */
class Transaction {
  onerror: Handler = null;
  onabort: Handler = null;
  oncomplete: Handler = null;
  #pending = 0;
  #complete = false;
  constructor() {
    this.#settle();
  }
  /** Delivers `result` to `request` a microtask later, inside this transaction. */
  deliver<T>(request: Request<T>, result: T): void {
    if (this.#complete) unsupported("a request on a finished transaction");
    this.#pending++;
    queueMicrotask(() => {
      try {
        request.result = result;
        request.onsuccess?.({ target: request });
      } finally {
        this.#pending--;
        this.#settle();
      }
    });
  }
  #settle(): void {
    // A turn later, so requests a handler makes count first.
    setTimeout(() => {
      if (this.#complete || this.#pending) return;
      this.#complete = true;
      this.oncomplete?.({ target: this });
    }, 0);
  }
}

export function createSnapshotIndexedDB(options: SnapshotIndexedDBOptions) {
  const { records } = options;
  const storeNames = new Set<string>();
  const indexNames = new Set<string>();

  const storeIn = (tx: Transaction) => ({
    indexNames: { contains: (name: string) => indexNames.has(name) },
    createIndex(name: string, keyPath: string) {
      if (keyPath !== "timestamp") unsupported(`an index on ${keyPath}`);
      indexNames.add(name);
    },
    get(key: string) {
      const request = new Request<SnapshotRecord | undefined>();
      tx.deliver(request, records.get(key));
      return request;
    },
    put(value: SnapshotRecord, key: string) {
      const request = new Request<string>();
      records.set(key, value);
      options.onChange(key, value);
      tx.deliver(request, key);
      return request;
    },
    delete(key: string) {
      const request = new Request<undefined>();
      records.delete(key);
      options.onChange(key, null);
      tx.deliver(request, undefined);
      return request;
    },
    index(name: string) {
      if (!indexNames.has(name)) unsupported(`the missing index ${name}`);
      return {
        openKeyCursor() {
          // One request whose success fires once per record, then once
          // with null, as an IndexedDB cursor's does.
          const request = new Request<unknown>();
          const keys = [...records.keys()].sort();
          let at = 0;
          const step = () => {
            const key = itemAt(keys, at++);
            const record = key === undefined ? undefined : records.get(key);
            if (key !== undefined && !record)
              throw new Error("IndexedDB snapshot cursor record is missing");
            tx.deliver(
              request,
              key === undefined || !record
                ? null
                : { primaryKey: key, key: record.timestamp, continue: step },
            );
          };
          step();
          return request;
        },
      };
    },
  });
  const transaction = () => {
    const tx = new Transaction();
    const store = storeIn(tx);
    return Object.assign(tx, {
      objectStore(name: string) {
        if (!storeNames.has(name)) unsupported(`the missing store ${name}`);
        return store;
      },
    });
  };
  const db = {
    onclose: null as Handler,
    objectStoreNames: { contains: (name: string) => storeNames.has(name) },
    createObjectStore(name: string) {
      if (storeNames.size && !storeNames.has(name)) unsupported("a second object store");
      storeNames.add(name);
      return storeIn(new Transaction());
    },
    transaction(names: string | readonly string[]) {
      for (const name of typeof names === "string" ? [names] : names)
        if (!storeNames.has(name)) unsupported(`the missing store ${name}`);
      return transaction();
    },
    close() {},
  };
  let opened = false;
  return {
    open(_name: string, _version?: number) {
      const request = new Request<typeof db>();
      request.result = db;
      queueMicrotask(() => {
        if (!opened) {
          opened = true;
          request.transaction = transaction();
          // The upgrade creates the store and index on first open, as a real
          // database does; the snapshot already holds their records.
          request.onupgradeneeded?.({ target: request });
          request.transaction = null;
        }
        request.onsuccess?.({ target: request });
      });
      return request;
    },
    deleteDatabase: () => unsupported("deleteDatabase"),
  };
}
