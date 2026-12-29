import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateFolder } from "../../sdk/platform/native/private-folder.ts";
import { bunSqliteFileHost } from "../../sdk/system/files/internal/backends/bun-sqlite-host.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yore-private-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});
const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

test("a database and what SQLite puts beside it are the user's alone", () => {
  const path = join(root, "new.sqlite3");
  const database = bunSqliteFileHost.open(path, { create: true });
  database.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (x); INSERT INTO t VALUES (1)");
  expect(["", "-wal", "-shm"].map((end) => mode(path + end))).toEqual(["600", "600", "600"]);
  database.close();
});

test("one that was open to others is closed as it is opened", () => {
  const path = join(root, "old.sqlite3");
  const first = bunSqliteFileHost.open(path, { create: true });
  first.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (x); INSERT INTO t VALUES (7)");
  for (const end of ["", "-wal", "-shm"]) chmodSync(path + end, 0o644);
  const second = bunSqliteFileHost.open(path, { create: false });
  expect(second.query("SELECT x FROM t").get()).toEqual({ x: 7 });
  expect(["", "-wal", "-shm"].map((end) => mode(path + end))).toEqual(["600", "600", "600"]);
  first.close();
  second.close();
});

test("opening one again leaves the locks on it", () => {
  const path = join(root, "locked.sqlite3");
  const holder = bunSqliteFileHost.open(path, { create: true });
  holder.exec("CREATE TABLE t (x)");
  holder.exec("BEGIN EXCLUSIVE");
  bunSqliteFileHost.open(path, { create: true }).close();
  const other = Bun.spawnSync([
    process.execPath,
    "-e",
    `import { Database } from "bun:sqlite";
     try { new Database(${JSON.stringify(path)}).exec("BEGIN IMMEDIATE"); console.log("free"); }
     catch { console.log("locked"); }`,
  ]);
  expect(other.stdout.toString().trim()).toBe("locked");
  holder.close();
});

test("a database that is not there is not made unasked", () => {
  expect(() => bunSqliteFileHost.open(join(root, "none.sqlite3"), { create: false })).toThrow();
  expect(() => statSync(join(root, "none.sqlite3"))).toThrow();
});

test("a folder is made for the user alone, and one that was open is closed", () => {
  const made = join(root, "a/b");
  privateFolder(made);
  expect([mode(join(root, "a")), mode(made)]).toEqual(["700", "700"]);
  const old = join(root, "old");
  mkdirSync(old, { mode: 0o755 });
  writeFileSync(join(old, "kept"), "");
  privateFolder(old);
  expect([mode(old), mode(join(old, "kept"))]).toEqual(["700", "644"]);
});
