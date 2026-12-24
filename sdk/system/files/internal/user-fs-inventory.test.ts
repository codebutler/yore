import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeSqliteUserFsStorage } from "./backends/native-sqlite-user-fs.ts";
import { USER_FS_ROOT_ID, type UserRecord } from "./user-fs-contract.ts";
import { inventoryUserFs } from "./user-fs-inventory.ts";
import { freshVersionState } from "./versions-policy.ts";

async function withStorage(
  run: (storage: ReturnType<typeof createNativeSqliteUserFsStorage>) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "yore-vfs-inventory-"));
  const storage = createNativeSqliteUserFsStorage({ rootDirectory: root });
  try {
    await run(storage);
  } finally {
    await storage.dispose();
    await rm(root, { recursive: true, force: true });
  }
}

test("inventories every SQLite inode and decodes historic content one version at a time", async () => {
  await withStorage(async (storage) => {
    await storage.ready();
    const folder: UserRecord = {
      id: "folder",
      parentId: USER_FS_ROOT_ID,
      name: "Documents",
      type: "folder",
      modifiedAt: 10,
    };
    const file: UserRecord = {
      id: "file",
      parentId: folder.id,
      name: "note.txt",
      type: "file",
      modifiedAt: 12,
      body: "current",
    };
    const vid = await storage.write(async (tx) => {
      await tx.putRecord(folder);
      await tx.putRecord(file);
      await tx.ledger.putState(freshVersionState(file.id, 12));
      return tx.addVersionSnapshot({
        recordId: file.id,
        ts: 11,
        size: 8,
        snapshot: { ...file, body: "previous" },
        reason: "checkpoint",
        label: "Before edit",
      });
    });
    const inventory = await inventoryUserFs(storage);
    expect(inventory.headers.map((record) => record.id)).toEqual([
      USER_FS_ROOT_ID,
      "file",
      "folder",
    ]);
    expect(inventory.versionIds).toEqual([vid]);
    expect(inventory.states.map((state) => state.recordId)).toEqual([file.id]);
    const records = [];
    for await (const record of inventory.records()) records.push(record);
    expect(records.map((record) => record.id)).toEqual([USER_FS_ROOT_ID, folder.id, file.id]);
    expect(records.find((record) => record.id === file.id)?.body).toBe("current");
    const versions = [];
    for await (const version of inventory.versions()) versions.push(version);
    expect(versions).toHaveLength(1);
    expect(versions[0]?.snapshot.body).toBe("previous");
    expect(versions[0]?.label).toBe("Before edit");
  });
});

test("rejects a session boundary pointing to another inode's version", async () => {
  await withStorage(async (storage) => {
    await storage.ready();
    const source: UserRecord = {
      id: "source",
      parentId: USER_FS_ROOT_ID,
      name: "source.txt",
      type: "file",
      modifiedAt: 1,
      body: "source",
    };
    const other: UserRecord = {
      id: "other",
      parentId: USER_FS_ROOT_ID,
      name: "other.txt",
      type: "file",
      modifiedAt: 1,
      body: "other",
    };
    const vid = await storage.write(async (tx) => {
      await tx.putRecord(source);
      await tx.putRecord(other);
      return tx.addVersionSnapshot({ recordId: source.id, ts: 1, size: 6, snapshot: source });
    });
    await storage.write((tx) =>
      tx.ledger.putSession({
        sid: "other-session",
        recordId: other.id,
        app: "text",
        implicit: false,
        startedAt: 1,
        endedAt: 2,
        lastWriteAt: 2,
        writes: 0,
        openVid: vid,
        closeVid: null,
        participants: [],
      }),
    );
    const inventory = await inventoryUserFs(storage);
    {
      expect(
        (async () => {
          for await (const _row of inventory.versions()) {
            // Cross-reference validation occurs as each version is read.
          }
        })(),
      ).rejects.toThrow("unknown inode");
      await Promise.resolve();
    }
  });
});

test("refuses an orphan inode instead of silently dropping it from a tree traversal", async () => {
  await withStorage(async (storage) => {
    await storage.ready();
    await storage.write((tx) =>
      tx.putRecord({
        id: "orphan",
        parentId: "missing",
        name: "lost.txt",
        type: "file",
        modifiedAt: 1,
        body: "keep me",
      }),
    );
    {
      expect(inventoryUserFs(storage)).rejects.toThrow("invalid parent");
      await Promise.resolve();
    }
    expect(
      (await storage.read((tx) => tx.allRecordHeaders())).some((row) => row.id === "orphan"),
    ).toBe(true);
  });
});

test("detects a new inode added during a transfer", async () => {
  await withStorage(async (storage) => {
    const inventory = await inventoryUserFs(storage);
    await storage.write((tx) =>
      tx.putRecord({
        id: "new",
        parentId: USER_FS_ROOT_ID,
        name: "new.txt",
        type: "file",
        modifiedAt: 1,
        body: "arrived late",
      }),
    );
    {
      expect(inventory.verifyUnchanged()).rejects.toThrow("changed during the export");
      await Promise.resolve();
    }
  });
});
