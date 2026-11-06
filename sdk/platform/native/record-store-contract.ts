export type RecordMode = "readonly" | "readwrite";

export interface RecordTransaction<T> {
  get(scope: readonly string[], key: string): T | null;
  put(scope: readonly string[], key: string, value: T): void;
  delete(scope: readonly string[], key: string): void;
  clear(scope: readonly string[]): void;
  entries(scope: readonly string[]): Array<[string, T]>;
}

/** Synchronous record owner, independent of SQLite's runtime binding.
 * Callback results are ignored (returned Promises are rejected). Callers keep
 * typed results in their own scope instead of an erased generic return slot. */
export interface RecordStore<T> {
  transaction(mode: RecordMode, operation: (records: RecordTransaction<T>) => unknown): void;
  dispose(): void;
}
