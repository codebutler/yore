/** Durable, transactional storage for shared services. Store names and keys
 * are logical identifiers; only host adapters know IndexedDB or SQLite. */
export type ServiceDatabaseName = "nostr" | "web";
export type ServiceStoreName = "uploads" | "kv" | "kv-versions";

export interface ServiceStorageTransaction {
  get(store: ServiceStoreName, key: string): Promise<unknown | null>;
  put(store: ServiceStoreName, key: string, value: unknown): Promise<void>;
  delete(store: ServiceStoreName, key: string): Promise<void>;
  clear(store: ServiceStoreName): Promise<void>;
  entries(store: ServiceStoreName): Promise<[string, unknown][]>;
}

export interface ServiceStorageHost {
  /** The transaction handle is valid only while its callback is running.
   * Await its operations directly; browser IndexedDB commits when a callback
   * yields to unrelated asynchronous work with no pending store request. */
  transaction<T>(
    database: ServiceDatabaseName,
    stores: readonly ServiceStoreName[],
    mode: "readonly" | "readwrite",
    operation: (transaction: ServiceStorageTransaction) => Promise<T>,
  ): Promise<T>;
}

let current: ServiceStorageHost | null = null;

export function serviceStorageHost(): ServiceStorageHost {
  if (!current) throw new Error("Service storage is not bound");
  return current;
}

export function bindServiceStorageHost(host: ServiceStorageHost): () => void {
  if (current) throw new Error("Service storage is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}
