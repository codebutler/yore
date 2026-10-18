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

  async ready() {
    if (!this.#records.has(USER_FS_ROOT_ID)) {
      this.#records.set(USER_FS_ROOT_ID, {
        id: USER_FS_ROOT_ID,
        parentId: null,
        name: "",
        type: "folder",
        modifiedAt: 1,
      });
    }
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

  write<T>(operation: (tx: UserFsWriteTransaction) => Promise<T>) {
    return this.#transaction(true, operation);
  }

  async dispose() {
    this.#disposed = true;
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
      allRecordHeaders: async () => {
        assertActive();
        return [...records.values()].map(({ id, parentId, name, type, modifiedAt }) => ({
          id,
          parentId,
          name,
          type,
          modifiedAt,
        }));
      },
      allVersionIds: async () => {
        assertActive();
        return [...versions.keys()].sort((a, b) => a - b);
      },
      allVersionStates: async () => {
        assertActive();
        return [...states.values()];
      },
      allSessions: async () => {
        assertActive();
        return [...sessions.values()];
      },
      ledger: {
        newId: () => crypto.randomUUID(),
        getState: async (id) => states.get(id),
        putState: async (row) => {
          states.set(row.recordId, structuredClone(row));
        },
        addVersion: (row) => write.addVersionSnapshot(row as Omit<VersionRow, "vid">),
        getVersion: async (vid) => versions.get(vid),
        putVersion: async (row) => {
          versions.set(row.vid, structuredClone(row) as VersionRow);
        },
        deleteVersion: async (vid) => {
          versions.delete(vid);
        },
        versionMeta: async (id) =>
          [...versions.values()]
            .filter((v) => v.recordId === id)
            .map((v) => ({
              vid: v.vid,
              ts: v.ts,
              size: v.size,
              session: v.session,
              label: v.label,
            })),
        getSession: async (sid) => sessions.get(sid),
        putSession: async (row) => {
          sessions.set(row.sid, structuredClone(row));
        },
        deleteSession: async (sid) => {
          sessions.delete(sid);
        },
        sessionsOf: async (id) => [...sessions.values()].filter((s) => s.recordId === id),
      },
      getRecord: async (id) => {
        assertActive();
        return records.get(id) || null;
      },
      getChild: async (parentId, name) => {
        assertActive();
        return (
          [...records.values()].find(
            (record) => record.parentId === parentId && record.name === name,
          ) || null
        );
      },
      listChildren: async (parentId) => {
        assertActive();
        return [...records.values()].filter((record) => record.parentId === parentId);
      },
      getVersion: async (vid) => {
        assertActive();
        return versions.get(vid) || null;
      },
      listVersions: async (recordId) => {
        assertActive();
        return [...versions.values()].filter((version) => version.recordId === recordId);
      },
    };
    const write: UserFsWriteTransaction = {
      ...read,
      putRecord: async (record) => {
        assertActive();
        if (this.failNextPutForId === record.id) {
          this.failNextPutForId = null;
          throw new Error("injected put failure");
        }
        records.set(record.id, structuredClone(record));
        return record;
      },
      async deleteRecord(id) {
        assertActive();
        records.delete(id);
      },
      async addVersionSnapshot(input) {
        assertActive();
        const vid = nextVersion++;
        versions.set(vid, structuredClone({ ...input, vid }));
        return vid;
      },
      async deleteVersion(vid) {
        assertActive();
        versions.delete(vid);
      },
      async purgeVersions(recordId) {
        states.delete(recordId);
        for (const [sid, session] of sessions)
          if (session.recordId === recordId) sessions.delete(sid);
        assertActive();
        for (const [vid, version] of versions) {
          if (version.recordId === recordId) versions.delete(vid);
        }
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
    createId: () => `id-${++idSequence}`,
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
    await expect(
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
    expect(await storage.read((tx) => tx.getRecord("rolled-back"))).toBeNull();
  });

  test("rolls back an engine version snapshot when the live put rejects", async () => {
    const storage = new MemoryStorage();
    const fs = createBackend(storage);
    await fs.init();
    const record = await fs.write("/atomic.txt", { type: "file", body: "before" });
    storage.failNextPutForId = record.id;
    await expect(fs.writeById(record.id, { type: "file", body: "after" })).rejects.toThrow(
      "injected put failure",
    );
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
    await expect(late.getRecord(USER_FS_ROOT_ID)).rejects.toBeInstanceOf(
      UserFsTransactionInactiveError,
    );
  });
});

test("recovery cannot sweep a session admitted after its liveness snapshot", async () => {
  const storage = new MemoryStorage();
  let observe: () => Promise<Set<string> | null> = async () => null;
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
