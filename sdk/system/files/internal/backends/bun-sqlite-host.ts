// Bun-only realization of the native SQLite/file primitives. The browser
// typecheck deliberately has no Bun or Node ambient declarations.
// @ts-expect-error -- resolved only by the pinned Bun native runtime.
import { Database as BunSqliteDatabase } from "bun:sqlite";
import type { SqliteDatabase, SqliteFileHost } from "./sqlite-host.ts";

type SqliteConstructor = new (
  path: string,
  options: { create: boolean; strict: boolean },
) => SqliteDatabase;
const NativeDatabase = BunSqliteDatabase as unknown as SqliteConstructor;

type NativeFileRuntime = {
  file(path: string): {
    stat(): Promise<{ isDirectory(): boolean }>;
    exists(): Promise<boolean>;
    delete(): Promise<void>;
  };
};

function runtime() {
  const nativeRuntime = (globalThis as { Bun?: NativeFileRuntime }).Bun;
  if (!nativeRuntime) throw new Error("Native SQLite userFS requires the Bun runtime");
  return nativeRuntime;
}

type NodeFiles = {
  chmodSync(path: string, mode: number): void;
  closeSync(file: number): void;
  mkdirSync(path: string, options: { recursive: boolean; mode: number }): void;
  openSync(path: string, flags: string, mode: number): number;
};
const files = (
  globalThis as unknown as { process: { getBuiltinModule(name: "node:fs"): NodeFiles } }
).process.getBuiltinModule("node:fs");
const OWNER_ONLY = 0o600;

/** Makes a folder that only the user can look into, or closes one that is there. */
function makePrivateFolder(path: string): void {
  files.mkdirSync(path, { recursive: true, mode: 0o700 });
  files.chmodSync(path, 0o700);
}

/** Keeps a database to its user: they hold keys, messages and addresses. What
 *  SQLite puts beside it later takes the database's own mode; what is there
 *  from before is closed too. */
function keepPrivate(path: string, create: boolean): void {
  if (path === ":memory:" || path === "") return;
  try {
    // Only a new one ("x"): to close a file this process has open drops the
    // locks SQLite holds on it.
    if (create) files.closeSync(files.openSync(path, "ax", OWNER_ONLY));
  } catch {
    // It is there, or SQLite says what is wrong.
  }
  for (const each of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`])
    try {
      files.chmodSync(each, OWNER_ONLY);
    } catch {
      // Not there, or on a drive that keeps no modes.
    }
}

/** Whether SQLite answered `code`, or a closer one of its kind. */
const failedWith = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string" &&
  (error.code === code || error.code.startsWith(`${code}_`));

export const bunSqliteFileHost: SqliteFileHost = {
  open(path, { create, folder }) {
    if (create && folder) makePrivateFolder(path.slice(0, path.lastIndexOf("/")));
    keepPrivate(path, create);
    return new NativeDatabase(path, { create, strict: true });
  },
  isDirectory: async (path) => (await runtime().file(path).stat()).isDirectory(),
  exists: (path) => runtime().file(path).exists(),
  remove: (path) => runtime().file(path).delete(),
  isBusy: (error) => failedWith(error, "SQLITE_BUSY"),
  isFull: (error) => failedWith(error, "SQLITE_FULL"),
};
