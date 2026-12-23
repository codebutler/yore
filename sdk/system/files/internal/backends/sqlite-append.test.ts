// What a growing file costs on the native Home: each piece is stored once, and
// what is stored already is neither written nor read again for the next one.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVfsInstance, type VfsInstance } from "../vfs-instance.ts";
import { bunSqliteFileHost } from "./bun-sqlite-host.ts";
import type { SqliteFileHost, SqliteValue } from "./sqlite-host.ts";
import { createSqliteUserFs } from "./sqlite-user-fs.ts";

const PIECE = 64 * 1024;
let root = "";
let vfs: VfsInstance;
/** Bytes of content that went into the database, and that came out of it. */
let stored = 0;
let read = 0;
/** Rows that were made, changed or taken away. */
let rows = 0;
/** No more content fits. */
let isFull = false;

const bytesIn = (values: readonly SqliteValue[]) =>
  values.reduce<number>((sum, it) => sum + (it instanceof Uint8Array ? it.length : 0), 0);
const counting: SqliteFileHost = {
  ...bunSqliteFileHost,
  open(path, options) {
    const database = bunSqliteFileHost.open(path, options);
    return {
      exec: (sql) => {
        database.exec(sql);
      },
      close: () => {
        database.close();
      },
      query(sql) {
        const statement = database.query(sql);
        return {
          run(...bindings) {
            const bytes = bytesIn(bindings);
            if (isFull && bytes > 0) throw new Error("database or disk is full");
            stored += bytes;
            const result = statement.run(...bindings);
            rows += result.changes;
            return result;
          },
          get(...bindings) {
            const row = statement.get(...bindings);
            if (row) read += bytesIn(Object.values(row));
            return row;
          },
          all(...bindings) {
            const found = statement.all(...bindings);
            for (const row of found) read += bytesIn(Object.values(row));
            return found;
          },
        };
      },
    };
  },
};
const open = async () => {
  vfs = createVfsInstance({ userFs: createSqliteUserFs({ rootDirectory: root, host: counting }) });
  await vfs.init();
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "yore-append-"));
  await open();
  stored = read = rows = 0;
  isFull = false;
});
afterEach(async () => {
  await vfs.dispose();
  rmSync(root, { recursive: true, force: true });
});

/** As it is on the disk, not in memory. */
const reopen = async () => {
  await vfs.dispose();
  await open();
};
const piece = (n: number) => new Uint8Array(PIECE).fill(n + 1);
const pieces = (count: number) => {
  const all = new Uint8Array(count * PIECE);
  for (let n = 0; n < count; n++) all.set(piece(n), n * PIECE);
  return all;
};
const content = async (path: string) =>
  new Uint8Array(await (await vfs.readBlob(path)).arrayBuffer());

test("each piece of a growing file is stored once", async () => {
  const file = await vfs.openWrite("/Home/a.bin");
  for (let n = 0; n < 40; n++) {
    await file.write(piece(n));
    expect(stored).toBe((n + 1) * PIECE);
    // Only the piece itself, which is compared with what was sent.
    expect(read).toBe((n + 1) * PIECE);
    // The file, the piece, and that it is the file's.
    if (n > 0) expect(rows).toBe(3);
    rows = 0;
  }
  await file.close();
  expect(await content("/Home/a.bin")).toEqual(pieces(40));
  await reopen();
  expect(await content("/Home/a.bin")).toEqual(pieces(40));
});

test("one that is stored in steps, gone on with, and cut", async () => {
  const steps = await vfs.openWrite("/Home/a.bin", { deferPersistence: true });
  for (let n = 0; n < 30; n++) {
    await steps.write(piece(n));
    // The next piece comes while the ones before it are stored.
    if (n % 10 === 9) void steps.flush();
  }
  await steps.close();
  expect(stored).toBe(30 * PIECE);
  const more = await vfs.openWrite("/Home/a.bin", { append: true });
  read = 0;
  for (let n = 30; n < 40; n++) await more.write(piece(n));
  expect(stored).toBe(40 * PIECE);
  expect(read).toBe(10 * PIECE);
  // Only the part that is cut is another one now.
  await more.truncate(35 * PIECE + 10);
  expect(stored).toBe(40 * PIECE + 10);
  await more.write(piece(35).subarray(10));
  await more.close();
  await reopen();
  expect(await content("/Home/a.bin")).toEqual(pieces(36));
});

test("a file that is removed or replaced meanwhile is whole again after the next piece", async () => {
  const file = await vfs.openWrite("/Home/a.bin");
  for (let n = 0; n < 3; n++) await file.write(piece(n));
  await vfs.remove("/Home/a.bin");
  await file.write(piece(3));
  expect(await content("/Home/a.bin")).toEqual(pieces(4));
  await vfs.write("/Home/a.bin", { type: "file", blob: new Blob(["other"]) });
  await file.write(piece(4));
  await file.close();
  await reopen();
  expect(await content("/Home/a.bin")).toEqual(pieces(5));
});

test("what was given is stored as it was then", async () => {
  // A Blob of a file changes with the file; what was stored does not.
  const path = join(root, "real.txt");
  await Bun.write(path, "first words");
  const given = Bun.file(path).slice(0, 11);
  const file = await vfs.openWrite("/Home/a.txt");
  await file.write(given);
  await Bun.write(path, "other words");
  expect(new TextDecoder().decode(await content("/Home/a.txt"))).toBe("first words");
  await file.write(new Blob([", and more"]));
  await file.close();
  expect(new TextDecoder().decode(await content("/Home/a.txt"))).toBe("first words, and more");
});

test("a piece that finds no room is not in the file, and the ones before it are", async () => {
  const file = await vfs.openWrite("/Home/a.bin");
  await file.write(piece(0));
  isFull = true;
  const heard = await file.write(piece(7)).then(
    () => "",
    (error: unknown) => String(error),
  );
  expect(heard).toContain("disk is full");
  isFull = false;
  expect(file.size).toBe(PIECE);
  stored = 0;
  await file.write(piece(1));
  await file.close();
  expect(stored).toBe(PIECE);
  await reopen();
  expect(await content("/Home/a.bin")).toEqual(pieces(2));
});
