import { access, stat, unlink } from "node:fs/promises";
import type {
  SqliteDatabase,
  SqliteFileHost,
  SqliteRow,
  SqliteStatement,
  SqliteValue,
} from "../../../sdk/system/files/internal/backends/sqlite-host.ts";

declare function yfsqErrorCode(): number;
declare function yfsqErrorLength(): number;
declare function yfsqErrorCopy(out: Uint8Array): void;
declare function yfsqOpen(path: string, create: number): bigint;
declare function yfsqClose(db: bigint): number;
declare function yfsqExec(db: bigint, sql: string): number;
declare function yfsqPrepare(db: bigint, sql: string): bigint;
declare function yfsqFinalize(statement: bigint): void;
declare function yfsqBindCount(statement: bigint): number;
declare function yfsqBindNull(statement: bigint, index: number): number;
declare function yfsqBindInteger(statement: bigint, index: number, value: bigint): number;
declare function yfsqBindNumber(statement: bigint, index: number, value: number): number;
declare function yfsqBindText(statement: bigint, index: number, value: string): number;
declare function yfsqBindBlob(statement: bigint, index: number, value: Uint8Array): number;
declare function yfsqStep(statement: bigint): number;
declare function yfsqColumnCount(statement: bigint): number;
declare function yfsqColumnNameLength(statement: bigint, index: number): number;
declare function yfsqColumnNameCopy(statement: bigint, index: number, out: Uint8Array): number;
declare function yfsqColumnType(statement: bigint, index: number): number;
declare function yfsqColumnInteger(statement: bigint, index: number): bigint;
declare function yfsqColumnNumber(statement: bigint, index: number): number;
declare function yfsqColumnSize(statement: bigint, index: number): number;
declare function yfsqColumnCopy(statement: bigint, index: number, out: Uint8Array): number;
declare function yfsqChanges(db: bigint): bigint;
declare function yfsqLastInsertRowid(db: bigint): bigint;

class SqliteError extends Error {
  constructor(
    message: string,
    readonly sqliteCode: number,
  ) {
    super(message);
  }
}

function failure(): SqliteError {
  const code = yfsqErrorCode();
  const bytes = new Uint8Array(yfsqErrorLength());
  yfsqErrorCopy(bytes);
  return new SqliteError(new TextDecoder().decode(bytes), code);
}

function check(code: number): number {
  if (code < 0) throw failure();
  return code;
}

function integer(value: bigint): number | bigint {
  return value >= -9007199254740991n && value <= 9007199254740991n ? Number(value) : value;
}

function readRow(statement: bigint): SqliteRow {
  // SQL column names are data, including __proto__ and constructor.
  // This newly allocated empty dictionary is owned here; decoded SQL values populate it below.
  const row = Object.create(null) as SqliteRow;
  for (let index = 0; index < yfsqColumnCount(statement); index++) {
    const nameBytes = new Uint8Array(yfsqColumnNameLength(statement, index));
    check(yfsqColumnNameCopy(statement, index, nameBytes));
    const name = new TextDecoder().decode(nameBytes);
    const type = yfsqColumnType(statement, index);
    let value: SqliteValue;
    if (type === 1) value = integer(yfsqColumnInteger(statement, index));
    else if (type === 2) value = yfsqColumnNumber(statement, index);
    else if (type === 3 || type === 4) {
      const bytes = new Uint8Array(yfsqColumnSize(statement, index));
      check(yfsqColumnCopy(statement, index, bytes));
      value = type === 3 ? new TextDecoder().decode(bytes) : bytes;
    } else if (type === 5) value = null;
    else throw new Error(`Invalid SQLite column type ${String(type)}`);
    row[name] = value;
  }
  return row;
}

/** No statements escape an operation. In particular, a held query descriptor
 * neither keeps a connection open nor admits work after close. */
export function openScriptcSqlite(path: string, options: { create: boolean }): SqliteDatabase {
  const database = yfsqOpen(path, options.create ? 1 : 0);
  if (database === 0n) throw failure();
  let closed = false;
  function admit() {
    if (closed) throw new Error("SQLite database is closed");
  }
  function prepare(sql: string, bindings: SqliteValue[]): bigint {
    admit();
    const statement = yfsqPrepare(database, sql);
    if (statement === 0n) throw failure();
    try {
      if (yfsqBindCount(statement) !== bindings.length) {
        throw new TypeError("SQLite binding count does not match statement");
      }
      for (let offset = 0; offset < bindings.length; offset++) {
        const value = bindings[offset];
        const index = offset + 1;
        if (value === null) check(yfsqBindNull(statement, index));
        else if (typeof value === "string") check(yfsqBindText(statement, index, value));
        else if (typeof value === "number") check(yfsqBindNumber(statement, index, value));
        else if (typeof value === "bigint") {
          if (value < -9223372036854775808n || value > 9223372036854775807n) {
            throw new RangeError("SQLite integer is outside the signed 64-bit range");
          }
          check(yfsqBindInteger(statement, index, value));
        } else if (value instanceof Uint8Array) check(yfsqBindBlob(statement, index, value));
        else throw new TypeError("Invalid SQLite binding");
      }
      return statement;
    } catch (error) {
      yfsqFinalize(statement);
      throw error;
    }
  }
  return {
    query(sql: string): SqliteStatement {
      admit();
      // Match the Bun host's immediate SQL validation without retaining a
      // native statement across calls or connection shutdown.
      const validation = yfsqPrepare(database, sql);
      if (validation === 0n) throw failure();
      yfsqFinalize(validation);
      return {
        get(...bindings: SqliteValue[]): SqliteRow | null {
          const statement = prepare(sql, bindings);
          try {
            return check(yfsqStep(statement)) === 1 ? readRow(statement) : null;
          } finally {
            yfsqFinalize(statement);
          }
        },
        all(...bindings: SqliteValue[]): SqliteRow[] {
          const statement = prepare(sql, bindings);
          try {
            const rows: SqliteRow[] = [];
            while (check(yfsqStep(statement)) === 1) rows.push(readRow(statement));
            return rows;
          } finally {
            yfsqFinalize(statement);
          }
        },
        run(...bindings: SqliteValue[]) {
          const statement = prepare(sql, bindings);
          try {
            while (check(yfsqStep(statement)) === 1) {
              /* Drain RETURNING rows. */
            }
            return {
              changes: Number(yfsqChanges(database)),
              lastInsertRowid: integer(yfsqLastInsertRowid(database)),
            };
          } finally {
            yfsqFinalize(statement);
          }
        },
      };
    },
    exec(sql) {
      admit();
      check(yfsqExec(database, sql));
    },
    close() {
      if (closed) return;
      check(yfsqClose(database));
      closed = true;
    },
  };
}

export const scriptcSqliteFileHost: SqliteFileHost = {
  open: openScriptcSqlite,
  isDirectory: async (path) => (await stat(path)).isDirectory(),
  async exists(path) {
    try {
      await access(path);
      return true;
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return false;
      }
      throw error;
    }
  },
  remove: unlink,
  isBusy: (error) => error instanceof SqliteError && error.sqliteCode === 5,
  isFull: (error) => error instanceof SqliteError && error.sqliteCode === 13,
};
