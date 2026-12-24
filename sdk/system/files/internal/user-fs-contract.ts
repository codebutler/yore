/** Stable logical root of every user filesystem backend. */
export const USER_FS_ROOT_ID = "__root__";

export type {
  UserRecord,
  VersionRow,
  VersionListRow,
  SessionInfo,
  WriteCtx,
} from "./file-records.ts";
import type {
  HistoryUsage,
  UserRecord,
  VersionRow,
  VersionListRow,
  SessionInfo,
  WriteCtx,
  SeenPlace,
  SessionParticipant,
} from "./file-records.ts";
import type { Leftover } from "./leftovers.ts";
import type { VersionSize } from "./history-usage.ts";
import type { LedgerStore, sweepSessions } from "./version-ledger.ts";
import type { RecordVersionState, SessionRow } from "./versions-policy.ts";

export interface UserFsReadTransaction {
  readonly ledger: LedgerStore;
  /** Metadata for every inode, without materializing live file bytes. */
  allRecordHeaders(): Promise<
    Pick<UserRecord, "id" | "parentId" | "name" | "type" | "modifiedAt">[]
  >;
  allVersionIds(): Promise<number[]>;
  allVersionStates(): Promise<RecordVersionState[]>;
  allSessions(): Promise<SessionRow[]>;
  getRecord(id: string): Promise<UserRecord | null>;
  getChild(parentId: string | null, name: string): Promise<UserRecord | null>;
  listChildren(parentId: string): Promise<UserRecord[]>;
  getVersion(vid: number): Promise<VersionRow | null>;
  listVersions(recordId: string): Promise<VersionRow[]>;
  /** Every version, by what it is stored as. */
  versionSizes(): Promise<VersionSize[]>;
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
  /** `deleteRecord` of a folder deletes what is in it as well, with its versions
   *  and sessions, as removing a folder of a disk does. Otherwise a record is
   *  deleted alone, and the inode engine deletes those below it. */
  readonly deletesTrees?: boolean;
  /** Storage may materialize packed snapshots after closing its read transaction. */
  readVersion?(vid: number): Promise<VersionRow | null>;
  /** Host observations only; session recovery decisions live in the inode engine. */
  aliveOwners?(): Promise<Set<string> | null>;
  readonly ownerId?: string;
  ready(): Promise<void>;
  prepareInput(input: object): Promise<Record<string, unknown>>;
  read<T>(operation: (tx: UserFsReadTransaction) => Promise<T>): Promise<T>;
  write<T>(operation: (tx: UserFsWriteTransaction) => Promise<T>): Promise<T>;
  dispose(): Promise<void>;
}

export interface UserFsBackend {
  readonly name: string;
  readonly rootId: string;
  /** The Blobs of a record it returns name what it has stored: written again,
   *  they are not stored again. */
  readonly keepsParts?: boolean;
  init(): Promise<void>;
  dispose(): Promise<void>;
  purgePhantomRootChildren(): Promise<void>;
  list(subPath: string): Promise<UserRecord[]>;
  stat(subPath: string): Promise<(UserRecord & { path: string | null }) | null>;
  statMany(subPaths: readonly string[]): Promise<((UserRecord & { path: string | null }) | null)[]>;
  read(subPath: string): Promise<UserRecord & { path: string | null }>;
  write(
    subPath: string,
    record: object,
    ctx?: WriteCtx,
  ): Promise<UserRecord & { path: string | null }>;
  mkdir(subPath: string, init?: object): Promise<UserRecord & { path: string | null }>;
  patch(
    subPath: string,
    partial: object,
    ctx?: WriteCtx,
  ): Promise<UserRecord & { path: string | null }>;
  remove(subPath: string): Promise<void>;
  /** Rejects with EEXIST where another record is at `dstSubPath`, unless
   *  `overwrite` says to replace it, and with EBUSY where the one that moves is
   *  not `was`, as that was seen. */
  move(
    srcSubPath: string,
    dstSubPath: string,
    options?: { readonly overwrite?: boolean; readonly was?: SeenPlace },
  ): Promise<UserRecord & { path: string | null }>;
  statById(id: string): Promise<(UserRecord & { path: string | null }) | null>;
  readById(id: string): Promise<UserRecord & { path: string | null }>;
  writeById(
    id: string,
    record: object,
    ctx?: WriteCtx,
  ): Promise<UserRecord & { path: string | null }>;
  patchById(
    id: string,
    partial: object,
    ctx?: WriteCtx,
  ): Promise<UserRecord & { path: string | null }>;
  removeById(id: string): Promise<void>;
  pathFor(id: string): Promise<string | null>;
  /** As `move`: another record that has the name is replaced only on request. */
  renameById(
    id: string,
    options?: { parentId?: string | null; name?: string; overwrite?: boolean },
  ): Promise<UserRecord & { path: string | null }>;
  listVersionsById(id: string): Promise<VersionListRow[]>;
  readVersionById(id: string, vid: number): Promise<VersionRow | null>;
  deleteVersionById(id: string, vid: number): Promise<void>;
  clearVersionsById(id: string): Promise<void>;
  /** The ids of the records it had versions of. */
  clearAllVersions(): Promise<readonly string[]>;
  /** (Each file's path in this filesystem.) */
  historyUsage(): Promise<HistoryUsage>;
  /** What belongs to no folder any more (leftovers.ts), or null where there can
   *  be nothing of the kind. */
  leftovers(): Promise<readonly Leftover[] | null>;
  /** Puts what is left over, by its ids, into the folder at `subPath`. Those that
   *  are not left over (any more) stay where they are. */
  adoptLeftovers(ids: readonly string[], subPath: string): Promise<void>;
  /** Deletes what is left over, by its ids, for good, and nothing else. */
  deleteLeftovers(ids: readonly string[]): Promise<void>;
  restoreVersionById(
    id: string,
    vid: number,
    ctx?: WriteCtx,
  ): Promise<UserRecord & { path: string | null }>;
  checkpointById(id: string, label?: string | null): Promise<VersionListRow | null>;
  labelVersionById(id: string, vid: number, label: string): Promise<VersionListRow>;
  beginSessionById(
    id: string,
    opts: { app: string; participants?: SessionParticipant[] },
  ): Promise<SessionInfo>;
  endSession(sid: string): Promise<SessionInfo | null>;
  addSessionParticipants(sid: string, people: SessionParticipant[]): Promise<void>;
  getSession(sid: string): Promise<SessionInfo | null>;
  listSessionsById(id: string): Promise<SessionInfo[]>;
  sweepSessions(): ReturnType<typeof sweepSessions>;
}

export class UserFsTransactionInactiveError extends Error {
  constructor() {
    super("User filesystem transaction is no longer active");
    this.name = "UserFsTransactionInactiveError";
  }
}
