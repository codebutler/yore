// The IndexedDB subset Emscripten IDBFS-style stores use (open, one object
// store with a "timestamp" index, get/put/delete, a key cursor), served from
// an in-memory snapshot. Engines that persist through IndexedDB run in a
// worker whose host may have none (native) or whose saves belong in the
// desktop's files instead; their host seeds the snapshot from the VFS and
// writes each change back through `onChange`. Anything outside this subset
// throws so a new caller cannot silently lose data.
//
// A transaction completes as a real one does: once none of its requests is
// pending at the end of a task, `oncomplete` fires. IDBFS waits for it before
// it reports a restore with anything to restore done.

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

/** What a transaction knows of its requests: one started, one settled. */
interface Tracker {
  begin(): void;
  end(): void;
}

class Request<T> {
  result: T | undefined;
  error: Error | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;
  transaction: unknown = null;
  constructor(private readonly tracker?: Tracker) {}
  succeed(result: T): void {
    this.result = result;
    this.tracker?.begin();
    queueMicrotask(() => {
      try {
        this.onsuccess?.({ target: this });
      } finally {
        this.tracker?.end();
      }
    });
  }
}

function unsupported(what: string): never {
  throw new Error(`snapshot IndexedDB does not support ${what}`);
}

export function createSnapshotIndexedDB(options: SnapshotIndexedDBOptions) {
  const { records } = options;
  const storeNames = new Set<string>();
  const indexNames = new Set<string>();

  const storeFor = (tracker?: Tracker) => ({
    indexNames: { contains: (name: string) => indexNames.has(name) },
    createIndex(name: string, keyPath: string) {
      if (keyPath !== "timestamp") unsupported(`an index on ${keyPath}`);
      indexNames.add(name);
    },
    get(key: string) {
      const request = new Request<SnapshotRecord | undefined>(tracker);
      request.succeed(records.get(key));
      return request;
    },
    put(value: SnapshotRecord, key: string) {
      const request = new Request<string>(tracker);
      records.set(key, value);
      options.onChange(key, value);
      request.succeed(key);
      return request;
    },
    delete(key: string) {
      const request = new Request<undefined>(tracker);
      records.delete(key);
      options.onChange(key, null);
      request.succeed(undefined);
      return request;
    },
    index(name: string) {
      if (!indexNames.has(name)) unsupported(`the missing index ${name}`);
      return {
        openKeyCursor() {
          const request = new Request<unknown>(tracker);
          const keys = [...records.keys()].sort();
          let at = 0;
          const step = () => {
            const key = keys[at++];
            request.succeed(
              key === undefined
                ? null
                : { primaryKey: key, key: records.get(key)!.timestamp, continue: step },
            );
          };
          step();
          return request;
        },
      };
    },
  });
  const transaction = () => {
    let pending = 0;
    let done = false;
    const tx = {
      onerror: null as Handler,
      // IDBFS assigns it; the snapshot never aborts a transaction.
      onabort: null as Handler,
      oncomplete: null as Handler,
      objectStore(name: string) {
        if (done) throw new Error("snapshot IndexedDB transaction has finished");
        if (!storeNames.has(name)) unsupported(`the missing store ${name}`);
        return store;
      },
    };
    // Completes at the end of a task in which no request is pending.
    const settle = () =>
      setTimeout(() => {
        if (done || pending) return;
        done = true;
        tx.oncomplete?.({ target: tx });
      });
    const tracker: Tracker = {
      begin: () => void pending++,
      end: () => {
        if (--pending === 0) settle();
      },
    };
    const store = storeFor(tracker);
    settle();
    return tx;
  };
  const db = {
    onclose: null as Handler,
    objectStoreNames: { contains: (name: string) => storeNames.has(name) },
    createObjectStore(name: string) {
      if (storeNames.size && !storeNames.has(name)) unsupported("a second object store");
      storeNames.add(name);
      return storeFor();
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
