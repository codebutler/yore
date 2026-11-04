/** Host-owned key/value maps. Enumeration is a snapshot, not indexed access. */
export interface KeyValueStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
  clear(): void;
  entries(prefix?: string): [string, string][];
}

export interface StorageChange {
  readonly key: string | null;
  /** This session's write, or an update made by another session. */
  readonly origin: "local" | "external";
}

export interface StorageHost {
  readonly local: KeyValueStorage;
  readonly session: KeyValueStorage;
  onLocalChange(listener: (change: StorageChange) => void): () => void;
}

let current: StorageHost | null = null;

export function storageHost(): StorageHost {
  if (!current) throw new Error("Desktop storage is not bound");
  return current;
}

/** Whether a host has bound storage yet (reading it before then throws). */
export function storageHostBound(): boolean {
  return current !== null;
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
