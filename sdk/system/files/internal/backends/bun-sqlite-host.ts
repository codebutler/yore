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

/** Whether SQLite answered `code`, or a closer one of its kind. */
const failedWith = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string" &&
  (error.code === code || error.code.startsWith(`${code}_`));

export const bunSqliteFileHost: SqliteFileHost = {
  open: (path, { create }) => new NativeDatabase(path, { create, strict: true }),
  isDirectory: async (path) => (await runtime().file(path).stat()).isDirectory(),
  exists: (path) => runtime().file(path).exists(),
  remove: (path) => runtime().file(path).delete(),
  isBusy: (error) => failedWith(error, "SQLITE_BUSY"),
  isFull: (error) => failedWith(error, "SQLITE_FULL"),
};
