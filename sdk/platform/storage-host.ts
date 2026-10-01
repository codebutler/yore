/** The existing local/session key-value stores, supplied by the desktop host. */
export interface KeyValueStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
}

export interface StorageHost {
  readonly local: KeyValueStorage;
  readonly session: KeyValueStorage;
  onLocalChange(listener: (key: string | null) => void): () => void;
  /** Erase the host's databases for the existing explicit factory reset. */
  resetDatabases(): Promise<void>;
}

let current: StorageHost | null = null;

export function storageHost(): StorageHost {
  if (!current) throw new Error("Desktop storage is not bound");
  return current;
}

export function bindStorageHost(host: StorageHost): () => void {
  if (current) throw new Error("Desktop storage is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}
