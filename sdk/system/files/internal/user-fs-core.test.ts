import { fixturePromise } from "../../../std/testing/promise.ts";
import type { RecordVersionState, SessionRow } from "./versions-policy.ts";
import { describe, expect, test } from "bun:test";

import { defineUserFsConformance } from "./user-fs-conformance.test.ts";
import {
  USER_FS_ROOT_ID,
  UserFsTransactionInactiveError,
  type UserFsReadTransaction,
  type UserFsStorage,
  type UserFsWriteTransaction,
  type UserRecord,
  type VersionRow,
} from "./user-fs-contract.ts";
import { createUserFs } from "./user-fs-core.ts";

class MemoryStorage implements UserFsStorage {
  readonly name = "memory";
  readonly events: string[] = [];
  failNextPutForId: string | null = null;
  #records = new Map<string, UserRecord>();
  #versions = new Map<number, VersionRow>();
  #nextVersion = 1;
  #states = new Map<string, RecordVersionState>();
  #sessions = new Map<string, SessionRow>();
  #disposed = false;

  ready() {
    return fixturePromise(() => {
      if (!this.#records.has(USER_FS_ROOT_ID)) {
        this.#records.set(USER_FS_ROOT_ID, {
          id: USER_FS_ROOT_ID,
          parentId: null,
          name: "",
          type: "folder",
          modifiedAt: 1,
        });
      }
    });
  }

  async prepareInput(input: object) {
    this.events.push("prepare:start");
    await Promise.resolve();
    const prepared = structuredClone(input) as Record<string, unknown>;
    this.events.push("prepare:end");
    return prepared;
  }

  read<T>(operation: (tx: UserFsReadTransaction) => Promise<T>) {
    return this.#transaction(false, operation);
  }

  /** One write after another, as IndexedDB has them. */
  #written: Promise<unknown> = Promise.resolve();

  write<T>(operation: (tx: UserFsWriteTransaction) => Promise<T>) {
    const written = this.#written.then(() => this.#transaction(true, operation));
    this.#written = written.catch(() => undefined);
    return written;
  }

  dispose() {
    return fixturePromise(() => {
      this.#disposed = true;
    });
  }

  async #transaction<T>(
    writable: boolean,
    operation:
      | ((tx: UserFsReadTransaction) => Promise<T>)
      | ((tx: UserFsWriteTransaction) => Promise<T>),
  ) {
    if (this.#disposed) throw new Error("memory storage disposed");
    this.events.push("transaction:start");
    const records = structuredClone(this.#records);
    const versions = structuredClone(this.#versions);
    const states = structuredClone(this.#states);
    const sessions = structuredClone(this.#sessions);
    let nextVersion = this.#nextVersion;
    let active = true;
    const assertActive = () => {
      if (!active) throw new UserFsTransactionInactiveError();
    };
    const read: UserFsReadTransaction = {
      allRecordHeaders: () => {
        return fixturePromise(() => {
          assertActive();
          return [...records.values()].map(({ id, parentId, name, type, modifiedAt }) => ({
            id,
            parentId,
            name,
            type,
            modifiedAt,
          }));
        });
      },
      allVersionIds: () => {
        return fixturePromise(() => {
          assertActive();
          return [...versions.keys()].sort((a, b) => a - b);
        });
      },
      allVersionStates: () => {
        return fixturePromise(() => {
          assertActive();
          return [...states.values()];
        });
      },
      allSessions: () => {
        return fixturePromise(() => {
          assertActive();
          return [...sessions.values()];
        });
      },
      ledger: {
        newId: () => crypto.randomUUID(),
        getState: (id) => fixturePromise(() => states.get(id)),
        putState: (row) => {
          return fixturePromise(() => {
            states.set(row.recordId, structuredClone(row));
          });
        },
        addVersion: (row) => write.addVersionSnapshot(row as Omit<VersionRow, "vid">),
        getVersion: (vid) => fixturePromise(() => versions.get(vid)),
        putVersion: (row) => {
          return fixturePromise(() => {
            versions.set(row.vid, structuredClone(row) as VersionRow);
          });
        },
        deleteVersion: (vid) => {
          return fixturePromise(() => {
            versions.delete(vid);
          });
        },
        versionMeta: (id) =>
          fixturePromise(() =>
            [...versions.values()]
              .filter((v) => v.recordId === id)
              .map((v) => ({
                vid: v.vid,
                ts: v.ts,
                size: v.size,
                session: v.session,
                label: v.label,
              })),
          ),
        getSession: (sid) => fixturePromise(() => sessions.get(sid)),
        putSession: (row) => {
          return fixturePromise(() => {
            sessions.set(row.sid, structuredClone(row));
          });
        },
        deleteSession: (sid) => {
          return fixturePromise(() => {
            sessions.delete(sid);
          });
        },
        sessionsOf: (id) =>
          fixturePromise(() => [...sessions.values()].filter((s) => s.recordId === id)),
      },
      getRecord: (id) => {
        return fixturePromise(() => {
          assertActive();
          return records.get(id) || null;
        });
      },
      getChild: (parentId, name) => {
        return fixturePromise(() => {
          assertActive();
          return (
            [...records.values()].find(
              (record) => record.parentId === parentId && record.name === name,
            ) || null
          );
        });
      },
      listChildren: (parentId) => {
        return fixturePromise(() => {
          assertActive();
          return [...records.values()].filter((record) => record.parentId === parentId);
        });
      },
      getVersion: (vid) => {
        return fixturePromise(() => {
          assertActive();
          return versions.get(vid) || null;
        });
      },
      listVersions: (recordId) => {
        return fixturePromise(() => {
          assertActive();
          return [...versions.values()].filter((version) => version.recordId === recordId);
        });
      },
      versionSizes: () => {
        return fixturePromise(() => {
          assertActive();
          return [...versions.values()].map(({ vid, recordId, size, label }) => ({
            recordId,
            named: !!label,
            parts: [{ hash: `version ${String(vid)}`, bytes: size }],
          }));
        });
      },
    };
    const write: UserFsWriteTransaction = {
      ...read,
      putRecord: (record) => {
        return fixturePromise(() => {
          assertActive();
          if (this.failNextPutForId === record.id) {
            this.failNextPutForId = null;
            throw new Error("injected put failure");
          }
          records.set(record.id, structuredClone(record));
          return record;
        });
      },
      deleteRecord(id) {
        return fixturePromise(() => {
          assertActive();
          records.delete(id);
        });
      },
      addVersionSnapshot(input) {
        return fixturePromise(() => {
          assertActive();
          const vid = nextVersion++;
          versions.set(vid, structuredClone({ ...input, vid }));
          return vid;
        });
      },
      deleteVersion(vid) {
        return fixturePromise(() => {
          assertActive();
          versions.delete(vid);
        });
      },
      purgeVersions(recordId) {
        return fixturePromise(() => {
          states.delete(recordId);
          for (const [sid, session] of sessions)
            if (session.recordId === recordId) sessions.delete(sid);
          assertActive();
          for (const [vid, version] of versions) {
            if (version.recordId === recordId) versions.delete(vid);
          }
        });
      },
    };
    try {
      const result = await (
        operation as (tx: UserFsReadTransaction | UserFsWriteTransaction) => Promise<T>
      )(writable ? write : read);
      active = false;
      if (writable) {
        this.#records = records;
        this.#versions = versions;
        this.#states = states;
        this.#sessions = sessions;
        this.#nextVersion = nextVersion;
      }
      this.events.push("transaction:commit");
      return result;
    } catch (error) {
      active = false;
      this.events.push("transaction:rollback");
      throw error;
    }
  }
}

let idSequence = 0;
let nowSequence = 100;
const createBackend = (storage = new MemoryStorage()) =>
  createUserFs({
    storage,
    createId: () => `id-${String(++idSequence)}`,
    now: () => ++nowSequence,
  });

defineUserFsConformance("shared inode engine", createBackend);

describe("shared inode engine transaction boundary", () => {
  test("finishes input preparation before opening the write transaction", async () => {
    const storage = new MemoryStorage();
    const fs = createBackend(storage);
    await fs.init();
    storage.events.length = 0;
    await fs.write("/prepared", { type: "file", body: "value" });
    expect(storage.events).toEqual([
      "prepare:start",
      "prepare:end",
      "transaction:start",
      "transaction:commit",
    ]);
    await fs.dispose();
  });

  test("rolls back transaction mutations when the operation rejects", async () => {
    const storage = new MemoryStorage();
    await storage.ready();
    {
      expect(
        storage.write(async (tx) => {
          await tx.putRecord({
            id: "rolled-back",
            parentId: USER_FS_ROOT_ID,
            name: "rolled-back",
            type: "file",
            modifiedAt: 1,
          });
          throw new Error("engine rejection");
        }),
      ).rejects.toThrow("engine rejection");
      await Promise.resolve();
    }
    expect(await storage.read((tx) => tx.getRecord("rolled-back"))).toBeNull();
  });

  test("rolls back an engine version snapshot when the live put rejects", async () => {
    const storage = new MemoryStorage();
    const fs = createBackend(storage);
    await fs.init();
    const record = await fs.write("/atomic.txt", { type: "file", body: "before" });
    storage.failNextPutForId = record.id;
    {
      expect(fs.writeById(record.id, { type: "file", body: "after" })).rejects.toThrow(
        "injected put failure",
      );
      await Promise.resolve();
    }
    expect((await fs.readById(record.id)).body).toBe("before");
    expect(await fs.listVersionsById(record.id)).toEqual([]);
    await fs.dispose();
  });

  test("rejects transaction use after its operation settles", async () => {
    const storage = new MemoryStorage();
    await storage.ready();
    let escaped: UserFsReadTransaction | null = null;
    await storage.read(async (tx) => {
      escaped = tx;
      return tx.getRecord(USER_FS_ROOT_ID);
    });
    const late = escaped as unknown as UserFsReadTransaction;
    {
      expect(late.getRecord(USER_FS_ROOT_ID)).rejects.toBeInstanceOf(
        UserFsTransactionInactiveError,
      );
      await Promise.resolve();
    }
  });
});

test("recovery cannot sweep a session admitted after its liveness snapshot", async () => {
  const storage = new MemoryStorage();
  let observe: () => Promise<Set<string> | null> = () => fixturePromise(() => null);
  const fs = createUserFs({
    storage: {
      name: storage.name,
      ready: () => storage.ready(),
      prepareInput: (value) => storage.prepareInput(value),
      read: (operation) => storage.read(operation),
      write: (operation) => storage.write(operation),
      dispose: () => storage.dispose(),
      aliveOwners: () => observe(),
    },
  });
  await fs.init();
  const file = await fs.write("/race", { type: "file", body: "current" });
  let opened = "";
  observe = async () => {
    opened = (await fs.beginSessionById(file.id, { app: "new-owner" })).sid;
    return new Set();
  };
  await fs.sweepSessions();
  expect((await fs.getSession(opened))?.endedAt).toBeNull();
  await fs.dispose();
});

describe("what belongs to no folder any more", () => {
  /** Home as an older Yore left it: a deleted folder's contents, and what a
   *  folder held that a file was written over. */
  async function leftHome() {
    const storage = new MemoryStorage();
    const fs = createBackend(storage);
    await fs.init();
    await fs.mkdir("/Trash");
    await fs.mkdir("/Documents");
    await fs.mkdir("/Library");
    const kept = await fs.write("/Documents/kept", { type: "file", body: "kept" });
    const over = await fs.write("/Documents/over", { type: "file", body: "file now" });
    const service = await fs.write("/Library/service", { type: "file", body: "file now" });
    const put = (id: string, parentId: string | null, more: object = {}) =>
      storage.write((tx) =>
        tx.putRecord({
          id,
          parentId,
          name: `${id}.txt`,
          type: "file",
          modifiedAt: 7,
          body: "12345",
          ...more,
        }),
      );
    const folder = { type: "folder", body: undefined };
    await put("lost", "deleted");
    await put("letters", "deleted", { ...folder, name: "letters" });
    await put("letter", "letters", { body: "1234567890" });
    await put("hidden", over.id);
    return { storage, fs, put, folder, kept, over, service };
  }
  const idsOf = async (fs: ReturnType<typeof createBackend>) =>
    (await fs.leftovers())?.map(({ id }) => id).sort();

  test("is found with its size and its date, a folder with what is in it", async () => {
    const { fs } = await leftHome();
    expect(await fs.leftovers()).toEqual([
      { id: "letters", name: "letters", type: "folder", modifiedAt: 7, files: 1, bytes: 10 },
      { id: "lost", name: "lost.txt", type: "file", modifiedAt: 7, files: 1, bytes: 5 },
      { id: "hidden", name: "hidden.txt", type: "file", modifiedAt: 7, files: 1, bytes: 5 },
    ]);
  });

  test("what is uncertain, and Yore's own, is not in it, nor what was beside that", async () => {
    const { fs, put, folder, service } = await leftHome();
    await put("rootless", null);
    await put("nameless", "gone", { name: "" });
    await put("round", "about", folder);
    await put("about", "round", folder);
    await put("app", service.id);
    // A synced folder's record holds its key, and is told by its name.
    await put("share", "sync", { name: "share.json" });
    await put("staging", "sync", folder);
    expect(await idsOf(fs)).toEqual(["hidden", "letters", "lost"]);
  });

  test("an app's files are counted without a name, and can only be deleted", async () => {
    const { storage, fs, put, folder } = await leftHome();
    // The files of the engine's profile, and a machine's disk, are told by how
    // they are written, and most of the engine's got their name after that.
    await put("deep", "profile", folder);
    await put("beside", "profile");
    await put("cookies", "deep", {
      name: "cookies.sqlite",
      origName: "cookies.sqlite.tmp",
      mime: "application/octet-stream",
      versioning: false,
    });
    const apps = async () =>
      (await fs.leftovers())?.filter((item) => item.isApps).sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(await apps()).toEqual([
      { id: "beside", name: "", type: "file", modifiedAt: 7, files: 1, bytes: 5, isApps: true },
      { id: "deep", name: "", type: "folder", modifiedAt: 7, files: 1, bytes: 5, isApps: true },
    ]);
    await fs.mkdir("/Trash/Left");
    await fs.adoptLeftovers(["deep", "beside"], "/Trash/Left");
    expect(await fs.list("/Trash/Left")).toEqual([]);
    expect(await apps()).toHaveLength(2);
    await fs.deleteLeftovers(["deep", "beside"]);
    expect(await apps()).toEqual([]);
    const ids = (await storage.read((tx) => tx.allRecordHeaders())).map(({ id }) => id);
    expect(ids).not.toContain("cookies");
  });

  test("a document an old Mac saved is not an app's", async () => {
    const { fs, put } = await leftHome();
    await put("report", "macs", {
      name: "Report",
      mime: "application/octet-stream",
      versioning: false,
      macType: "WDBN",
    });
    const report = (await fs.leftovers())?.find(({ id }) => id === "report");
    expect(report).toMatchObject({ name: "Report" });
    expect(report?.isApps).toBeUndefined();
  });

  test("goes into a folder, as it was", async () => {
    const { fs, put, kept } = await leftHome();
    await put("other", "elsewhere", { name: "lost.txt" });
    await fs.mkdir("/Trash/Left");
    // What has a folder is not moved, whoever asks.
    await fs.adoptLeftovers(["lost", "other", "letters", "hidden", kept.id], "/Trash/Left");
    expect(await fs.leftovers()).toEqual([]);
    expect((await fs.list("/Trash/Left")).map(({ name }) => name).sort()).toEqual([
      "hidden.txt",
      "letters",
      "lost (2).txt",
      "lost.txt",
    ]);
    const letter = await fs.read("/Trash/Left/letters/letter.txt");
    expect(letter).toMatchObject({ id: "letter", modifiedAt: 7, body: "1234567890" });
    // The Trash is closed to programs from elsewhere where an item says this.
    expect(await fs.read("/Trash/Left/lost.txt")).toMatchObject({ leftOver: true });
    expect(await fs.pathFor(kept.id)).toBe("/Documents/kept");
  });

  test("is deleted for good, and nothing else", async () => {
    const { storage, fs, kept, over } = await leftHome();
    await fs.deleteLeftovers(["letters", "hidden", kept.id, over.id]);
    expect(await idsOf(fs)).toEqual(["lost"]);
    const ids = (await storage.read((tx) => tx.allRecordHeaders())).map(({ id }) => id);
    expect(ids).not.toContain("letter");
    expect(ids).toContain(kept.id);
    expect((await fs.read("/Documents/over")).body).toBe("file now");
  });

  test("is not looked for where a folder goes with what is in it", async () => {
    const { storage } = await leftHome();
    expect(await createBackend(Object.assign(storage, { deletesTrees: true })).leftovers()).toBe(
      null,
    );
  });
});
