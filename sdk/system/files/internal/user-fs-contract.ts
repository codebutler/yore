import type { FileEntry } from "./entries.ts";

/** Stable logical root of every user filesystem backend. */
export const USER_FS_ROOT_ID = "__root__";

export type UserRecord = FileEntry & {
  id: string;
  parentId: string | null;
  name: string;
  type: string;
  modifiedAt: number;
};

export type VersionRow = {
  vid: number;
  recordId: string;
  ts: number;
  size: number;
  snapshot: UserRecord;
};

export type VersionListRow = { vid: number; ts: number; size: number; type?: string };

export interface UserFsReadTransaction {
  getRecord(id: string): Promise<UserRecord | null>;
  getChild(parentId: string | null, name: string): Promise<UserRecord | null>;
  listChildren(parentId: string): Promise<UserRecord[]>;
  getVersion(vid: number): Promise<VersionRow | null>;
  listVersions(recordId: string): Promise<VersionRow[]>;
}

export interface UserFsWriteTransaction extends UserFsReadTransaction {
  putRecord(record: UserRecord): Promise<UserRecord>;
  deleteRecord(id: string): Promise<void>;
  addVersionSnapshot(input: Omit<VersionRow, "vid">): Promise<number>;
  deleteVersion(vid: number): Promise<void>;
  purgeVersions(recordId: string): Promise<void>;
}

/**
 * Storage mechanism consumed only by the shared inode engine.
 *
 * `prepareInput` finishes storage-specific validation/materialization before a
 * write transaction begins. Transaction callbacks are engine-owned: they must
 * await only methods on the supplied transaction object (plus already-settled
 * microtasks), never timers, I/O, Blob reads, or application callbacks.
 */
export interface UserFsStorage {
  readonly name: string;
  ready(): Promise<void>;
  prepareInput(input: object): Promise<Record<string, unknown>>;
  read<T>(operation: (tx: UserFsReadTransaction) => Promise<T>): Promise<T>;
  write<T>(operation: (tx: UserFsWriteTransaction) => Promise<T>): Promise<T>;
  dispose(): Promise<void>;
}

export interface UserFsBackend {
  readonly name: string;
  readonly rootId: string;
  init(): Promise<void>;
  dispose(): Promise<void>;
  purgePhantomRootChildren(): Promise<void>;
  list(subPath: string): Promise<UserRecord[]>;
  stat(subPath: string): Promise<(UserRecord & { path: string | null }) | null>;
  read(subPath: string): Promise<UserRecord & { path: string | null }>;
  write(subPath: string, record: object): Promise<UserRecord & { path: string | null }>;
  mkdir(subPath: string, init?: object): Promise<UserRecord & { path: string | null }>;
  patch(subPath: string, partial: object): Promise<UserRecord & { path: string | null }>;
  remove(subPath: string): Promise<void>;
  move(srcSubPath: string, dstSubPath: string): Promise<UserRecord & { path: string | null }>;
  statById(id: string): Promise<(UserRecord & { path: string | null }) | null>;
  readById(id: string): Promise<UserRecord & { path: string | null }>;
  writeById(id: string, record: object): Promise<UserRecord & { path: string | null }>;
  patchById(id: string, partial: object): Promise<UserRecord & { path: string | null }>;
  removeById(id: string): Promise<void>;
  pathFor(id: string): Promise<string | null>;
  renameById(
    id: string,
    options?: { parentId?: string | null; name?: string },
  ): Promise<UserRecord & { path: string | null }>;
  listVersionsById(id: string): Promise<VersionListRow[]>;
  readVersionById(id: string, vid: number): Promise<VersionRow | null>;
  deleteVersionById(id: string, vid: number): Promise<void>;
  restoreVersionById(id: string, vid: number): Promise<UserRecord & { path: string | null }>;
}

export class UserFsTransactionInactiveError extends Error {
  constructor() {
    super("User filesystem transaction is no longer active");
    this.name = "UserFsTransactionInactiveError";
  }
}
