import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunSqliteFileHost } from "./backends/bun-sqlite-host.ts";
import {
  createMemoryRealFileRecords,
  createSqliteRealFileRecords,
  type RealFileRecord,
  type RealFileRecords,
} from "./real-file-records.ts";

let dir = "";
const opened: RealFileRecords[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "yore-real-records-"));
});
afterEach(async () => {
  for (const records of opened.splice(0)) records.close();
  await rm(dir, { recursive: true, force: true });
});

function sqlite(): RealFileRecords {
  const records = createSqliteRealFileRecords(join(dir, "files.sqlite3"), bunSqliteFileHost);
  opened.push(records);
  return records;
}

const record = (overrides: Partial<RealFileRecord>): RealFileRecord => ({
  device: 1,
  inode: 10,
  createdAt: 1.5,
  path: "/home/doc.txt",
  id: null,
  fields: null,
  receipt: null,
  ...overrides,
});

for (const [kind, open] of [
  ["memory", createMemoryRealFileRecords],
  ["sqlite", sqlite],
] as const)
  test(`${kind} records: one record per inode, one holder per id`, () => {
    const records = open();
    records.put(record({ id: "real:1:9", fields: { icon: "px-note" } }));
    expect(records.at(1, 10)).toEqual(record({ id: "real:1:9", fields: { icon: "px-note" } }));
    expect(records.byId("real:1:9")?.inode).toBe(10);
    expect(records.atPath("/home/doc.txt")).toHaveLength(1);
    // A save moves the id to the new inode; the old inode's record goes.
    records.put(record({ inode: 11, createdAt: 2.25, id: "real:1:9" }));
    expect(records.at(1, 10)).toBeNull();
    expect(records.byId("real:1:9")).toMatchObject({ inode: 11, createdAt: 2.25 });
    // Fields without an id, and an emptied record, which goes.
    records.put(record({ inode: 12, path: "/home/a.txt", fields: { x: 3 } }));
    expect(records.at(1, 12)?.fields).toEqual({ x: 3 });
    records.put(record({ inode: 12, path: "/home/a.txt" }));
    expect(records.at(1, 12)).toBeNull();
    // A folder moved: everything under it, and nothing beside it.
    records.put(record({ inode: 20, path: "/home/Folder/b.txt", id: "real:1:20" }));
    records.put(record({ inode: 21, path: "/home/Folder2/c.txt", id: "real:1:21" }));
    records.movePaths("/home/Folder", "/home/Moved");
    expect(records.at(1, 20)?.path).toBe("/home/Moved/b.txt");
    expect(records.at(1, 21)?.path).toBe("/home/Folder2/c.txt");
    records.movePaths("/home/doc.txt", "/home/.Trash/doc.txt");
    expect(records.byId("real:1:9")?.path).toBe("/home/.Trash/doc.txt");
    records.remove(1, 11);
    expect(records.byId("real:1:9")).toBeNull();
    // What copies left is told of by where it is by now.
    for (const path of ["/home/Moved/part", "/home/Moved2/part", "/home/Moved/part"])
      records.setUnfinished(path, true);
    records.movePaths("/home/Moved", "/home/Again");
    expect(records.unfinished().sort()).toEqual(["/home/Again/part", "/home/Moved2/part"]);
    records.setUnfinished("/home/Again/part", false);
    expect(records.unfinished()).toEqual(["/home/Moved2/part"]);
  });

test("sqlite records are shared by every connection, as by every app's process", () => {
  const a = sqlite();
  const b = sqlite();
  a.put(record({ id: "real:1:9" }));
  expect(b.byId("real:1:9")?.inode).toBe(10);
  b.put(record({ inode: 11, id: "real:1:9" }));
  expect(a.at(1, 10)).toBeNull();
  expect(a.byId("real:1:9")?.inode).toBe(11);
  a.close();
  expect(() => a.byId("real:1:9")).toThrow("closed");
  // Reopened: still there.
  expect(sqlite().byId("real:1:9")?.inode).toBe(11);
});
