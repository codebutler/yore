import {
  USER_FS_ROOT_ID,
  type UserFsStorage,
  type UserRecord,
  type VersionRow,
} from "./user-fs-contract.ts";
import type { RecordVersionState, SessionRow } from "./versions-policy.ts";

type RecordHeader = Pick<UserRecord, "id" | "parentId" | "name" | "type" | "modifiedAt">;

/** A complete, read-only inventory of the logical VFS. Live records and
 * version snapshots are read one at a time: a profile export must not hold
 * every file's bytes in memory. Keep the filesystem idle while consuming it. */
export interface UserFsInventory {
  readonly headers: readonly RecordHeader[];
  readonly sessions: readonly SessionRow[];
  readonly states: readonly RecordVersionState[];
  readonly versionIds: readonly number[];
  records(): AsyncGenerator<UserRecord>;
  versions(): AsyncGenerator<VersionRow>;
}

/** Enumerate all persisted rows, including records unreachable from the root.
 * A tree traversal would quietly omit them; migration must reject them. */
export async function inventoryUserFs(storage: UserFsStorage): Promise<UserFsInventory> {
  await storage.ready();
  const { headers, sessions, states, versionIds } = await storage.read(async (tx) => ({
    headers: await tx.allRecordHeaders(),
    versionIds: await tx.allVersionIds(),
    states: await tx.allVersionStates(),
    sessions: await tx.allSessions(),
  }));
  const byId = new Map<string, RecordHeader>();
  const siblingNames = new Set<string>();
  for (const record of headers) {
    if (!record || typeof record.id !== "string" || !record.id || byId.has(record.id))
      throw new Error("VFS has a missing or duplicate inode ID");
    byId.set(record.id, record);
  }
  const root = byId.get(USER_FS_ROOT_ID);
  if (!root || root.parentId !== null || root.name !== "" || root.type !== "folder")
    throw new Error("VFS root inode is missing or invalid");
  for (const record of headers) {
    if (record.id === USER_FS_ROOT_ID) continue;
    if (
      typeof record.parentId !== "string" ||
      !byId.has(record.parentId) ||
      byId.get(record.parentId)?.type !== "folder" ||
      typeof record.name !== "string" ||
      !record.name
    )
      throw new Error(`VFS inode ${record.id} has an invalid parent or name`);
    const sibling = JSON.stringify([record.parentId, record.name]);
    if (siblingNames.has(sibling))
      throw new Error(`VFS has two children named ${record.name} under ${record.parentId}`);
    siblingNames.add(sibling);
    const ancestors = new Set<string>([record.id]);
    for (let parent = record.parentId; parent !== USER_FS_ROOT_ID; ) {
      if (ancestors.has(parent)) throw new Error(`VFS inode ${record.id} has a parent cycle`);
      ancestors.add(parent);
      const ancestor = byId.get(parent);
      if (!ancestor || ancestor.parentId === null)
        throw new Error(`VFS inode ${record.id} is not rooted at ${USER_FS_ROOT_ID}`);
      parent = ancestor.parentId;
    }
  }

  const seenVersions = new Set<number>();
  for (const vid of versionIds) {
    if (!Number.isSafeInteger(vid) || vid < 1 || seenVersions.has(vid))
      throw new Error("VFS has an invalid or duplicate version ID");
    seenVersions.add(vid);
  }
  const seenSessions = new Set<string>();
  for (const session of sessions) {
    if (
      !session ||
      typeof session.sid !== "string" ||
      !session.sid ||
      seenSessions.has(session.sid) ||
      !byId.has(session.recordId)
    )
      throw new Error("VFS has an invalid or orphaned session");
    seenSessions.add(session.sid);
  }
  const seenStates = new Set<string>();
  for (const state of states) {
    if (
      !state ||
      typeof state.recordId !== "string" ||
      seenStates.has(state.recordId) ||
      !byId.has(state.recordId)
    )
      throw new Error("VFS has an invalid or orphaned version state");
    seenStates.add(state.recordId);
  }
  const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  headers.sort((a, b) => byString(a.id, b.id));
  sessions.sort((a, b) => byString(a.sid, b.sid));
  states.sort((a, b) => byString(a.recordId, b.recordId));
  versionIds.sort((a, b) => a - b);

  return {
    headers,
    sessions,
    states,
    versionIds,
    async *records() {
      for (const header of headers) {
        const record = await storage.read((tx) => tx.getRecord(header.id));
        if (
          !record ||
          record.parentId !== header.parentId ||
          record.name !== header.name ||
          record.type !== header.type ||
          record.modifiedAt !== header.modifiedAt
        )
          throw new Error(`VFS inode ${header.id} changed during inventory`);
        yield record;
      }
    },
    async *versions() {
      for (const vid of versionIds) {
        const version = storage.readVersion
          ? await storage.readVersion(vid)
          : await storage.read((tx) => tx.getVersion(vid));
        if (
          !version ||
          version.vid !== vid ||
          !byId.has(version.recordId) ||
          version.snapshot?.id !== version.recordId ||
          typeof version.snapshot.type !== "string" ||
          !Number.isFinite(version.ts) ||
          !Number.isSafeInteger(version.size) ||
          version.size < 0
        )
          throw new Error(`VFS version ${vid} is missing or references an unknown inode`);
        yield version;
      }
    },
  };
}
