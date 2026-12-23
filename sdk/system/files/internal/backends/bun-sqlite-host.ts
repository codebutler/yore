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

type FileModes = {
  chmodSync(path: string, mode: number): void;
  closeSync(descriptor: number): void;
  mkdirSync(path: string, options: { recursive: boolean; mode: number }): void;
  openSync(path: string, flags: string, mode: number): number;
};

function fileModes(): FileModes {
  const host = globalThis as {
    process?: { getBuiltinModule?(name: "node:fs"): FileModes | undefined };
  };
  const modes = host.process?.getBuiltinModule?.("node:fs");
  if (!modes) throw new Error("Native SQLite needs the Bun runtime");
  return modes;
}

/** Makes the database file only this user can read, before anything is in it.
 *  (SQLite gives its log the same mode; one that is there already is put
 *  right too.) */
function makePrivate(path: string, folder: "private" | undefined): void {
  const fs = fileModes();
  if (folder) {
    const parent = path.slice(0, path.lastIndexOf("/"));
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    fs.chmodSync(parent, 0o700);
  }
  fs.closeSync(fs.openSync(path, "a", 0o600));
  for (const file of [path, `${path}-wal`, `${path}-shm`])
    try {
      fs.chmodSync(file, 0o600);
    } catch (error) {
      if (file === path || (error as { code?: unknown }).code !== "ENOENT") throw error;
    }
}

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

export const bunSqliteFileHost: SqliteFileHost = {
  open(path, { create, folder }) {
    if (create && path !== ":memory:") makePrivate(path, folder);
    return new NativeDatabase(path, { create, strict: true });
  },
  isDirectory: async (path) => (await runtime().file(path).stat()).isDirectory(),
  exists: (path) => runtime().file(path).exists(),
  remove: (path) => runtime().file(path).delete(),
  isBusy: (error) =>
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    (error.code === "SQLITE_BUSY" || error.code.startsWith("SQLITE_BUSY_")),
};
