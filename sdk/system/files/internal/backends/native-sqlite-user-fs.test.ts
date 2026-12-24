import { rejects } from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";

import { defineUserFsConformance } from "../user-fs-conformance.test.ts";
import {
  USER_FS_ROOT_ID,
  UserFsTransactionInactiveError,
  type UserFsReadTransaction,
} from "../user-fs-contract.ts";
import {
  NATIVE_SQLITE_USER_FS_DATABASE_FILE,
  createNativeSqliteUserFs,
  createNativeSqliteUserFsStorage,
} from "./native-sqlite-user-fs.ts";
import { bunSqliteFileHost } from "./bun-sqlite-host.ts";
import { createSqliteUserFsStorage } from "./sqlite-user-fs.ts";

const artifactRoot = mkdtempSync(join(tmpdir(), "yore-native-sqlite-user-fs-tests-"));
let rootSequence = 0;

function newRoot(label: string) {
  const root = `${artifactRoot}/${String(++rootSequence).padStart(2, "0")}-${label}`;
  mkdirSync(root);
  return root;
}

function databasePath(root: string) {
  return `${root}/${NATIVE_SQLITE_USER_FS_DATABASE_FILE}`;
}

async function rejectionReason(operation: Promise<unknown>) {
  const missing = Symbol("missing rejection");
  let reason: unknown = missing;
  try {
    await operation;
  } catch (error) {
    reason = error;
  }
  expect(reason).not.toBe(missing);
  return reason;
}

afterAll(() => {
  console.info(`native SQLite userFS artifacts preserved at ${artifactRoot}`);
});

defineUserFsConformance("native SQLite", () =>
  createNativeSqliteUserFs({ rootDirectory: newRoot("conformance") }),
);

test("a new Home that another program opens at the same moment opens in both", async () => {
  const other = newRoot("opened-elsewhere");
  const elsewhere = createNativeSqliteUserFsStorage({ rootDirectory: other });
  await elsewhere.ready();
  await elsewhere.dispose();
  const rows = new Database(databasePath(other), { readonly: true });
  const made = rows.query("SELECT * FROM records").all() as Record<string, string>[];
  rows.close();
  expect(made).toHaveLength(1);

  const root = newRoot("opened-together");
  let raced = 0;
  const storage = createSqliteUserFsStorage({
    rootDirectory: root,
    host: {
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
              all: (...bindings) => statement.all(...bindings),
              run: (...bindings) => statement.run(...bindings),
              get(...bindings) {
                const row = statement.get(...bindings);
                if (row || !sql.includes("FROM records") || raced++) return row;
                // The other program makes the root between the look and the write.
                const theirs = new Database(path);
                const [record] = made;
                const names = Object.keys(record ?? {});
                theirs
                  .query(
                    `INSERT INTO records(${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
                  )
                  .run(...Object.values(record ?? {}));
                theirs.close();
                return row;
              },
            };
          },
        };
      },
    },
  });
  try {
    await storage.ready();
    expect(raced).toBe(1);
    expect((await storage.read((tx) => tx.getRecord(USER_FS_ROOT_ID)))?.type).toBe("folder");
  } finally {
    await storage.dispose();
  }
});

test("a write there is no room for says so, and what was there stays", async () => {
  let full = () => {};
  const storage = createSqliteUserFsStorage({
    rootDirectory: newRoot("full"),
    host: {
      ...bunSqliteFileHost,
      open(path, options) {
        const database = bunSqliteFileHost.open(path, options);
        // Not the database that only says whose the store is.
        if (!path.endsWith(NATIVE_SQLITE_USER_FS_DATABASE_FILE)) return database;
        full = () => {
          const pages = Number(database.query("PRAGMA page_count").get()?.page_count);
          database.exec(`PRAGMA max_page_count = ${String(pages + 2)}`);
        };
        return database;
      },
    },
  });
  const file = (id: string, body: string) => ({
    id,
    parentId: USER_FS_ROOT_ID,
    name: id,
    type: "file",
    modifiedAt: 1,
    body,
  });
  try {
    await storage.ready();
    await storage.write((tx) => tx.putRecord(file("small", "kept")));
    full();
    const reason = await rejectionReason(
      storage.write((tx) => tx.putRecord(file("big", "x".repeat(1_000_000)))),
    );
    expect(reason).toMatchObject({
      code: "ENOSPC",
      message: "There is no more room on this disk.",
    });
    expect(await storage.read((tx) => tx.getRecord("big"))).toBeNull();
    expect(await storage.read((tx) => tx.getRecord("small"))).toMatchObject({ body: "kept" });
    // It goes on with what fits.
    await storage.write((tx) => tx.putRecord(file("small", "again")));
  } finally {
    await storage.dispose();
  }
});

describe("native SQLite userFS codec", () => {
  test("imports historic versions with their IDs, bytes, and session references intact", async () => {
    const root = newRoot("import-version-id");
    const storage = createNativeSqliteUserFsStorage({ rootDirectory: root });
    await storage.ready();
    const live = {
      id: "document",
      parentId: USER_FS_ROOT_ID,
      name: "draft.txt",
      type: "file",
      modifiedAt: 200,
      body: "new",
    };
    const historic = {
      ...live,
      modifiedAt: 100,
      body: "old",
      forks: { rsrc: new Blob([new Uint8Array([1, 2, 3])], { type: "application/x-fork" }) },
    };
    try {
      await storage.write((tx) => tx.putRecord(live));
      await storage.importVersionSnapshot({
        vid: 41,
        recordId: live.id,
        ts: 100,
        size: 3,
        snapshot: historic,
        session: "session-1",
        reason: "checkpoint",
        label: "Before rewrite",
      });
      await storage.write(async (tx) => {
        await tx.ledger.putSession({
          sid: "session-1",
          recordId: live.id,
          app: "text",
          implicit: false,
          startedAt: 100,
          endedAt: 200,
          lastWriteAt: 200,
          writes: 1,
          openVid: 41,
          closeVid: 41,
          participants: [],
        });
        await tx.ledger.putState({
          recordId: live.id,
          rev: 1,
          capturedRev: 0,
          capturedVid: 41,
          lastSid: "session-1",
          lastWriteAt: 200,
          burstStart: 100,
        });
      });

      {
        expect(
          storage.importVersionSnapshot({
            vid: 41,
            recordId: live.id,
            ts: 101,
            size: 4,
            snapshot: { ...historic, body: "oops" },
          }),
        ).rejects.toThrow();
        await Promise.resolve();
      }
      {
        expect(
          storage.importVersionSnapshot({
            vid: 42,
            recordId: live.id,
            ts: 101,
            size: 4,
            snapshot: { ...historic, id: "wrong" },
          }),
        ).rejects.toThrow("does not match");
        await Promise.resolve();
      }
    } finally {
      await storage.dispose();
    }

    const reopened = createNativeSqliteUserFsStorage({ rootDirectory: root });
    try {
      await reopened.ready();
      const saved = await reopened.read(async (tx) => ({
        version: await tx.getVersion(41),
        session: await tx.ledger.getSession("session-1"),
        state: await tx.ledger.getState(live.id),
      }));
      expect(saved.version?.vid).toBe(41);
      expect(saved.version?.label).toBe("Before rewrite");
      expect(saved.version?.snapshot.body).toBe("old");
      const fork = saved.version?.snapshot.forks?.rsrc as Blob;
      expect(fork.type).toBe("application/x-fork");
      expect([...new Uint8Array(await fork.arrayBuffer())]).toEqual([1, 2, 3]);
      expect(saved.session?.openVid).toBe(41);
      expect(saved.state?.capturedVid).toBe(41);
      const nextId = await reopened.write((tx) =>
        tx.addVersionSnapshot({
          recordId: live.id,
          ts: 201,
          size: 3,
          snapshot: live,
        }),
      );
      expect(nextId).toBe(42);
      const sql = new Database(databasePath(root), { readonly: true, strict: true });
      expect(sql.query("SELECT COUNT(*) AS n FROM versions").get()).toEqual({ n: 2 });
      expect(sql.query("SELECT COUNT(*) AS n FROM blobs").get()).toEqual({ n: 1 });
      expect(sql.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
      sql.close();
    } finally {
      await reopened.dispose();
    }
  });

  test("round-trips finite plain values, arrays, undefined, negative zero, and Blob metadata", async () => {
    const root = newRoot("codec-values");
    const fs = createNativeSqliteUserFs({ rootDirectory: root });
    try {
      await fs.init();
      await fs.write("/value", {
        type: "file",
        body: "text",
        options: {
          enabled: true,
          missing: undefined,
          empty: null,
          negativeZero: -0,
          values: [1, "two", false],
        },
        blob: new Blob([new Uint8Array([5, 4, 3])], { type: "application/x-yore-test" }),
      });
      const record = await fs.read("/value");
      const options = record.options as Record<string, unknown>;
      expect(options).toEqual({
        enabled: true,
        missing: undefined,
        empty: null,
        negativeZero: -0,
        values: [1, "two", false],
      });
      expect(Object.is(options.negativeZero, -0)).toBe(true);
      const blob = record.blob as Blob;
      expect(blob.type).toBe("application/x-yore-test");
      expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([5, 4, 3]);
    } finally {
      await fs.dispose();
    }
  });

  test("rejects unsupported values and cyclic or shared graphs explicitly", async () => {
    const root = newRoot("codec-rejections");
    const fs = createNativeSqliteUserFs({ rootDirectory: root });
    try {
      await fs.init();
      {
        expect(fs.write("/date", { type: "file", value: new Date() })).rejects.toThrow(
          "does not support a non-plain object",
        );
        await Promise.resolve();
      }
      {
        expect(fs.write("/buffer", { type: "file", value: new ArrayBuffer(2) })).rejects.toThrow(
          "does not support a non-plain object",
        );
        await Promise.resolve();
      }
      {
        expect(fs.write("/nan", { type: "file", value: Number.NaN })).rejects.toThrow(
          "does not support a non-finite number",
        );
        await Promise.resolve();
      }
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      {
        expect(fs.write("/cycle", { type: "file", value: cyclic })).rejects.toThrow(
          "does not support a cyclic or shared object graph",
        );
        await Promise.resolve();
      }
      const shared = { value: 1 };
      {
        expect(fs.write("/shared", { type: "file", a: shared, b: shared })).rejects.toThrow(
          "does not support a cyclic or shared object graph",
        );
        await Promise.resolve();
      }
      expect(await fs.list("/")).toEqual([]);
    } finally {
      await fs.dispose();
    }
  });

  test("rejects array accessors, subclasses, and custom properties without invoking them", async () => {
    const root = newRoot("array-shapes");
    const fs = createNativeSqliteUserFs({ rootDirectory: root });
    try {
      await fs.init();
      let getterCalls = 0;
      const accessor: unknown[] = [];
      Object.defineProperty(accessor, "0", {
        enumerable: true,
        configurable: true,
        get() {
          getterCalls++;
          return "observed";
        },
      });
      accessor.length = 1;
      {
        expect(fs.write("/accessor", { type: "file", value: accessor })).rejects.toThrow(
          "does not support an accessor",
        );
        await Promise.resolve();
      }
      expect(getterCalls).toBe(0);

      class ArraySubclass extends Array<number> {}
      {
        expect(
          fs.write("/subclass", { type: "file", value: new ArraySubclass(1, 2) }),
        ).rejects.toThrow("does not support an Array subclass");
        await Promise.resolve();
      }

      let customMethodCalls = 0;
      const custom = [1] as number[] & { map: () => never };
      Object.defineProperty(custom, "map", {
        enumerable: true,
        value: () => {
          customMethodCalls++;
          throw new Error("custom map was invoked");
        },
      });
      {
        expect(fs.write("/custom", { type: "file", value: custom })).rejects.toThrow(
          "does not support symbolic or non-index array properties",
        );
        await Promise.resolve();
      }
      expect(customMethodCalls).toBe(0);
    } finally {
      await fs.dispose();
    }
  });

  test("captures the complete metadata graph before awaiting Blob bytes", async () => {
    const root = newRoot("prepare-snapshot");
    const fs = createNativeSqliteUserFs({ rootDirectory: root });
    try {
      await fs.init();
      const input = {
        type: "file",
        metadata: { label: "before", values: [1, 2] },
        blob: new Blob([new Uint8Array([7, 8, 9])]),
      };
      const writing = fs.write("/snapshot", input);
      input.metadata.label = "after";
      input.metadata.values[0] = 99;
      input.metadata.values.push(3);
      const written = await writing;
      expect(written.metadata).toEqual({ label: "before", values: [1, 2] });
      expect((await fs.read("/snapshot")).metadata).toEqual({
        label: "before",
        values: [1, 2],
      });
    } finally {
      await fs.dispose();
    }
  });

  test("reuses decoded append parts without rereading or rewriting old bytes", async () => {
    const root = newRoot("append-reuse");
    const first = createNativeSqliteUserFs({ rootDirectory: root });
    await first.init();
    const created = await first.write("/parts.bin", {
      type: "file",
      blobs: [new Blob([new Uint8Array([1, 2])], { type: "application/octet-stream" })],
      mime: "application/octet-stream",
      size: 2,
    });
    await first.dispose();

    const initialDatabase = new Database(databasePath(root), { readonly: true, strict: true });
    const initialBlob = initialDatabase.query("SELECT id, bytes FROM blobs").get() as {
      id: string;
      bytes: Uint8Array;
    };
    expect([...initialBlob.bytes]).toEqual([1, 2]);
    initialDatabase.close();

    const reopened = createNativeSqliteUserFs({ rootDirectory: root });
    try {
      await reopened.init();
      const before = await reopened.readById(created.id);
      const oldPart = (before.blobs as Blob[])[0];
      Object.defineProperty(oldPart, "arrayBuffer", {
        value: () => {
          throw new Error("existing append part was reread");
        },
      });
      await reopened.patchById(created.id, {
        blobs: [oldPart, new Blob([new Uint8Array([3, 4])])],
        size: 4,
      });
      const after = await reopened.readById(created.id);
      expect([...new Uint8Array(await new Blob(after.blobs as Blob[]).arrayBuffer())]).toEqual([
        1, 2, 3, 4,
      ]);
    } finally {
      await reopened.dispose();
    }

    const finalDatabase = new Database(databasePath(root), { readonly: true, strict: true });
    const rows = finalDatabase.query("SELECT id, bytes FROM blobs ORDER BY id").all() as Array<{
      id: string;
      bytes: Uint8Array;
    }>;
    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.id === initialBlob.id)).toBe(true);
    expect(
      rows
        .map((row) => [...row.bytes])
        .sort((a, b) => (a.join(",") < b.join(",") ? -1 : a.join(",") > b.join(",") ? 1 : 0)),
    ).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(finalDatabase.query("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    finalDatabase.close();
  });

  test("keeps held decoded Blobs valid after committed, same-transaction, and queued GC", async () => {
    const root = newRoot("blob-lifetime");
    const storage = createNativeSqliteUserFsStorage({ rootDirectory: root });
    await storage.ready();
    try {
      const firstPrepared = await storage.prepareInput({
        blob: new Blob([new Uint8Array([10, 11, 12])], { type: "application/x-held" }),
      });
      await storage.write((transaction) =>
        transaction.putRecord({
          ...firstPrepared,
          id: "source",
          parentId: USER_FS_ROOT_ID,
          name: "source",
          type: "file",
          modifiedAt: 1,
        }),
      );
      const held = (await storage.read((transaction) => transaction.getRecord("source")))
        ?.blob as Blob;

      await storage.write((transaction) => transaction.deleteRecord("source"));
      const afterCommittedGc = await storage.prepareInput({ blob: held });
      await storage.write((transaction) =>
        transaction.putRecord({
          ...afterCommittedGc,
          id: "same-tx-source",
          parentId: USER_FS_ROOT_ID,
          name: "same-tx-source",
          type: "file",
          modifiedAt: 2,
        }),
      );

      const liveBeforeVersion = await storage.read((transaction) =>
        transaction.getRecord("same-tx-source"),
      );
      if (!liveBeforeVersion) throw new Error("same-tx source disappeared");
      const versionId = await storage.write(async (transaction) => {
        const vid = await transaction.addVersionSnapshot({
          recordId: liveBeforeVersion.id,
          ts: liveBeforeVersion.modifiedAt,
          size: 3,
          snapshot: liveBeforeVersion,
        });
        const { blob: _removedBlob, ...withoutBlob } = liveBeforeVersion;
        await transaction.putRecord(withoutBlob);
        return vid;
      });
      const heldForSameTransaction = (
        await storage.read((transaction) => transaction.getVersion(versionId))
      )?.snapshot.blob as Blob;
      const sameTransactionPrepared = await storage.prepareInput({
        blob: heldForSameTransaction,
      });
      await storage.write(async (transaction) => {
        await transaction.purgeVersions("same-tx-source");
        await transaction.putRecord({
          ...sameTransactionPrepared,
          id: "queued-source",
          parentId: USER_FS_ROOT_ID,
          name: "queued-source",
          type: "file",
          modifiedAt: 3,
        });
      });

      const heldForQueuedGc = (
        await storage.read((transaction) => transaction.getRecord("queued-source"))
      )?.blob as Blob;
      const queuedPrepared = await storage.prepareInput({ blob: heldForQueuedGc });
      const queuedDelete = storage.write((transaction) =>
        transaction.deleteRecord("queued-source"),
      );
      const queuedRestore = storage.write((transaction) =>
        transaction.putRecord({
          ...queuedPrepared,
          id: "restored",
          parentId: USER_FS_ROOT_ID,
          name: "restored",
          type: "file",
          modifiedAt: 4,
        }),
      );
      await Promise.all([queuedDelete, queuedRestore]);

      const restored = await storage.read((transaction) => transaction.getRecord("restored"));
      const restoredBlob = restored?.blob as Blob;
      expect(restoredBlob.type).toBe("application/x-held");
      expect([...new Uint8Array(await restoredBlob.arrayBuffer())]).toEqual([10, 11, 12]);
    } finally {
      await storage.dispose();
    }
  });
});

describe("native SQLite userFS transaction and connection ownership", () => {
  test("preserves falsey operation failures after rollback", async () => {
    const storage = createNativeSqliteUserFsStorage({ rootDirectory: newRoot("falsey") });
    await storage.ready();
    try {
      for (const [label, thrown] of [
        ["undefined", undefined],
        ["null", null],
        ["zero", 0],
      ] as const) {
        const id = `rollback-${label}`;
        const reason = await rejectionReason(
          storage.write(async (transaction) => {
            await transaction.putRecord({
              id,
              parentId: USER_FS_ROOT_ID,
              name: id,
              type: "file",
              modifiedAt: 1,
            });
            // Retain the original failure value in this propagation/cleanup regression.
            // oxlint-disable-next-line typescript/only-throw-error
            throw thrown;
          }),
        );
        expect(Object.is(reason, thrown)).toBe(true);
        expect(await storage.read((transaction) => transaction.getRecord(id))).toBeNull();
      }
    } finally {
      await storage.dispose();
    }
  });

  test("read transactions keep ledger mutation methods readonly", async () => {
    const storage = createNativeSqliteUserFsStorage({ rootDirectory: newRoot("readonly-ledger") });
    const state = {
      recordId: "readonly-record",
      rev: 1,
      capturedRev: 0,
      capturedVid: null,
      lastSid: null,
      lastWriteAt: 10,
      burstStart: 10,
    };
    try {
      await storage.ready();
      await storage.write((tx) => tx.ledger.putState(state));
      await rejects(
        storage.read((tx) => tx.ledger.putState({ ...state, rev: 2 })),
        /Readonly transaction/,
      );
      await rejects(
        storage.read((tx) => tx.ledger.deleteSession("missing-session")),
        /Readonly transaction/,
      );
      expect(await storage.read((tx) => tx.ledger.getState(state.recordId))).toEqual(state);
    } finally {
      await storage.dispose();
    }
  });

  test("serializes admitted work, drains it on stable disposal, and rejects new work", async () => {
    const storage = createNativeSqliteUserFsStorage({ rootDirectory: newRoot("dispose") });
    await storage.ready();
    const order: string[] = [];
    const write = storage.write(async (transaction) => {
      order.push("write:start");
      await transaction.putRecord({
        id: "accepted",
        parentId: USER_FS_ROOT_ID,
        name: "accepted",
        type: "file",
        modifiedAt: 1,
      });
      await Promise.resolve();
      order.push("write:end");
      return "written";
    });
    const read = storage.read(async (transaction) => {
      order.push("read:start");
      const record = await transaction.getRecord("accepted");
      order.push("read:end");
      return record;
    });
    const firstDispose = storage.dispose();
    expect(storage.dispose()).toBe(firstDispose);
    {
      expect(storage.read((transaction) => transaction.getRecord("accepted"))).rejects.toThrow(
        "disposed",
      );
      await Promise.resolve();
    }
    expect(await write).toBe("written");
    expect((await read)?.id).toBe("accepted");
    await firstDispose;
    expect(order).toEqual(["write:start", "write:end", "read:start", "read:end"]);
  });

  test("rejects escaped transaction methods after callback settlement", async () => {
    const storage = createNativeSqliteUserFsStorage({ rootDirectory: newRoot("stale-tx") });
    await storage.ready();
    let escaped: UserFsReadTransaction | null = null;
    await storage.read(async (transaction) => {
      escaped = transaction;
      return transaction.getRecord(USER_FS_ROOT_ID);
    });
    const stale = escaped as unknown as UserFsReadTransaction;
    {
      expect(stale.getRecord(USER_FS_ROOT_ID)).rejects.toBeInstanceOf(
        UserFsTransactionInactiveError,
      );
      await Promise.resolve();
    }
    await storage.dispose();
  });

  test("enforces record constraints atomically", async () => {
    const storage = createNativeSqliteUserFsStorage({ rootDirectory: newRoot("constraints") });
    await storage.ready();
    try {
      {
        expect(
          storage.write((transaction) =>
            transaction.putRecord({
              id: "",
              parentId: USER_FS_ROOT_ID,
              name: "bad",
              type: "file",
              modifiedAt: 1,
            }),
          ),
        ).rejects.toThrow("Invalid record id");
        await Promise.resolve();
      }
      {
        expect(
          storage.write((transaction) =>
            transaction.putRecord({
              id: "bad-parent",
              parentId: null,
              name: "bad-parent",
              type: "file",
              modifiedAt: 1,
            }),
          ),
        ).rejects.toThrow("Only the userFS root may have a null parent");
        await Promise.resolve();
      }
      expect(
        await storage.read((transaction) => transaction.listChildren(USER_FS_ROOT_ID)),
      ).toEqual([]);
    } finally {
      await storage.dispose();
    }
  });
});

describe("native SQLite userFS schema and root ownership", () => {
  test("reopens committed data and isolates explicit roots", async () => {
    const leftRoot = newRoot("isolation-left");
    const rightRoot = newRoot("isolation-right");
    const left = createNativeSqliteUserFs({ rootDirectory: leftRoot });
    const right = createNativeSqliteUserFs({ rootDirectory: rightRoot });
    await Promise.all([left.init(), right.init()]);
    await left.write("/same", { type: "file", body: "left" });
    await right.write("/same", { type: "file", body: "right" });
    await Promise.all([left.dispose(), right.dispose()]);

    const reopenedLeft = createNativeSqliteUserFs({ rootDirectory: leftRoot });
    const reopenedRight = createNativeSqliteUserFs({ rootDirectory: rightRoot });
    try {
      await Promise.all([reopenedLeft.init(), reopenedRight.init()]);
      expect((await reopenedLeft.read("/same")).body).toBe("left");
      expect((await reopenedRight.read("/same")).body).toBe("right");
    } finally {
      await Promise.all([reopenedLeft.dispose(), reopenedRight.dispose()]);
    }
  });

  test("requires an existing explicit absolute directory", async () => {
    expect(() => createNativeSqliteUserFsStorage({ rootDirectory: "relative" })).toThrow(
      "explicit absolute root",
    );
    const missing = `${artifactRoot}/missing-root`;
    const missingStorage = createNativeSqliteUserFsStorage({ rootDirectory: missing });
    {
      expect(missingStorage.ready()).rejects.toThrow("ENOENT");
      await Promise.resolve();
    }
    await missingStorage.dispose();

    const filePath = `${artifactRoot}/not-a-directory`;
    writeFileSync(filePath, "not a directory");
    const fileStorage = createNativeSqliteUserFsStorage({ rootDirectory: filePath });
    {
      expect(fileStorage.ready()).rejects.toThrow("root is not a directory");
      await Promise.resolve();
    }
    await fileStorage.dispose();
  });

  test("rejects an unknown codec version without rewriting it", async () => {
    const root = newRoot("codec-version");
    const storage = createNativeSqliteUserFsStorage({ rootDirectory: root });
    await storage.ready();
    await storage.dispose();
    const database = new Database(databasePath(root), { strict: true });
    database.query("UPDATE metadata SET value = '999' WHERE key = 'codec_version'").run();
    database.close();

    const incompatible = createNativeSqliteUserFsStorage({ rootDirectory: root });
    {
      expect(incompatible.ready()).rejects.toThrow("codec version mismatch");
      await Promise.resolve();
    }
    await incompatible.dispose();
    const unchanged = new Database(databasePath(root), { readonly: true, strict: true });
    expect(unchanged.query("SELECT value FROM metadata WHERE key = 'codec_version'").get()).toEqual(
      {
        value: "999",
      },
    );
    unchanged.close();
  });

  test("rejects an unrelated database before changing its persistent journal mode", async () => {
    const root = newRoot("foreign-database");
    const database = new Database(databasePath(root), { create: true, strict: true });
    database.run("CREATE TABLE foreign_owner(value TEXT)");
    expect(database.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "delete" });
    database.close();

    const storage = createNativeSqliteUserFsStorage({ rootDirectory: root });
    {
      expect(storage.ready()).rejects.toThrow("application id mismatch");
      await Promise.resolve();
    }
    await storage.dispose();

    const unchanged = new Database(databasePath(root), { readonly: true, strict: true });
    expect(unchanged.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "delete" });
    expect(unchanged.query("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([
      { name: "foreign_owner" },
    ]);
    unchanged.close();
  });
});

/** A store of schema 1 with its root in it. */
async function schemaOne(root: string): Promise<void> {
  const old = new Database(databasePath(root), { create: true });
  old.run(await Bun.file(new URL("./fixtures/user-fs-v1.sql", import.meta.url)).text());
  old.run("PRAGMA application_id=1498760787; PRAGMA user_version=1;");
  old
    .query("INSERT INTO metadata VALUES (?,?),(?,?)")
    .run("schema_version", "1", "codec_version", "1");
  old
    .query("INSERT INTO records VALUES (?,?,?,?,?,?)")
    .run("__root__", null, "", "folder", 1, JSON.stringify(["object", []]));
  old.close();
}

/** Bun's SQLite, with `hear` called before each statement that is run and
 *  after each row that is read. */
const heard = (hear: (sql: string, path: string) => void): typeof bunSqliteFileHost => ({
  ...bunSqliteFileHost,
  open(path, options) {
    const database = bunSqliteFileHost.open(path, options);
    return {
      exec: (sql) => {
        hear(sql, path);
        database.exec(sql);
      },
      close: () => {
        database.close();
      },
      query(sql) {
        const statement = database.query(sql);
        return {
          all: (...bindings) => statement.all(...bindings),
          run: (...bindings) => statement.run(...bindings),
          get(...bindings) {
            const row = statement.get(...bindings);
            hear(sql, path);
            return row;
          },
        };
      },
    };
  },
});

/** Another program that opens the store in `root`; `slow` keeps its lock for a
 *  while before it lets others in, and says so in the file `held`. */
const openElsewhere = (root: string, slow = false) => [
  process.execPath,
  "--eval",
  `const { bunSqliteFileHost } = await import(${JSON.stringify(import.meta.resolve("./bun-sqlite-host.ts"))});
   const { createSqliteUserFsStorage } = await import(${JSON.stringify(import.meta.resolve("./sqlite-user-fs.ts"))});
   const { writeFileSync } = await import("node:fs");
   const root = ${JSON.stringify(root)};
   let waits = ${String(slow)};
   const host = { ...bunSqliteFileHost, open(path, options) {
     const database = bunSqliteFileHost.open(path, options);
     return { query: (sql) => database.query(sql), close: () => database.close(), exec(sql) {
       if (sql === "COMMIT" && waits) { waits = false; writeFileSync(root + "/held", ""); Bun.sleepSync(500); }
       database.exec(sql);
     } };
   } };
   const storage = createSqliteUserFsStorage({ rootDirectory: root, host });
   await storage.ready();
   await storage.dispose();`,
];

test("an old store that another program upgrades between two looks opens", async () => {
  const root = newRoot("upgraded-elsewhere");
  await schemaOne(root);
  let raced = 0;
  const storage = createSqliteUserFsStorage({
    rootDirectory: root,
    host: heard((sql) => {
      if (sql !== "PRAGMA user_version" || raced++) return;
      const other = Bun.spawnSync(openElsewhere(root), { stderr: "pipe" });
      expect([other.exitCode, other.stderr.toString()]).toEqual([0, ""]);
    }),
  });
  try {
    await storage.ready();
    expect(raced).toBeGreaterThan(1);
    expect((await storage.read((tx) => tx.getRecord(USER_FS_ROOT_ID)))?.type).toBe("folder");
  } finally {
    await storage.dispose();
  }
}, 20_000);

for (const [what, prepare] of [
  ["a new store", () => Promise.resolve()],
  ["an old store", schemaOne],
] as const)
  test(`of two programs that open ${what} at once, the second waits for the first`, async () => {
    const root = newRoot("opened-at-once");
    await prepare(root);
    const first = Bun.spawn(openElsewhere(root, true), { stderr: "pipe" });
    while (!existsSync(`${root}/held`)) {
      if (first.exitCode !== null) throw new Error(await new Response(first.stderr).text());
      await Bun.sleep(5);
    }
    const second = createNativeSqliteUserFsStorage({ rootDirectory: root });
    try {
      await second.ready();
      expect((await second.read((tx) => tx.getRecord(USER_FS_ROOT_ID)))?.type).toBe("folder");
      expect([await first.exited, await new Response(first.stderr).text()]).toEqual([0, ""]);
    } finally {
      await second.dispose();
    }
    const inspect = new Database(databasePath(root), { readonly: true });
    expect(inspect.query("PRAGMA user_version").get()).toEqual({ user_version: 2 });
    expect(inspect.query("SELECT count(*) AS n FROM records").get()).toEqual({ n: 1 });
    inspect.close();
  }, 20_000);

test("schema 1 upgrades additively without rewriting records, versions, or blob bytes", async () => {
  const root = newRoot("schema-one-history");
  const path = databasePath(root);
  const old = new Database(path, { create: true });
  old.run(await Bun.file(new URL("./fixtures/user-fs-v1.sql", import.meta.url)).text());
  old.run("PRAGMA application_id=1498760787; PRAGMA user_version=1;");
  old
    .query("INSERT INTO metadata VALUES (?,?),(?,?)")
    .run("schema_version", "1", "codec_version", "1");
  const rootPayload = JSON.stringify(["object", []]);
  const payload = JSON.stringify([
    "object",
    [
      ["body", ["string", "current"]],
      ["blob", ["blob", "old-blob"]],
    ],
  ]);
  const snapshot = JSON.stringify([
    "object",
    [
      ["id", ["string", "old-file"]],
      ["parentId", ["string", "__root__"]],
      ["name", ["string", "old.bin"]],
      ["type", ["string", "file"]],
      ["modifiedAt", ["number", 123]],
      ["body", ["string", "previous"]],
      ["blob", ["blob", "old-blob"]],
    ],
  ]);
  old
    .query("INSERT INTO records VALUES (?,?,?,?,?,?)")
    .run("__root__", null, "", "folder", 1, rootPayload);
  old
    .query("INSERT INTO records VALUES (?,?,?,?,?,?)")
    .run("old-file", "__root__", "old.bin", "file", 456, payload);
  old
    .query("INSERT INTO blobs VALUES (?,?,?,?)")
    .run("old-blob", "application/octet-stream", 4, new Uint8Array([0, 255, 128, 7]));
  old
    .query("INSERT INTO versions(vid,record_id,ts,size,snapshot) VALUES (?,?,?,?,?)")
    .run(42, "old-file", 123, 4, snapshot);
  old.run(
    "INSERT INTO record_blobs VALUES ('old-file','old-blob'); INSERT INTO version_blobs VALUES (42,'old-blob');",
  );
  old.close();
  const fs = createNativeSqliteUserFs({ rootDirectory: root });
  try {
    await fs.init();
    expect((await fs.read("/old.bin")).id).toBe("old-file");
    expect((await fs.read("/old.bin")).body).toBe("current");
    const version = await fs.readVersionById("old-file", 42);
    expect(version?.snapshot.body).toBe("previous");
    const blob = version?.snapshot.blob;
    if (!(blob instanceof Blob)) throw new Error("Restored version must contain its blob");
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0, 255, 128, 7]);
    const inspect = new Database(path, { readonly: true });
    try {
      expect(inspect.query("SELECT payload FROM records WHERE id='old-file'").get()).toEqual({
        payload,
      });
      expect(inspect.query("SELECT snapshot FROM versions WHERE vid=42").get()).toEqual({
        snapshot,
      });
      expect(inspect.query("PRAGMA user_version").get()).toEqual({ user_version: 2 });
      expect(inspect.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    } finally {
      inspect.close();
    }
    const session = await fs.beginSessionById("old-file", { app: "brush" });
    await fs.restoreVersionById("old-file", 42, { session: session.sid });
    await fs.endSession(session.sid);
    expect((await fs.readById("old-file")).body).toBe("previous");
  } finally {
    await fs.dispose();
  }
});
