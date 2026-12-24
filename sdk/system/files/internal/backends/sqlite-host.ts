// Private native storage mechanics. Inode, codec, schema, transaction and
// abandoned-session policy stay in sqlite-user-fs.ts and sqlite-owner.ts.
export type SqliteValue = string | number | bigint | Uint8Array | null;
export type SqliteRow = Record<string, SqliteValue>;

export interface SqliteStatement {
  // Each operation supplies its complete positional bindings. Retaining a
  // previous call's bindings is not part of this storage contract.
  get(...bindings: SqliteValue[]): SqliteRow | null;
  all(...bindings: SqliteValue[]): SqliteRow[];
  run(...bindings: SqliteValue[]): { changes: number; lastInsertRowid: number | bigint };
}

export interface SqliteDatabase {
  query(sql: string): SqliteStatement;
  exec(sql: string): void;
  close(): void;
}

export interface SqliteFileHost {
  open(path: string, options: { create: boolean }): SqliteDatabase;
  isDirectory(path: string): Promise<boolean>;
  exists(path: string): Promise<boolean>;
  remove(path: string): Promise<void>;
  isBusy(error: unknown): boolean;
  /** Whether a write failed because the disk, or the database, is full. */
  isFull(error: unknown): boolean;
}
