import type {
  SqliteFileHost,
  SqliteRow,
} from "../../sdk/system/files/internal/backends/sqlite-host.ts";

type StoredValue = string | Uint8Array;
type Mode = "readonly" | "readwrite";

export interface RecordTransaction<T> {
  get(scope: readonly string[], key: string): T | null;
  put(scope: readonly string[], key: string, value: T): void;
  delete(scope: readonly string[], key: string): void;
  clear(scope: readonly string[]): void;
  entries(scope: readonly string[]): Array<[string, T]>;
}

/** SQLite mechanics shared by native host contracts. Schema/codec descriptors
 * retain existing on-disk layouts; domain validation belongs to each contract. */
export interface RecordStoreOptions<T> {
  path: string;
  table: string;
  scope?: readonly string[];
  valueType: "TEXT" | "BLOB";
  encoding?: string;
  encode(value: T): StoredValue;
  decode(value: StoredValue): T;
  name: string;
  transactionName?: string;
}

export function createSqliteRecordStore<T>(
  options: RecordStoreOptions<T> & { host: SqliteFileHost },
) {
  const { table, encoding } = options;
  const scope = options.scope ?? [];
  for (const identifier of [table, ...scope])
    if (!/^[a-z_]+$/.test(identifier)) throw new TypeError("Invalid record schema identifier");
  const keys = [...scope, "key"];
  const columns = [...keys, ...(encoding ? ["encoding"] : []), "value"];
  const where = keys.map((key) => `${key}=?`).join(" AND ");
  const within = scope.length ? ` WHERE ${scope.map((key) => `${key}=?`).join(" AND ")}` : "";
  const database = options.host.open(options.path, { create: true });
  try {
    database.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS ${table} (
      ${keys.map((key) => `${key} TEXT NOT NULL`).join(",")},
      ${encoding ? "encoding TEXT NOT NULL," : ""}
      value ${options.valueType} NOT NULL, PRIMARY KEY(${keys.join(",")}))`);
  } catch (error) {
    database.close();
    throw error;
  }
  const get = database.query(
    `SELECT ${encoding ? "encoding," : ""}value FROM ${table} WHERE ${where}`,
  );
  const put = database.query(`INSERT INTO ${table}(${columns.join(",")})
    VALUES(${columns.map(() => "?").join(",")}) ON CONFLICT(${keys.join(",")})
    DO UPDATE SET ${encoding ? "encoding=excluded.encoding," : ""}value=excluded.value`);
  const remove = database.query(`DELETE FROM ${table} WHERE ${where}`);
  const clear = database.query(`DELETE FROM ${table}${within}`);
  const entries = database.query(
    `SELECT key,${encoding ? "encoding," : ""}value FROM ${table}${within} ORDER BY key`,
  );
  function decode(row: SqliteRow): T {
    if (encoding && row.encoding !== encoding)
      throw new Error(`Unsupported ${options.name.toLowerCase()} encoding`);
    const value = row.value;
    if (typeof value !== "string" && !(value instanceof Uint8Array))
      throw new TypeError(`Invalid ${options.name.toLowerCase()} stored value`);
    return options.decode(value);
  }
  let disposed = false;
  let pending = 0;
  let active = false;
  let queue: Promise<unknown> = Promise.resolve();
  let closing: Promise<void> | null = null;
  const transactionName = options.transactionName ?? "Record transaction";
  function live() {
    if (disposed) throw new Error(`${options.name} disposed`);
  }
  function begin(mode: Mode) {
    if (active) throw new Error("Record transaction already active");
    database.exec(mode === "readwrite" ? "BEGIN IMMEDIATE" : "BEGIN");
    active = true;
    let admitting = true;
    function access(values: readonly string[], write = false) {
      if (!admitting) throw new Error(`${transactionName} has ended`);
      if (values.length !== scope.length) throw new TypeError("Invalid record scope");
      if (write && mode !== "readwrite") throw new TypeError(`${transactionName} is readonly`);
    }
    const records: RecordTransaction<T> = {
      get(values, key) {
        access(values);
        const row = get.get(...values, key);
        return row ? decode(row) : null;
      },
      put(values, key, value) {
        access(values, true);
        put.run(...values, key, ...(encoding ? [encoding] : []), options.encode(value));
      },
      delete(values, key) {
        access(values, true);
        remove.run(...values, key);
      },
      clear(values) {
        access(values, true);
        clear.run(...values);
      },
      entries(values) {
        access(values);
        return entries.all(...values).map((row): [string, T] => {
          const key = row.key;
          if (typeof key !== "string") throw new TypeError("Invalid stored record key");
          return [key, decode(row)];
        });
      },
    };
    return {
      records,
      end() {
        admitting = false;
        active = false;
      },
    };
  }
  function rollback(error: unknown): never {
    try {
      database.exec("ROLLBACK");
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], `${transactionName} and rollback failed`);
    }
    throw error;
  }
  return {
    transaction<R>(mode: Mode, operation: (records: RecordTransaction<T>) => R): R {
      live();
      if (pending) throw new Error("Record transactions are queued");
      const tx = begin(mode);
      try {
        const result = operation(tx.records);
        if (result instanceof Promise)
          throw new TypeError("Use transactionAsync for async operations");
        tx.end();
        database.exec("COMMIT");
        return result;
      } catch (error) {
        tx.end();
        return rollback(error);
      }
    },
    transactionAsync<R>(
      mode: Mode,
      operation: (records: RecordTransaction<T>) => Promise<R>,
    ): Promise<R> {
      try {
        live();
      } catch (error) {
        return Promise.reject(error);
      }
      pending++;
      const work = queue.then(async () => {
        const tx = begin(mode);
        try {
          const result = await operation(tx.records);
          tx.end();
          database.exec("COMMIT");
          return result;
        } catch (error) {
          tx.end();
          return rollback(error);
        }
      });
      queue = work.then(
        () => {
          pending--;
        },
        () => {
          pending--;
        },
      );
      return work;
    },
    dispose() {
      if (disposed) return;
      if (pending || active) throw new Error("Record transactions still active");
      database.close();
      disposed = true;
    },
    disposeAsync(): Promise<void> {
      if (closing) return closing;
      if (disposed) return Promise.resolve();
      disposed = true;
      closing = queue.then(() => database.close());
      return closing;
    },
  };
}
