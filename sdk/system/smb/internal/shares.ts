// Page-side SMB ShareHost: maps Yore's shared folders (sdk/system/sharing.ts)
// onto SMB share operations while enforcing the exact security invariants used
// by YoreNet (neighbors/internal/host.ts) and AppleTalk (appletalk/internal/volumes.ts):
//
// 1. Authorization is decided at USE TIME against the VFS by record id:
//    record exists, is inside the shared root, has no hidden ancestor, and the
//    share is still live.
// 2. Drop-box write policy:
//    - Guests read every non-hidden file and folder inside a shared folder.
//    - Guests may create NEW files directly inside a writable share root
//      (no subfolders, no overwriting/deleting/renaming pre-existing host files).
//    - A file created by a guest during this server run is tracked by VFS id
//      in `#dropped` so multi-step Explorer copies (create -> set info -> write
//      chunks -> set mtime -> close, or delete-on-close on cancel) succeed cleanly.
//    - A file that a machine made may be saved to again, renamed and deleted while
//      the user has not changed it (neighbors/internal/made-by-machine.ts).
//    - Where the user lets machines change a folder, a guest changes, moves and
//      deletes what is in it and makes folders (neighbors/internal/machine-changes.ts,
//      also for what is deleted).
//    - An older file is written over once its old contents are kept, or not at all.
// 3. Bounded resources:
//    - MAX_FILE_BYTES (64 MiB), MAX_BUFFERED_BYTES (128 MiB), MAX_OPEN_HANDLES (64).
//    - The calls to one shared folder come one after the other; those to folders on
//      other disks do not wait for them (neighbors/internal/folder-queues.ts, also
//      for what happens when a disk hangs).
// 4. Files stored whole, and soon:
//    - Writes buffer in memory and are stored via writeById(): when the guest
//      closes or flushes the file, and soon after it wrote while the file stays
//      open (neighbors/internal/held-writes.ts), in one VFS session.
//    - What a guest had written when it disconnects or the server stops is
//      stored first; a file it was still writing stays, and the user is told.

import type { FileEntry } from "../../files.ts";
import { mimeForName } from "../../files/internal/mime.ts";
import { BesideFile } from "../../neighbors/internal/beside-file.ts";
import {
  besideName,
  HeldFile,
  HeldWrites,
  isUnsaved,
  type HeldNotice,
  type StoreTimes,
} from "../../neighbors/internal/held-writes.ts";
import {
  FolderQueues,
  FolderSilent,
  type FolderTimes,
  type Turn,
} from "../../neighbors/internal/folder-queues.ts";
import {
  dataSize,
  isInOneOf,
  MachineChanges,
  withBytes,
  type MachineRecord,
  type ChangeableFolders,
} from "../../neighbors/internal/machine-changes.ts";
import {
  isMarked,
  machineMark,
  MachineFiles,
  staysInHistory,
} from "../../neighbors/internal/made-by-machine.ts";
import type { MayServe } from "../../sharing/internal/where-it-leads.ts";
import { FILE_ATTR, NTSTATUS } from "./types.ts";
import {
  isValidGuestCreateName,
  matchSmbPattern,
  parseSmbRelativePath,
  sameSmbName,
  shareNamesFor,
} from "./names.ts";

/** File write payload accepted by ShareVfs (compatible with sdk/system/files.ts). */
export type ShareWriteRecord = MachineRecord;

/** The slice of sdk/system/files.ts used by ShareHost (injectable for headless tests). */
export interface ShareVfs {
  list(path: string): Promise<FileEntry[]>;
  stat(path: string): Promise<FileEntry | null>;
  readBlob(path: string): Promise<Blob>;
  /** Absent: no file has one. */
  readFork?(path: string, name: string): Promise<Blob | null>;
  write(path: string, record: ShareWriteRecord, opts?: { session?: string }): Promise<FileEntry>;
  renameById(id: string, to: { name: string }): Promise<FileEntry>;
  removeById(id: string): Promise<unknown>;
  isWritablePath(path: string): boolean;
  beginSession(path: string): Promise<{ readonly id: string; end(): Promise<void> }>;
  pathFor(id: string): Promise<string | null>;
  statById(id: string): Promise<FileEntry | null>;
  writeById(id: string, record: ShareWriteRecord, opts?: { session?: string }): Promise<FileEntry>;
  /** Keeps what the record has now where the user can get it back; false when
   *  that can't be done. Absent: it can't. */
  keepOld?(id: string): Promise<boolean>;
  /** The folders the user lets machines change, and the Trash for what a guest
   *  deletes. Without it every folder is a drop box. */
  readonly changes?: ChangeableFolders;
  freeBytes?(): Promise<number | null>;
  quotaShortfall?(bytes: number): Promise<string | null>;
}

export interface ShareSpec {
  readonly id: number;
  readonly name: string;
  readonly path: string;
  readonly readOnly: boolean;
  readonly remark: string;
}

export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_BUFFERED_BYTES = 128 * 1024 * 1024;
export const MAX_OPEN_HANDLES = 64;
const SMB_MADE = "smb";

/** [MS-SMB2] Section 2.2.13 CreateDisposition values. */
export const CREATE_DISP = {
  SUPERSEDE: 0x00000000,
  OPEN: 0x00000001,
  CREATE: 0x00000002,
  OPEN_IF: 0x00000003,
  OVERWRITE: 0x00000004,
  OVERWRITE_IF: 0x00000005,
} as const;

/** [MS-SMB2] Section 2.2.14 CreateAction values returned in CREATE Response. */
export const CREATE_ACTION = {
  SUPERSEDED: 0x00000000,
  OPENED: 0x00000001,
  CREATED: 0x00000002,
  OVERWRITTEN: 0x00000003,
} as const;

/** [MS-SMB2] Section 2.2.13 CreateOptions flags (subset enforced by ShareHost). */
export const CREATE_OPT = {
  DIRECTORY_FILE: 0x00000001,
  NON_DIRECTORY_FILE: 0x00000040,
  DELETE_ON_CLOSE: 0x00001000,
} as const;

/** [MS-SMB2] Section 2.2.13.1.1 DesiredAccess bits (write-intent subset). */
export const ACCESS_MASK = {
  FILE_READ_DATA: 0x00000001,
  FILE_WRITE_DATA: 0x00000002,
  FILE_APPEND_DATA: 0x00000004,
  FILE_READ_ATTRIBUTES: 0x00000080,
  FILE_WRITE_ATTRIBUTES: 0x00000100,
  DELETE: 0x00010000,
  GENERIC_ALL: 0x10000000,
  GENERIC_WRITE: 0x40000000,
  GENERIC_READ: 0x80000000,
} as const;

export interface SmbFileStat {
  readonly name: string;
  readonly isDir: boolean;
  readonly size: number;
  readonly allocationSize: number;
  readonly attributes: number;
  readonly createdMs: number;
  readonly modifiedMs: number;
  readonly indexNumber: bigint;
}

export interface OpenHandleResult {
  readonly handleId: number;
  readonly createAction: number;
  readonly stat: SmbFileStat;
}

export class SmbStatusError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function mapVfsError(err: unknown): number {
  if (err instanceof SmbStatusError) return err.status;
  if (err instanceof RangeError) return NTSTATUS.INVALID_PARAMETER;
  const text = err instanceof Error ? err.message : String(err);
  const code =
    err && typeof err === "object" && "code" in err && typeof err.code === "string"
      ? err.code
      : (/^([A-Z]{4,})\b/.exec(text)?.[1] ?? "");
  switch (code) {
    case "ENOENT":
      return NTSTATUS.OBJECT_NAME_NOT_FOUND;
    case "EEXIST":
      return NTSTATUS.OBJECT_NAME_COLLISION;
    case "EROFS":
      return NTSTATUS.MEDIA_WRITE_PROTECTED;
    case "EACCES":
    case "EPERM":
      return NTSTATUS.ACCESS_DENIED;
    case "ENOTEMPTY":
      return NTSTATUS.DIRECTORY_NOT_EMPTY;
    case "ENOSPC":
    case "EQUOTA":
      return NTSTATUS.DISK_FULL;
    default:
      return NTSTATUS.ACCESS_DENIED;
  }
}

/** Build ShareSpecs from Yore's shared folder paths (relative to `home`). */
export function shareSpecs(
  folders: readonly string[],
  isWritablePath: (path: string) => boolean,
  home: string,
): ShareSpec[] {
  const paths = folders.map((f) => (f === "/" ? home : home + f));
  const labels = paths.map((p) => p.slice(p.lastIndexOf("/") + 1) || "Home");
  const names = shareNamesFor(labels);
  return paths.map((path, i) => ({
    id: i + 1,
    name: names[i] ?? `Share ${String(i + 1)}`,
    path,
    readOnly: !isWritablePath(path + "/x"),
    remark: "Yore Shared Folder",
  }));
}

interface OpenHandle {
  readonly id: number;
  readonly ownerSession: string;
  readonly share: ShareSpec;
  readonly isDir: boolean;
  /** VFS path at open time (re-validated by vfsId on every use). */
  vfsPath: string;
  /** VFS record id (null only for share root if stat returns no id). Another one once
   *  the file was renamed to one that it is a save of. */
  vfsId: string | null;
  readonly write: boolean;
  /** Cached read blob for read handles. */
  blob: Blob | null;
  /** Buffered bytes for write handles (guest-created drop-box files). */
  buffer: Uint8Array | null;
  readonly held: HeldFile;
  /** The file made beside it when its old contents could not be kept. */
  beside: BesideFile | null;
  /** The file session its writes are stored in. */
  session: { readonly id: string; end(): Promise<void> } | null;
  /** Pending mtime from SET_INFO (FileBasicInformation). */
  pendingMtimeMs: number | null;
  deleteOnClose: boolean;
  /** Snapshot of directory entries for QUERY_DIRECTORY pagination. */
  dirEntries: SmbFileStat[] | null;
  dirCursor: number;
  dirPattern: string;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

function allocSize(size: number): number {
  if (size <= 0) return 0;
  return Math.ceil(size / 4096) * 4096;
}

/** What an old Mac keeps with a file. A guest here knows nothing of it. */
function ofMac(entry: FileEntry | null): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const field of ["forks", "macType", "macCreator", "finderFlags"])
    if (entry?.[field] !== undefined && entry[field] !== null) kept[field] = entry[field];
  return kept;
}

function isWriteIntent(desiredAccess: number, disposition: number): boolean {
  if (
    disposition === CREATE_DISP.CREATE ||
    disposition === CREATE_DISP.OVERWRITE ||
    disposition === CREATE_DISP.OVERWRITE_IF ||
    disposition === CREATE_DISP.SUPERSEDE
  ) {
    return true;
  }
  const writeBits =
    ACCESS_MASK.FILE_WRITE_DATA |
    ACCESS_MASK.FILE_APPEND_DATA |
    ACCESS_MASK.GENERIC_WRITE |
    ACCESS_MASK.GENERIC_ALL;
  return (desiredAccess & writeBits) !== 0;
}

/** Stable 64-bit FileIndex derived from a VFS record id (or path fallback). */
function indexFor(idOrPath: string): bigint {
  // FNV-1a 64-bit hash — deterministic within and across listings.
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < idOrPath.length; i++) {
    h ^= BigInt(idOrPath.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h === 0n ? 1n : h;
}

interface OpenParams {
  readonly ownerSession: string;
  readonly shareName: string;
  readonly relativePath: string;
  readonly desiredAccess: number;
  readonly createDisposition: number;
  readonly createOptions: number;
}

export interface ShareHostOptions {
  readonly vfs: ShareVfs;
  readonly shares: readonly ShareSpec[];
  readonly isShared: (path: string) => boolean;
  /** Whether what the shared folder `root` leads to now may be given to others, and
   *  what is at `path` in it is really in it (asked at each use). Absent: always. */
  readonly mayServe?: MayServe | undefined;
  readonly log?: (line: string) => void;
  readonly warn?: (line: string) => void;
  /** Tells the user of a file that was not stored, or not finished. */
  readonly tell?: (notice: HeldNotice) => void;
  /** So many files are open that no more can be: closes some that nobody uses. */
  readonly makeRoom?: () => Promise<void>;
  /** Tests only: shorter times than STORE_TIMES. */
  readonly storeTimes?: Partial<StoreTimes>;
  /** Tests only: shorter times than FOLDER_TIMES. */
  readonly folderTimes?: Partial<FolderTimes>;
}

export class ShareHost {
  readonly #vfs: ShareVfs;
  readonly #shares = new Map<string, ShareSpec>();
  readonly #shareList: readonly ShareSpec[];
  readonly #isShared: (path: string) => boolean;
  readonly #mayServe: MayServe;
  readonly #log?: (line: string) => void;
  readonly #warn?: (line: string) => void;
  readonly #makeRoom?: () => Promise<void>;

  readonly #handles = new Map<number, OpenHandle>();
  /** Those that are being closed: what they hold may not be stored yet. */
  readonly #ending = new Set<OpenHandle>();
  /** VFS record ids created by guests during this server run (drop-box ownership). */
  readonly #dropped = new Set<string>();
  /** What this run has stored in the user's files. */
  readonly #machines = new MachineFiles();
  readonly #queues: FolderQueues;
  /** By a share's path: the folders with one queue have one of these. */
  readonly #changes = new Map<string, MachineChanges>();
  /** Those whose files are being renamed. */
  readonly #renaming = new Set<OpenHandle>();
  readonly #held: HeldWrites<OpenHandle>;
  #nextHandleId = 1;
  #bufferedBytes = 0;
  #stopping = false;

  constructor(opts: ShareHostOptions) {
    this.#vfs = opts.vfs;
    this.#shareList = opts.shares;
    this.#isShared = opts.isShared;
    this.#mayServe = opts.mayServe ?? (() => Promise.resolve(true));
    this.#log = opts.log;
    this.#warn = opts.warn;
    this.#makeRoom = opts.makeRoom;
    for (const s of opts.shares) this.#shares.set(s.name.toLowerCase(), s);
    this.#queues = new FolderQueues(
      opts.shares.map(({ path }) => path),
      {
        times: opts.folderTimes,
        onStuck: (folders, isStuck) =>
          this.#warn?.(`${folders.join(", ")} ${isStuck ? "does not answer" : "answers again"}`),
      },
    );
    for (const folders of this.#queues.together) {
      const changes = new MachineChanges(
        {
          write: (path, record) => this.#vfs.write(path, record),
          removeById: (id) => this.#vfs.removeById(id),
          renameById: (id, to) => this.#vfs.renameById(id, to),
          isInShare: isInOneOf(folders, this.#mayServe),
          isMachines: (entry, path) => this.#isMachines(entry, path),
          isOpen: (id) => this.#isOpen(id),
        },
        this.#vfs.changes,
        this.#machines,
      );
      for (const folder of folders) this.#changes.set(folder, changes);
    }
    this.#held = new HeldWrites<OpenHandle>(
      {
        later: async (h, work) => {
          await this.#queues.later(h.share.path, work);
        },
        store: (h) => this.#store(h),
        storeBeside: (h) => this.#storeBeside(h),
        removeBeside: (h) => this.#removeBeside(h),
        keepOld: async (h) => {
          const { entry, vfsPath } = await this.#validateHandle(h, true);
          return this.#keepOld(entry, vfsPath, h.held.isOlder);
        },
        isUsers: (h) => this.#isUsers(h),
        size: (h) => h.buffer?.length ?? 0,
        copy: (h) => new Blob([h.buffer?.slice() ?? new Uint8Array(0)]),
        replace: (h, bytes) => {
          this.#bufferedBytes += bytes.length - (h.buffer?.length ?? 0);
          h.buffer = bytes;
          h.pendingMtimeMs = null;
        },
        about: (h) => ({ id: h.vfsId, name: nameOf(h.vfsPath) }),
        isFull: (error) =>
          (error instanceof SmbStatusError ? error.status : mapVfsError(error)) ===
          NTSTATUS.DISK_FULL,
        warn: (line) => this.#warn?.(line),
        tell: opts.tell ?? (() => {}),
      },
      opts.storeTimes,
    );
  }

  get shares(): readonly ShareSpec[] {
    return this.#shareList;
  }

  /** Files a guest is writing now (for confirmSmbWritesStop); not those that are only open. */
  get filesBeingWritten(): number {
    let n = 0;
    for (const h of this.#handles.values()) if (h.held.writing) n++;
    return n;
  }

  /** What a connection has open (its sessions' names begin with its own). */
  #openOf(connId: string): OpenHandle[] {
    return [...this.#handles.values()].filter((h) => h.ownerSession.startsWith(`${connId}:`));
  }

  /** Whether a connection has a file open, and whether it is writing one. */
  useOf(connId: string): { readonly isOpen: boolean; readonly isWriting: boolean } {
    const open = this.#openOf(connId);
    return { isOpen: open.length > 0, isWriting: open.some((h) => h.held.writing) };
  }

  /** Closes what a connection that ended has open. */
  closeConnection(connId: string): Promise<void> {
    return this.#closeCutOff(() => this.#openOf(connId));
  }

  findShare(name: string): ShareSpec | null {
    return this.#shares.get(name.toLowerCase()) ?? null;
  }

  /** Does a guest's call when it is the turn of its share (folder-queues.ts). */
  async #run<T>(share: ShareSpec, label: string, fn: (turn: Turn) => Promise<T>): Promise<T> {
    try {
      return await this.#queues.run(share.path, fn);
    } catch (err) {
      if (err instanceof SmbStatusError) throw err;
      if (err instanceof FolderSilent && this.#stopping)
        throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "server closed");
      this.#warn?.(`${label} failed: ${err instanceof Error ? err.message : String(err)}`);
      const status = err instanceof FolderSilent ? NTSTATUS.CANCELLED : mapVfsError(err);
      throw new SmbStatusError(status, err instanceof Error ? err.message : String(err));
    }
  }

  /** The same for what a guest has open. */
  async #runOn<T>(
    what: string,
    handleId: number,
    fn: (h: OpenHandle, turn: Turn) => Promise<T>,
  ): Promise<T> {
    // (Asked again when its turn comes: it may be closed by then.)
    const opened = () => {
      const h = this.#handles.get(handleId);
      if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "invalid handle");
      return h;
    };
    return this.#run(opened().share, `${what}(${String(handleId)})`, async (turn) =>
      fn(opened(), turn),
    );
  }

  #changesIn(share: ShareSpec): MachineChanges {
    const changes = this.#changes.get(share.path);
    if (!changes) throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, `${share.path} is no share`);
    return changes;
  }

  /** Check that `vfsPath` is inside `share.path` and the share is still live. */
  #insideShare(share: ShareSpec, vfsPath: string): boolean {
    if (!this.#isShared(share.path)) return false;
    return vfsPath === share.path || vfsPath.startsWith(share.path + "/");
  }

  /** Resolve a wire relative path inside `share`, checking hidden ancestors at use time. */
  async #resolvePath(
    share: ShareSpec,
    segments: readonly string[],
  ): Promise<{ entry: FileEntry; vfsPath: string } | null> {
    if (!this.#isShared(share.path)) {
      throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "share no longer active");
    }
    if (!(await this.#mayServe(share.path))) return null;
    let curPath = share.path;
    const rootEntry = await this.#vfs.stat(curPath);
    if (!rootEntry || rootEntry.type !== "folder" || rootEntry.hidden) return null;
    if (segments.length === 0) return { entry: rootEntry, vfsPath: curPath };

    let curEntry = rootEntry;
    for (const seg of segments) {
      if (curEntry.type !== "folder") {
        throw new SmbStatusError(NTSTATUS.NOT_A_DIRECTORY, `${curPath} is not a folder`);
      }
      const children = await this.#vfs.list(curPath);
      const match = children.find((c) => !c.hidden && !!c.name && sameSmbName(c.name, seg));
      if (!match?.path || !(await this.#mayServe(share.path, match.path))) return null;
      curPath = match.path;
      curEntry = match;
    }
    return { entry: curEntry, vfsPath: curPath };
  }

  /** Re-validate an open handle by VFS record id before any read/write/commit.
   *  `taken` is for bytes that were taken earlier: the sharing may have ended since. */
  async #validateHandle(
    handle: OpenHandle,
    taken = false,
  ): Promise<{ entry: FileEntry; vfsPath: string }> {
    if (!taken && !this.#isShared(handle.share.path)) {
      throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "share stopped");
    }
    if (!handle.vfsId) {
      if (!(await this.#mayServe(handle.share.path)))
        throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, "root leads elsewhere");
      const st = await this.#vfs.stat(handle.share.path);
      if (!st || st.hidden) throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, "root gone");
      return { entry: st, vfsPath: handle.share.path };
    }
    const currentPath = await this.#vfs.pathFor(handle.vfsId);
    if (!currentPath || !this.#insideShare(handle.share, currentPath)) {
      throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, "record left share");
    }
    if (!(await this.#mayServe(handle.share.path, currentPath)))
      throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, `${currentPath} leads elsewhere`);
    const entry = await this.#vfs.statById(handle.vfsId);
    if (!entry || entry.hidden) {
      throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, "record missing or hidden");
    }
    // Check no ancestor between share root and entry became hidden.
    let probe = currentPath;
    while (probe !== handle.share.path && probe.length > handle.share.path.length) {
      const slash = probe.lastIndexOf("/");
      if (slash <= 0) break;
      probe = probe.slice(0, slash);
      if (probe === handle.share.path) break;
      const anc = await this.#vfs.stat(probe);
      if (!anc || anc.hidden) {
        throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, "ancestor hidden");
      }
    }
    handle.vfsPath = currentPath;
    return { entry, vfsPath: currentPath };
  }

  #isMachines(entry: FileEntry, vfsPath: string): Promise<boolean> {
    return this.#machines.areTheirs(entry, {
      data: () => this.#vfs.readBlob(vfsPath),
      rsrc: () => this.#rsrc(vfsPath),
    });
  }

  /** Whether a guest made a file in this run and the user has not changed it. */
  async #isDropped(entry: FileEntry, vfsPath: string): Promise<boolean> {
    return this.#dropped.has(entry.id ?? "") && (await this.#isMachines(entry, vfsPath));
  }

  async #isUsers(h: OpenHandle): Promise<boolean> {
    const { entry, vfsPath } = await this.#validateHandle(h, true);
    return (
      !this.#changesIn(h.share).mayChange(vfsPath) && !(await this.#isMachines(entry, vfsPath))
    );
  }

  #isOpen(id: string): boolean {
    return [...this.#handles.values()].some((h) => h.vfsId === id && !this.#renaming.has(h));
  }

  /** Fails where a guest may not delete, move or rename an item. (Where nothing that
   *  is deleted can come back, it may only a file of this run.) */
  async #mustBeTheirs(share: ShareSpec, entry: FileEntry, vfsPath: string): Promise<void> {
    if (share.readOnly)
      throw new SmbStatusError(NTSTATUS.MEDIA_WRITE_PROTECTED, "share is read-only");
    const isDir = entry.type === "folder";
    const changes = this.#changesIn(share);
    if (changes.mayChange(vfsPath)) {
      if (!isDir || !changes.holdsShare(vfsPath)) return;
      throw new SmbStatusError(
        NTSTATUS.ACCESS_DENIED,
        `${vfsPath} is a shared folder, or has one in it`,
      );
    }
    const mayBe = !isDir && (changes.isKept || this.#dropped.has(entry.id ?? ""));
    if (!mayBe || !(await this.#isMachines(entry, vfsPath)))
      throw new SmbStatusError(
        NTSTATUS.ACCESS_DENIED,
        "drop box: existing items cannot be deleted or renamed",
      );
  }

  async #rsrc(vfsPath: string): Promise<Blob | null> {
    return (await this.#vfs.readFork?.(vfsPath, "rsrc")) ?? null;
  }

  async #keepOld(entry: FileEntry, vfsPath: string, isOlder: boolean): Promise<boolean> {
    const rsrc = isOlder ? await this.#rsrc(vfsPath) : null;
    if (isOlder && !staysInHistory(dataSize(entry) + (rsrc?.size ?? 0))) return false;
    return (await this.#vfs.keepOld?.(entry.id ?? "")) ?? false;
  }

  #statOf(share: ShareSpec, entry: FileEntry, bufferedSize?: number): SmbFileStat {
    const isDir = entry.type === "folder";
    const size = isDir ? 0 : (bufferedSize ?? dataSize(entry));
    const modifiedMs = typeof entry.modifiedAt === "number" ? entry.modifiedAt : Date.now();
    const createdMs = typeof entry.createdAt === "number" ? entry.createdAt : modifiedMs;
    const isDropped = !!entry.id && this.#dropped.has(entry.id);
    // (Whether a marked file is still as a machine left it is asked at its open.)
    const mayChange =
      isDropped || isMarked(entry) || this.#changesIn(share).mayChange(entry.path ?? "");
    const readOnly = share.readOnly || (!isDir && !mayChange);
    const attributes =
      (isDir ? FILE_ATTR.DIRECTORY : (readOnly ? FILE_ATTR.READONLY : 0) | FILE_ATTR.ARCHIVE) |
      (entry.name?.startsWith(".") ? FILE_ATTR.HIDDEN : 0);
    return {
      name: entry.name ?? "",
      isDir,
      size,
      allocationSize: allocSize(size),
      attributes,
      createdMs,
      modifiedMs,
      indexNumber: indexFor(entry.id ?? entry.path ?? ""),
    };
  }

  /** Open or create a file/directory inside a share (SMB2 CREATE / SMB1 NT_CREATE_ANDX). */
  async open(params: OpenParams): Promise<OpenHandleResult> {
    // (Before its turn comes: closing files has to have one too.)
    if (this.#handles.size >= MAX_OPEN_HANDLES) await this.#makeRoom?.();
    const share = this.findShare(params.shareName);
    if (!share)
      throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, `unknown share ${params.shareName}`);
    return await this.#run(
      share,
      `open(${params.shareName}:${params.relativePath})`,
      async (turn) => {
        const opened = await this.#open(share, params);
        // Nobody will ever close it: the guest was told that it failed.
        const h = turn.isGivenUp ? this.#handles.get(opened.handleId) : undefined;
        if (h) {
          this.#handles.delete(h.id);
          h.deleteOnClose = false;
          await this.#finalizeHandle(h, true);
        }
        return opened;
      },
    );
  }

  async #open(share: ShareSpec, params: OpenParams): Promise<OpenHandleResult> {
    const changes = this.#changesIn(share);
    if (this.#stopping) {
      throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "server stopping");
    }
    if (!this.#isShared(share.path)) {
      throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, `unknown share ${params.shareName}`);
    }
    if (this.#handles.size >= MAX_OPEN_HANDLES) {
      throw new SmbStatusError(NTSTATUS.SHARING_VIOLATION, "too many open handles");
    }

    const parsed = parseSmbRelativePath(params.relativePath);
    if (!parsed.ok) throw new SmbStatusError(parsed.status, parsed.reason);
    // Reject Alternate Data Streams cleanly (FILE_NAMED_STREAMS=0).
    if (parsed.stream !== null) {
      throw new SmbStatusError(
        NTSTATUS.OBJECT_NAME_NOT_FOUND,
        `ADS not supported: ${parsed.stream}`,
      );
    }

    const wantDir = (params.createOptions & CREATE_OPT.DIRECTORY_FILE) !== 0;
    const wantFile = (params.createOptions & CREATE_OPT.NON_DIRECTORY_FILE) !== 0;
    const deleteOnClose = (params.createOptions & CREATE_OPT.DELETE_ON_CLOSE) !== 0;
    const disp = params.createDisposition;
    const writeIntent = isWriteIntent(params.desiredAccess, disp);

    const existing = await this.#resolvePath(share, parsed.segments);

    if (existing) {
      const isDir = existing.entry.type === "folder";
      if (wantDir && !isDir) {
        throw new SmbStatusError(NTSTATUS.NOT_A_DIRECTORY, "not a directory");
      }
      if (wantFile && isDir) {
        throw new SmbStatusError(NTSTATUS.FILE_IS_A_DIRECTORY, "is a directory");
      }
      if (disp === CREATE_DISP.CREATE) {
        throw new SmbStatusError(NTSTATUS.OBJECT_NAME_COLLISION, "already exists");
      }

      const isDropped =
        (writeIntent || deleteOnClose) && (await this.#isDropped(existing.entry, existing.vfsPath));
      if (deleteOnClose) {
        await this.#mustBeTheirs(share, existing.entry, existing.vfsPath);
        if (isDir) await changes.mustBeEmpty(existing.vfsPath);
      }
      const openForWrite = !isDir && writeIntent;
      if (openForWrite) {
        if (share.readOnly) {
          throw new SmbStatusError(NTSTATUS.MEDIA_WRITE_PROTECTED, "share is read-only");
        }
        const mayWrite =
          isDropped ||
          changes.mayChange(existing.vfsPath) ||
          (await this.#isMachines(existing.entry, existing.vfsPath));
        if (!mayWrite) {
          throw new SmbStatusError(
            NTSTATUS.ACCESS_DENIED,
            "drop box: existing files cannot be modified",
          );
        }
      }

      const old = openForWrite ? await this.#vfs.readBlob(existing.vfsPath) : null;
      const isNew = isDropped || (!old?.size && changes.isBegun(existing.entry.id ?? ""));
      const held = new HeldFile((old?.size ?? 0) > 0, !isNew);
      let buffer: Uint8Array | null = null;
      let isEmptied = false;
      let createAction: number = CREATE_ACTION.OPENED;
      if (openForWrite) {
        if (
          disp === CREATE_DISP.OVERWRITE ||
          disp === CREATE_DISP.OVERWRITE_IF ||
          disp === CREATE_DISP.SUPERSEDE
        ) {
          if (held.isOlder) {
            if (held.hasOld && !(await this.#keepOld(existing.entry, existing.vfsPath, true)))
              throw new SmbStatusError(
                NTSTATUS.ACCESS_DENIED,
                `${existing.vfsPath}: its old contents can't be kept`,
              );
            held.old = old;
          }
          buffer = new Uint8Array(0);
          isEmptied = true;
          createAction =
            disp === CREATE_DISP.SUPERSEDE ? CREATE_ACTION.SUPERSEDED : CREATE_ACTION.OVERWRITTEN;
        } else {
          const blob = old ?? new Blob([]);
          if (blob.size > MAX_FILE_BYTES || this.#bufferedBytes + blob.size > MAX_BUFFERED_BYTES) {
            throw new SmbStatusError(NTSTATUS.DISK_FULL, "buffer cap exceeded");
          }
          // (Before it is read: other shares take from the same.)
          this.#bufferedBytes += blob.size;
          try {
            buffer = new Uint8Array(await blob.arrayBuffer());
          } catch (error) {
            this.#bufferedBytes -= blob.size;
            throw error;
          }
        }
      }

      const handleId = this.#nextHandleId++;
      const handle: OpenHandle = {
        id: handleId,
        ownerSession: params.ownerSession,
        share,
        isDir,
        vfsPath: existing.vfsPath,
        vfsId: existing.entry.id ?? null,
        write: openForWrite,
        blob: null,
        buffer,
        held,
        beside: null,
        session: null,
        pendingMtimeMs: null,
        deleteOnClose,
        dirEntries: null,
        dirCursor: 0,
        dirPattern: "*",
      };
      this.#handles.set(handleId, handle);
      if (isEmptied) this.#held.resized(handle, old?.size ?? 0, 0);
      this.#log?.(
        `open existing ${existing.vfsPath} handle=${String(handleId)} write=${String(openForWrite)}`,
      );
      return {
        handleId,
        createAction,
        stat: this.#statOf(share, existing.entry, buffer ? buffer.length : undefined),
      };
    }

    // Target does not exist.
    if (disp === CREATE_DISP.OPEN || disp === CREATE_DISP.OVERWRITE) {
      // Distinguish missing parent folder vs missing leaf.
      if (parsed.segments.length > 1) {
        const parent = await this.#resolvePath(share, parsed.segments.slice(0, -1));
        if (!parent) {
          throw new SmbStatusError(NTSTATUS.OBJECT_PATH_NOT_FOUND, "parent folder not found");
        }
      }
      throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, "not found");
    }

    // Creation requested (CREATE / OPEN_IF / OVERWRITE_IF / SUPERSEDE).
    if (share.readOnly) {
      throw new SmbStatusError(NTSTATUS.MEDIA_WRITE_PROTECTED, "share is read-only");
    }
    const parent = await this.#resolvePath(share, parsed.segments.slice(0, -1));
    const mayChange = parent !== null && changes.mayChange(parent.vfsPath);
    if (wantDir && !mayChange) {
      throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "drop box: subfolders cannot be created");
    }
    // Drop-box rule: new files ONLY directly inside the share root (1 segment deep).
    if (parsed.segments.length !== 1 && !mayChange) {
      throw new SmbStatusError(
        NTSTATUS.ACCESS_DENIED,
        "drop box: new files may only be placed directly inside the shared folder",
      );
    }
    const leaf = parsed.segments.at(-1) ?? "";
    if (!isValidGuestCreateName(leaf)) {
      throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, `invalid guest filename ${leaf}`);
    }
    if (parent?.entry.type !== "folder") {
      throw new SmbStatusError(NTSTATUS.OBJECT_PATH_NOT_FOUND, "parent folder not found");
    }
    const targetPath = `${parent.vfsPath}/${leaf}`;
    // Fresh VFS check that no case-variant already exists.
    const siblings = await this.#vfs.list(parent.vfsPath);
    if (siblings.some((c) => !!c.name && sameSmbName(c.name, leaf))) {
      throw new SmbStatusError(NTSTATUS.OBJECT_NAME_COLLISION, "file already exists");
    }

    const created = wantDir
      ? await changes.makeFolder(targetPath)
      : await changes.create(targetPath, {
          type: "file",
          blob: new Blob([], { type: mimeForName(leaf) }),
          size: 0,
          mime: mimeForName(leaf),
          origName: leaf,
          creator: SMB_MADE,
        });
    if (!created.id) {
      throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "created record has no id");
    }
    if (!wantDir) this.#dropped.add(created.id);

    const handleId = this.#nextHandleId++;
    const handle: OpenHandle = {
      id: handleId,
      ownerSession: params.ownerSession,
      share,
      isDir: wantDir,
      vfsPath: created.path ?? targetPath,
      vfsId: created.id,
      write: !wantDir,
      blob: null,
      buffer: wantDir ? null : new Uint8Array(0),
      held: new HeldFile(false),
      beside: null,
      session: null,
      pendingMtimeMs: null,
      deleteOnClose,
      dirEntries: null,
      dirCursor: 0,
      dirPattern: "*",
    };
    this.#handles.set(handleId, handle);
    this.#log?.(`create ${String(created.path)} handle=${String(handleId)}`);
    return {
      handleId,
      createAction: CREATE_ACTION.CREATED,
      stat: this.#statOf(share, created, 0),
    };
  }

  /** Read bytes from an open file handle at `offset` (up to `length`). */
  read(handleId: number, offset: number, length: number): Promise<Uint8Array> {
    return this.#runOn("read", handleId, async (h) => {
      if (h.isDir) throw new SmbStatusError(NTSTATUS.FILE_IS_A_DIRECTORY, "cannot read directory");
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 0
      ) {
        throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "invalid read range");
      }
      const { vfsPath } = await this.#validateHandle(h);
      if (h.buffer) {
        if (offset >= h.buffer.length) return new Uint8Array(0);
        return h.buffer.slice(offset, Math.min(h.buffer.length, offset + length));
      }
      if (!h.blob) h.blob = await this.#vfs.readBlob(vfsPath);
      if (offset >= h.blob.size) return new Uint8Array(0);
      const end = Math.min(h.blob.size, offset + length);
      return new Uint8Array(await h.blob.slice(offset, end).arrayBuffer());
    });
  }

  /** Buffer a write at `offset` for an open drop-box write handle. */
  write(handleId: number, offset: number, data: Uint8Array): Promise<number> {
    return this.#runOn("write", handleId, async (h, turn) => {
      if (!h.write || !h.buffer || !h.vfsId) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "handle not writable");
      }
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "invalid write offset");
      }
      await this.#validateHandle(h);
      const end = offset + data.length;
      if (end > MAX_FILE_BYTES) {
        throw new SmbStatusError(NTSTATUS.DISK_FULL, "file exceeds 64 MiB cap");
      }
      await this.#held.mayTake(h, offset, Math.max(end, h.buffer.length));
      if (end > h.buffer.length) {
        const shortfall = await this.#vfs.quotaShortfall?.(end);
        if (shortfall) throw new SmbStatusError(NTSTATUS.DISK_FULL, shortfall);
      }
      // (The guest was told that this one failed.)
      if (turn.isGivenUp) return 0;
      if (end > h.buffer.length) {
        const grow = end - h.buffer.length;
        if (this.#bufferedBytes + grow > MAX_BUFFERED_BYTES) {
          throw new SmbStatusError(NTSTATUS.DISK_FULL, "buffered write cap exceeded");
        }
        const next = new Uint8Array(end);
        next.set(h.buffer, 0);
        h.buffer = next;
        this.#bufferedBytes += grow;
      }
      h.buffer.set(data, offset);
      this.#held.wrote(h);
      return data.length;
    });
  }

  /** Set EOF / truncation on an open write handle (SET_INFO FileEndOfFileInformation). */
  setEndOfFile(handleId: number, newSize: number): Promise<void> {
    return this.#runOn("setEof", handleId, async (h, turn) => {
      if (!h.write || !h.buffer || !h.vfsId) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "handle not writable");
      }
      if (!Number.isSafeInteger(newSize) || newSize < 0) {
        throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "invalid EOF");
      }
      if (newSize > MAX_FILE_BYTES) {
        throw new SmbStatusError(NTSTATUS.DISK_FULL, "EOF exceeds cap");
      }
      await this.#validateHandle(h);
      await this.#held.mayTake(h, Math.min(newSize, h.buffer.length), newSize);
      if (turn.isGivenUp) return;
      const was = h.buffer.length;
      const delta = newSize - was;
      if (delta > 0 && this.#bufferedBytes + delta > MAX_BUFFERED_BYTES) {
        throw new SmbStatusError(NTSTATUS.DISK_FULL, "buffered write cap exceeded");
      }
      const next = new Uint8Array(newSize);
      next.set(h.buffer.subarray(0, Math.min(h.buffer.length, newSize)), 0);
      this.#bufferedBytes += delta;
      h.buffer = next;
      this.#held.resized(h, was, newSize);
    });
  }

  /** Mark what a handle has open for deletion on close (FileDispositionInformation). */
  setDeleteOnClose(handleId: number, del: boolean): Promise<void> {
    return this.#runOn("setDelete", handleId, async (h, turn) => {
      const { entry, vfsPath } = await this.#validateHandle(h);
      await this.#mustBeTheirs(h.share, entry, vfsPath);
      if (del && h.isDir) await this.#changesIn(h.share).mustBeEmpty(vfsPath);
      // (The guest was told that it failed.)
      if (!turn.isGivenUp) h.deleteOnClose = del;
    });
  }

  /** Set pending mtime on a write handle (or harmlessly acknowledge on a share root). */
  setBasicInfo(handleId: number, mtimeMs: number | null): Promise<void> {
    return this.#runOn("setBasic", handleId, async (h) => {
      const { vfsPath } = await this.#validateHandle(h);
      // Acknowledge folder housekeeping silently so Windows Explorer doesn't abort copies.
      if (h.isDir) return;
      const mayChange =
        this.#dropped.has(h.vfsId ?? "") || this.#changesIn(h.share).mayChange(vfsPath);
      if (!h.vfsId || !(h.write || mayChange)) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "existing file metadata is read-only");
      }
      if (mtimeMs !== null) {
        // It goes with the bytes, at the latest when the guest closes the file.
        h.pendingMtimeMs = mtimeMs;
      }
    });
  }

  /** Rename an item in its folder, or move it to another one of the share. */
  rename(handleId: number, newRelativePath: string, replaceIfExists: boolean): Promise<void> {
    return this.#runOn("rename", handleId, async (h) => {
      const { entry, vfsPath } = await this.#validateHandle(h);
      await this.#mustBeTheirs(h.share, entry, vfsPath);
      const parsed = parseSmbRelativePath(newRelativePath);
      if (!parsed.ok || parsed.stream !== null || parsed.segments.length === 0) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "invalid rename target");
      }
      // A file in a drop box stays in its folder.
      const dir = await this.#resolvePath(h.share, parsed.segments.slice(0, -1));
      const isHere = dir?.vfsPath === vfsPath.slice(0, vfsPath.lastIndexOf("/"));
      const changes = this.#changesIn(h.share);
      const mayMove = changes.mayChange(vfsPath) && (!dir || changes.mayChange(dir.vfsPath));
      if (!isHere && !mayMove)
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "drop box: invalid rename target");
      if (dir?.entry.type !== "folder")
        throw new SmbStatusError(NTSTATUS.OBJECT_PATH_NOT_FOUND, "parent folder not found");
      if (h.isDir && `${dir.vfsPath}/`.startsWith(`${vfsPath}/`))
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "a folder cannot go into itself");
      const newName = parsed.segments.at(-1) ?? "";
      if (!isValidGuestCreateName(newName)) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "invalid rename target name");
      }
      const siblings = await this.#vfs.list(dir.vfsPath);
      const over =
        siblings.find((c) => c.id !== h.vfsId && !!c.name && sameSmbName(c.name, newName)) ?? null;
      const to = `${dir.vfsPath}/${over?.name ?? newName}`;
      if (to === vfsPath) return;
      if (over) {
        const mayReplace =
          replaceIfExists &&
          !h.isDir &&
          over.type !== "folder" &&
          (await this.#mustBeTheirs(h.share, over, to).then(
            () => true,
            () => false,
          ));
        if (!mayReplace)
          throw new SmbStatusError(NTSTATUS.OBJECT_NAME_COLLISION, "target already exists");
        if (this.#isOpen(over.id ?? ""))
          throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "target is open");
      }
      // (What it holds has to be in the file: that one may become another.)
      if (h.held.dirty && !h.held.isOlder) {
        const refused = await this.#held.storeOpen(h);
        if (refused) throw refused;
      }
      const now = await this.#move(h, vfsPath, to, over);
      h.vfsPath = now.path ?? to;
      if (now.id === h.vfsId) return;
      // It was the end of a save: the old file has the new one's contents.
      await h.session?.end().catch(() => {});
      h.session = null;
      h.vfsId = now.id ?? null;
      if (now.id) this.#dropped.add(now.id);
    });
  }

  async #move(h: OpenHandle, from: string, to: string, over: FileEntry | null): Promise<FileEntry> {
    // (Anew: its bytes may have been stored just now.)
    const { entry } = await this.#validateHandle(h);
    this.#renaming.add(h);
    try {
      return await this.#changesIn(h.share).move(from, to, entry, over);
    } finally {
      this.#renaming.delete(h);
    }
  }

  /** Stat an open handle. */
  statHandle(handleId: number): Promise<SmbFileStat> {
    return this.#runOn("stat", handleId, async (h) => {
      const { entry } = await this.#validateHandle(h);
      return this.#statOf(h.share, entry, h.buffer ? h.buffer.length : undefined);
    });
  }

  /** List directory entries for an open directory handle (with pattern + pagination). */
  queryDirectory(
    handleId: number,
    pattern: string,
    opts: {
      readonly restart?: boolean;
      readonly single?: boolean;
      readonly maxEntries?: number;
    } = {},
  ): Promise<readonly SmbFileStat[]> {
    return this.#runOn("queryDir", handleId, async (h) => {
      if (!h.isDir) throw new SmbStatusError(NTSTATUS.NOT_A_DIRECTORY, "not a directory");
      const { entry: dirEntry, vfsPath } = await this.#validateHandle(h);
      if (h.dirEntries === null || opts.restart) {
        const children = await this.#vfs.list(vfsPath);
        const now = typeof dirEntry.modifiedAt === "number" ? dirEntry.modifiedAt : Date.now();
        const dot: SmbFileStat = {
          name: ".",
          isDir: true,
          size: 0,
          allocationSize: 0,
          attributes: FILE_ATTR.DIRECTORY,
          createdMs: typeof dirEntry.createdAt === "number" ? dirEntry.createdAt : now,
          modifiedMs: now,
          indexNumber: indexFor(dirEntry.id ?? vfsPath),
        };
        const dotdot: SmbFileStat = { ...dot, name: ".." };
        const matched: SmbFileStat[] = [];
        if (matchSmbPattern(".", pattern)) matched.push(dot);
        if (matchSmbPattern("..", pattern)) matched.push(dotdot);
        for (const c of children) {
          if (c.hidden || !c.name) continue;
          if (!matchSmbPattern(c.name, pattern)) continue;
          // (In a folder that is in the share, only a link can lead out of it.)
          if (c.linkTarget && !(await this.#mayServe(h.share.path, `${vfsPath}/${c.name}`)))
            continue;
          matched.push(this.#statOf(h.share, c));
        }
        h.dirEntries = matched;
        h.dirCursor = 0;
        h.dirPattern = pattern;
      }
      if (h.dirCursor >= h.dirEntries.length) return [];
      const limit = opts.single ? 1 : (opts.maxEntries ?? 128);
      const slice = h.dirEntries.slice(h.dirCursor, h.dirCursor + limit);
      h.dirCursor += slice.length;
      return slice;
    });
  }

  /** Query filesystem free/total space for a share. */
  async fsSpace(
    shareName: string,
  ): Promise<{ readonly totalBytes: number; readonly freeBytes: number }> {
    const share = this.findShare(shareName);
    if (!share || !this.#isShared(share.path))
      throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, "unknown share");
    return this.#run(share, `fsSpace(${shareName})`, async () => {
      const free = (await this.#vfs.freeBytes?.()) ?? MAX_FILE_BYTES * 8;
      const clampedFree = Math.max(0, Math.min(free, 16 * 1024 * 1024 * 1024));
      return { totalBytes: Math.max(clampedFree, 1024 * 1024 * 1024), freeBytes: clampedFree };
    });
  }

  /** Store what was written to an open handle so far (FLUSH). */
  flush(handleId: number): Promise<void> {
    return this.#runOn("flush", handleId, async (h) => {
      const refused = await this.#held.storeOpen(h);
      if (refused) throw refused;
    });
  }

  /** Store what every guest has written so far; resolves when that is done. A disk
   *  that hangs is not waited for: the user is told what it has not taken. */
  async stored(): Promise<void> {
    const silent = await this.#queues.each(async (holds, turn) => {
      for (const h of this.#handles.values()) {
        if (!h.held.dirty || !holds(h.share.path)) continue;
        await this.#held.storeOpen(h);
        turn.going();
      }
    });
    this.#tellSilent(
      [...this.#handles.values(), ...this.#ending].filter((h) => silent.includes(h.share.path)),
    );
  }

  /** Tells the user what of these files is not stored, for their disk hangs. */
  #tellSilent(open: readonly OpenHandle[]): void {
    for (const h of open) {
      if (!isUnsaved(h.held)) continue;
      h.held.refused = new FolderSilent(h.share.path);
      this.#held.notStored(h, h.held.refused);
    }
  }

  /** Close a handle: store what it still holds, or delete the file if that was
   *  asked for. `abort`: it is the connection that ended, not the guest that
   *  closed the file. */
  async closeHandle(handleId: number, abort = false): Promise<SmbFileStat | null> {
    const h = this.#handles.get(handleId);
    let hasBegun = false;
    try {
      return await this.#runOn("close", handleId, (h) => {
        hasBegun = true;
        this.#handles.delete(handleId);
        return this.#finalizeHandle(h, abort);
      });
    } catch (error) {
      // The guest has let go of it: it is closed when the disk answers.
      if (h && !hasBegun)
        void this.#queues.later(h.share.path, async () => {
          if (this.#handles.delete(handleId)) await this.#finalizeHandle(h, abort).catch(() => {});
        });
      throw error;
    }
  }

  /** Lets go of a handle that is not among the open ones any more. */
  async #finalizeHandle(h: OpenHandle, abort: boolean): Promise<SmbFileStat | null> {
    this.#ending.add(h);
    try {
      if (!h.vfsId) return null;
      if (h.deleteOnClose) {
        h.held.dirty = h.held.writing = h.held.emptied = h.held.isBeside = false;
        await this.#held.end(h, false);
        await this.#removeBeside(h);
        try {
          const { entry, vfsPath } = await this.#validateHandle(h, true);
          await this.#mustBeTheirs(h.share, entry, vfsPath);
          const changes = this.#changesIn(h.share);
          if (h.isDir) await changes.removeFolder(vfsPath, entry);
          else await changes.remove(vfsPath, entry);
          this.#dropped.delete(h.vfsId);
        } catch (error) {
          // Gone already, or taken out of the folder. After anything else it is
          // still there, and the guest has to hear so.
          if (mapVfsError(error) !== NTSTATUS.OBJECT_NAME_NOT_FOUND) throw error;
        }
        return null;
      }
      if (!h.write) return null;
      const isFinished = !abort && !this.#stopping;
      // A time goes with the bytes. Of an older file, only with new ones; of one
      // the user has changed, not at all.
      if (isFinished && h.buffer && h.pendingMtimeMs !== null && !h.held.isOlder)
        h.held.dirty ||= !(await this.#isUsers(h));
      await this.#held.end(h, isFinished);
      const entry = await this.#vfs.statById(h.vfsId).catch(() => null);
      return entry ? this.#statOf(h.share, entry) : null;
    } finally {
      this.#bufferedBytes = Math.max(0, this.#bufferedBytes - (h.buffer?.length ?? 0));
      this.#ending.delete(h);
      h.buffer = null;
      h.blob = null;
      h.dirEntries = null;
      await h.session?.end().catch(() => {});
      h.session = null;
    }
  }

  async #store(h: OpenHandle): Promise<void> {
    const { entry, vfsPath } = await this.#validateHandle(h, true);
    await this.#commit(h, h.vfsId ?? "", entry.name ?? nameOf(vfsPath), vfsPath);
  }

  async #storeBeside(h: OpenHandle): Promise<string> {
    const { entry, vfsPath } = await this.#validateHandle(h, true);
    if (!h.beside || !(await h.beside.isOurs())) {
      if (h.beside) this.#warn?.(`${h.beside.path} was moved or changed: it is left alone`);
      h.beside = null;
      h.beside = await this.#makeBeside(h.share, entry.name ?? nameOf(vfsPath), vfsPath);
    }
    const { beside } = h;
    await beside.write(() => this.#commit(h, beside.id, nameOf(beside.path), beside.path));
    return nameOf(beside.path);
  }

  async #makeBeside(share: ShareSpec, of: string, ofPath: string): Promise<BesideFile> {
    const folder = ofPath.slice(0, ofPath.lastIndexOf("/"));
    const name = await besideName(
      of,
      async (name) => (await this.#vfs.stat(`${folder}/${name}`)) !== null,
    );
    const path = `${folder}/${name}`;
    const made = await this.#vfs.write(path, {
      type: "file",
      blob: new Blob([]),
      size: 0,
      mime: mimeForName(name),
      origName: name,
      creator: SMB_MADE,
    });
    if (!made.id) throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "created record has no id");
    this.#warn?.(`the new contents of ${ofPath} go into ${name}, not into the file itself`);
    return new BesideFile(this.#vfs, share.path, path, made.id, made);
  }

  async #removeBeside(h: OpenHandle): Promise<void> {
    const { beside } = h;
    h.beside = null;
    if (beside && !(await beside.remove()))
      this.#warn?.(`${beside.path} was moved or changed: it is left alone`);
  }

  /** Writes what the handle holds into a record, by id, and answers what the
   *  VFS has now. */
  async #commit(h: OpenHandle, id: string, name: string, path: string): Promise<FileEntry | null> {
    if (!h.buffer) return null;
    const bytes = h.buffer.slice();
    const shortfall = await this.#vfs.quotaShortfall?.(bytes.length);
    if (shortfall) throw new SmbStatusError(NTSTATUS.DISK_FULL, shortfall);
    // One session until the handle closes: a burst of writes is one version.
    if (id === h.vfsId) h.session ??= await this.#vfs.beginSession(path);
    // (The file beside it gets no mark: it is the user's once the guest is done. Nor
    // does one of the user's that guests may change.)
    const before = id === h.vfsId ? await this.#vfs.statById(id) : null;
    const changes = this.#changesIn(h.share);
    const isUsers =
      before !== null && changes.mayChange(path) && !(await this.#isMachines(before, path));
    if (
      isUsers &&
      dataSize(before) > 0 &&
      !changes.isAsLeft(before) &&
      !(await this.#keepOld(before, path, true))
    )
      throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, `${path}: its old contents can't be kept`);
    const has =
      id === h.vfsId && !isUsers ? await this.#machines.with(before, id, "data", h.buffer) : null;
    await changes.mustBeInShare(path);
    const written = await this.#vfs.writeById(
      id,
      {
        ...withBytes(before, bytes, mimeForName(name)),
        origName: name,
        creator: isUsers ? (before.creator ?? SMB_MADE) : SMB_MADE,
        ...(h.pendingMtimeMs !== null ? { modifiedAt: h.pendingMtimeMs } : {}),
        ...ofMac(before),
        ...(has ? machineMark(id, has) : {}),
      } as ShareWriteRecord,
      id === h.vfsId && h.session ? { session: h.session.id } : undefined,
    );
    if (typeof written.size === "number" && written.size !== bytes.length) {
      throw new SmbStatusError(NTSTATUS.DISK_FULL, "committed size mismatch");
    }
    if (has) this.#machines.stored(written, has);
    else if (isUsers) changes.left(written);
    this.#log?.(`commit ${path} ${String(bytes.length)} bytes`);
    return written;
  }

  /** Store and release every handle a disconnected TCP/SMB session left open. */
  closeSessionHandles(ownerSession: string): Promise<void> {
    return this.#closeCutOff(() =>
      [...this.#handles.values()].filter((h) => h.ownerSession === ownerSession),
    );
  }

  /** (What is on a disk that hangs is closed when the disk answers.) */
  async #closeCutOff(which: () => OpenHandle[]): Promise<void> {
    let isLate = false;
    await this.#queues.each(async (holds, turn) => {
      for (const h of which()) {
        if (!holds(h.share.path)) continue;
        this.#handles.delete(h.id);
        await this.#finalizeHandle(h, true).catch(() => {});
        turn.going();
      }
      if (isLate) this.#held.tellCutShort();
    });
    isLate = true;
    this.#held.tellCutShort();
  }

  /**
   * Ordered stop: refuse new opens, wait for any in-flight commit, then store
   * what the guests had written to the files they left open. A disk that hangs
   * holds up only its own files; the user is told which were not stored.
   */
  async close(): Promise<void> {
    this.#stopping = true;
    this.#held.stop();
    await this.#queues.end(async (holds, turn) => {
      for (const h of this.#handles.values()) {
        if (turn.isGivenUp) return;
        if (!holds(h.share.path)) continue;
        this.#handles.delete(h.id);
        await this.#finalizeHandle(h, true).catch(() => {});
        turn.going();
      }
    });
    // (What is left is on disks that did not answer.)
    this.#tellSilent([...this.#ending, ...this.#handles.values()]);
    this.#handles.clear();
    this.#held.tellCutShort();
  }
}
