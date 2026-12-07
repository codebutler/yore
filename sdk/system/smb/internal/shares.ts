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
// 3. Bounded resources:
//    - MAX_FILE_BYTES (64 MiB), MAX_BUFFERED_BYTES (128 MiB), MAX_OPEN_HANDLES (64).
//    - Serialized VFS queue with CALL_TIMEOUT_MS (20 s).
// 4. Atomic-ish commit on close & clean abort:
//    - Writes buffer in memory and commit once via writeById() in one VFS session.
//    - Unfinished writes at disconnect or server stop are NOT committed and the
//      placeholder file is removed by id (removeById).

import type { FileEntry, FileRecord } from "../../files.ts";
import { mimeForName } from "../../files/internal/mime.ts";
import { FILE_ATTR, NTSTATUS } from "./types.ts";
import {
  isValidGuestCreateName,
  matchSmbPattern,
  parseSmbRelativePath,
  sameSmbName,
  shareNamesFor,
} from "./names.ts";

/** File write payload accepted by ShareVfs (compatible with sdk/system/files.ts). */
export type ShareWriteRecord = FileRecord & { readonly blob?: Blob };

/** The slice of sdk/system/files.ts used by ShareHost (injectable for headless tests). */
export interface ShareVfs {
  list(path: string): Promise<FileEntry[]>;
  stat(path: string): Promise<FileEntry | null>;
  readBlob(path: string): Promise<Blob>;
  write(path: string, record: ShareWriteRecord, opts?: { session?: string }): Promise<FileEntry>;
  renameById(id: string, to: { name: string }): Promise<FileEntry>;
  removeById(id: string): Promise<unknown>;
  isWritablePath(path: string): boolean;
  beginSession(path: string): Promise<{ readonly id: string; end(): Promise<void> }>;
  pathFor(id: string): Promise<string | null>;
  statById(id: string): Promise<FileEntry | null>;
  writeById(id: string, record: ShareWriteRecord, opts?: { session?: string }): Promise<FileEntry>;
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
export const CALL_TIMEOUT_MS = 20_000;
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
  /** VFS record id (null only for share root if stat returns no id). */
  readonly vfsId: string | null;
  readonly write: boolean;
  /** Cached read blob for read handles. */
  blob: Blob | null;
  /** Buffered bytes for write handles (guest-created drop-box files). */
  buffer: Uint8Array | null;
  dirty: boolean;
  /** Pending mtime from SET_INFO (FileBasicInformation). */
  pendingMtimeMs: number | null;
  deleteOnClose: boolean;
  /** Snapshot of directory entries for QUERY_DIRECTORY pagination. */
  dirEntries: SmbFileStat[] | null;
  dirCursor: number;
  dirPattern: string;
}

function allocSize(size: number): number {
  if (size <= 0) return 0;
  return Math.ceil(size / 4096) * 4096;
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

export interface ShareHostOptions {
  readonly vfs: ShareVfs;
  readonly shares: readonly ShareSpec[];
  readonly isShared: (path: string) => boolean;
  readonly log?: (line: string) => void;
  readonly warn?: (line: string) => void;
}

export class ShareHost {
  readonly #vfs: ShareVfs;
  readonly #shares = new Map<string, ShareSpec>();
  readonly #shareList: readonly ShareSpec[];
  readonly #isShared: (path: string) => boolean;
  readonly #log?: (line: string) => void;
  readonly #warn?: (line: string) => void;

  readonly #handles = new Map<number, OpenHandle>();
  /** VFS record ids created by guests during this server run (drop-box ownership). */
  readonly #dropped = new Set<string>();
  #nextHandleId = 1;
  #bufferedBytes = 0;
  #stopping = false;
  #closed = false;
  #queue: Promise<void> = Promise.resolve();

  constructor(opts: ShareHostOptions) {
    this.#vfs = opts.vfs;
    this.#shareList = opts.shares;
    this.#isShared = opts.isShared;
    this.#log = opts.log;
    this.#warn = opts.warn;
    for (const s of opts.shares) this.#shares.set(s.name.toLowerCase(), s);
  }

  get shares(): readonly ShareSpec[] {
    return this.#shareList;
  }

  /** Number of open handles currently writing a file (for confirmGuestWritesStop). */
  get filesBeingWritten(): number {
    let n = 0;
    for (const h of this.#handles.values()) if (h.write && !h.isDir) n++;
    return n;
  }

  findShare(name: string): ShareSpec | null {
    return this.#shares.get(name.toLowerCase()) ?? null;
  }

  /** Serialize every VFS operation with a bounded timeout so caps never race. */
  #run<T>(label: string, fn: () => Promise<T>): Promise<T> {
    const task = this.#queue.then(async () => {
      if (this.#closed) throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "server closed");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          fn(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new SmbStatusError(NTSTATUS.CANCELLED, `${label} timed out`));
            }, CALL_TIMEOUT_MS);
          }),
        ]);
      } catch (err) {
        if (err instanceof SmbStatusError) throw err;
        const status = mapVfsError(err);
        this.#warn?.(`${label} failed: ${err instanceof Error ? err.message : String(err)}`);
        throw new SmbStatusError(status, err instanceof Error ? err.message : String(err));
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    });
    this.#queue = task.then(
      () => {},
      () => {},
    );
    return task;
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
      if (!match || !match.path) return null;
      curPath = match.path;
      curEntry = match;
    }
    return { entry: curEntry, vfsPath: curPath };
  }

  /** Re-validate an open handle by VFS record id before any read/write/commit. */
  async #validateHandle(handle: OpenHandle): Promise<{ entry: FileEntry; vfsPath: string }> {
    if (!this.#isShared(handle.share.path)) {
      throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "share stopped");
    }
    if (!handle.vfsId) {
      const st = await this.#vfs.stat(handle.share.path);
      if (!st || st.hidden) throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, "root gone");
      return { entry: st, vfsPath: handle.share.path };
    }
    const currentPath = await this.#vfs.pathFor(handle.vfsId);
    if (!currentPath || !this.#insideShare(handle.share, currentPath)) {
      throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, "record left share");
    }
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

  #statOf(share: ShareSpec, entry: FileEntry, bufferedSize?: number): SmbFileStat {
    const isDir = entry.type === "folder";
    const size = isDir ? 0 : (bufferedSize ?? entry.size ?? 0);
    const modifiedMs = typeof entry.modifiedAt === "number" ? entry.modifiedAt : Date.now();
    const createdMs = typeof entry.createdAt === "number" ? entry.createdAt : modifiedMs;
    const isDropped = !!entry.id && this.#dropped.has(entry.id);
    const readOnly = share.readOnly || (!isDir && !isDropped);
    const attributes = isDir
      ? FILE_ATTR.DIRECTORY
      : (readOnly ? FILE_ATTR.READONLY : 0) | FILE_ATTR.ARCHIVE;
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
  open(params: {
    readonly ownerSession: string;
    readonly shareName: string;
    readonly relativePath: string;
    readonly desiredAccess: number;
    readonly createDisposition: number;
    readonly createOptions: number;
  }): Promise<OpenHandleResult> {
    return this.#run(`open(${params.shareName}:${params.relativePath})`, async () => {
      if (this.#stopping) {
        throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "server stopping");
      }
      const share = this.findShare(params.shareName);
      if (!share || !this.#isShared(share.path)) {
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

        const isDropped = !!existing.entry.id && this.#dropped.has(existing.entry.id);
        if (!isDir && (writeIntent || deleteOnClose)) {
          if (share.readOnly) {
            throw new SmbStatusError(NTSTATUS.MEDIA_WRITE_PROTECTED, "share is read-only");
          }
          if (!isDropped) {
            throw new SmbStatusError(
              NTSTATUS.ACCESS_DENIED,
              "drop box: existing files cannot be modified or deleted",
            );
          }
        }
        if (isDir && deleteOnClose) {
          throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "directories cannot be deleted");
        }

        const openForWrite = !isDir && isDropped && writeIntent;
        let buffer: Uint8Array | null = null;
        let dirty = false;
        let createAction: number = CREATE_ACTION.OPENED;
        if (openForWrite) {
          if (
            disp === CREATE_DISP.OVERWRITE ||
            disp === CREATE_DISP.OVERWRITE_IF ||
            disp === CREATE_DISP.SUPERSEDE
          ) {
            buffer = new Uint8Array(0);
            dirty = true;
            createAction =
              disp === CREATE_DISP.SUPERSEDE ? CREATE_ACTION.SUPERSEDED : CREATE_ACTION.OVERWRITTEN;
          } else {
            const blob = await this.#vfs.readBlob(existing.vfsPath);
            if (
              blob.size > MAX_FILE_BYTES ||
              this.#bufferedBytes + blob.size > MAX_BUFFERED_BYTES
            ) {
              throw new SmbStatusError(NTSTATUS.DISK_FULL, "buffer cap exceeded");
            }
            buffer = new Uint8Array(await blob.arrayBuffer());
            this.#bufferedBytes += buffer.length;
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
          dirty,
          pendingMtimeMs: null,
          deleteOnClose: deleteOnClose && isDropped,
          dirEntries: null,
          dirCursor: 0,
          dirPattern: "*",
        };
        this.#handles.set(handleId, handle);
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
      if (wantDir) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "drop box: subfolders cannot be created");
      }
      // Drop-box rule: new files ONLY directly inside the share root (1 segment deep).
      if (parsed.segments.length !== 1) {
        throw new SmbStatusError(
          NTSTATUS.ACCESS_DENIED,
          "drop box: new files may only be placed directly inside the shared folder",
        );
      }
      const leaf = parsed.segments[0] ?? "";
      if (!isValidGuestCreateName(leaf)) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, `invalid guest filename ${leaf}`);
      }
      const targetPath = `${share.path}/${leaf}`;
      // Fresh VFS check that no case-variant already exists.
      const siblings = await this.#vfs.list(share.path);
      if (siblings.some((c) => !!c.name && sameSmbName(c.name, leaf))) {
        throw new SmbStatusError(NTSTATUS.OBJECT_NAME_COLLISION, "file already exists");
      }

      const empty = new Blob([], { type: mimeForName(leaf) });
      const created = await this.#vfs.write(targetPath, {
        type: "file",
        blob: empty,
        size: 0,
        mime: mimeForName(leaf),
        origName: leaf,
        creator: SMB_MADE,
      });
      if (!created.id) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "created record has no id");
      }
      this.#dropped.add(created.id);

      const handleId = this.#nextHandleId++;
      const handle: OpenHandle = {
        id: handleId,
        ownerSession: params.ownerSession,
        share,
        isDir: false,
        vfsPath: created.path ?? targetPath,
        vfsId: created.id,
        write: true,
        blob: null,
        buffer: new Uint8Array(0),
        dirty: true,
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
    });
  }

  /** Read bytes from an open file handle at `offset` (up to `length`). */
  read(handleId: number, offset: number, length: number): Promise<Uint8Array> {
    return this.#run(`read(${String(handleId)})`, async () => {
      const h = this.#handles.get(handleId);
      if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "invalid handle");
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
    return this.#run(`write(${String(handleId)})`, async () => {
      const h = this.#handles.get(handleId);
      if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "invalid handle");
      if (!h.write || !h.buffer || !h.vfsId || !this.#dropped.has(h.vfsId)) {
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
      if (end > h.buffer.length) {
        const grow = end - h.buffer.length;
        if (this.#bufferedBytes + grow > MAX_BUFFERED_BYTES) {
          throw new SmbStatusError(NTSTATUS.DISK_FULL, "buffered write cap exceeded");
        }
        if (this.#vfs.quotaShortfall) {
          const shortfall = await this.#vfs.quotaShortfall(end);
          if (shortfall) throw new SmbStatusError(NTSTATUS.DISK_FULL, shortfall);
        }
        const next = new Uint8Array(end);
        next.set(h.buffer, 0);
        h.buffer = next;
        this.#bufferedBytes += grow;
      }
      h.buffer.set(data, offset);
      h.dirty = true;
      return data.length;
    });
  }

  /** Set EOF / truncation on an open write handle (SET_INFO FileEndOfFileInformation). */
  setEndOfFile(handleId: number, newSize: number): Promise<void> {
    return this.#run(`setEof(${String(handleId)})`, async () => {
      const h = this.#handles.get(handleId);
      if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "invalid handle");
      if (!h.write || !h.buffer || !h.vfsId || !this.#dropped.has(h.vfsId)) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "handle not writable");
      }
      if (!Number.isSafeInteger(newSize) || newSize < 0) {
        throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "invalid EOF");
      }
      if (newSize > MAX_FILE_BYTES) {
        throw new SmbStatusError(NTSTATUS.DISK_FULL, "EOF exceeds cap");
      }
      await this.#validateHandle(h);
      const delta = newSize - h.buffer.length;
      if (delta > 0 && this.#bufferedBytes + delta > MAX_BUFFERED_BYTES) {
        throw new SmbStatusError(NTSTATUS.DISK_FULL, "buffered write cap exceeded");
      }
      const next = new Uint8Array(newSize);
      next.set(h.buffer.subarray(0, Math.min(h.buffer.length, newSize)), 0);
      this.#bufferedBytes += delta;
      h.buffer = next;
      h.dirty = true;
    });
  }

  /** Mark an open guest-created handle for deletion on close (FileDispositionInformation). */
  setDeleteOnClose(handleId: number, del: boolean): Promise<void> {
    return this.#run(`setDelete(${String(handleId)})`, async () => {
      const h = this.#handles.get(handleId);
      if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "invalid handle");
      if (h.isDir || !h.vfsId || !this.#dropped.has(h.vfsId)) {
        throw new SmbStatusError(
          NTSTATUS.ACCESS_DENIED,
          "drop box: existing items cannot be deleted",
        );
      }
      await this.#validateHandle(h);
      h.deleteOnClose = del;
    });
  }

  /** Set pending mtime on a write handle (or harmlessly acknowledge on a share root). */
  setBasicInfo(handleId: number, mtimeMs: number | null): Promise<void> {
    return this.#run(`setBasic(${String(handleId)})`, async () => {
      const h = this.#handles.get(handleId);
      if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "invalid handle");
      await this.#validateHandle(h);
      // Acknowledge folder housekeeping silently so Windows Explorer doesn't abort copies.
      if (h.isDir) return;
      if (!h.vfsId || !this.#dropped.has(h.vfsId)) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "existing file metadata is read-only");
      }
      if (mtimeMs !== null) h.pendingMtimeMs = mtimeMs;
    });
  }

  /** Rename a guest-created drop-box file within the share root. */
  rename(handleId: number, newRelativePath: string, replaceIfExists: boolean): Promise<void> {
    return this.#run(`rename(${String(handleId)})`, async () => {
      const h = this.#handles.get(handleId);
      if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "invalid handle");
      if (h.isDir || !h.vfsId || !this.#dropped.has(h.vfsId)) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "drop box: cannot rename existing item");
      }
      await this.#validateHandle(h);
      const parsed = parseSmbRelativePath(newRelativePath);
      if (!parsed.ok || parsed.stream !== null || parsed.segments.length !== 1) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "drop box: invalid rename target");
      }
      const newName = parsed.segments[0] ?? "";
      if (!isValidGuestCreateName(newName)) {
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "invalid rename target name");
      }
      const siblings = await this.#vfs.list(h.share.path);
      const collision = siblings.find(
        (c) => c.id !== h.vfsId && !!c.name && sameSmbName(c.name, newName),
      );
      if (collision) {
        if (!replaceIfExists || !collision.id || !this.#dropped.has(collision.id)) {
          throw new SmbStatusError(NTSTATUS.OBJECT_NAME_COLLISION, "target already exists");
        }
        await this.#vfs.removeById(collision.id);
        this.#dropped.delete(collision.id);
      }
      const renamed = await this.#vfs.renameById(h.vfsId, { name: newName });
      h.vfsPath = renamed.path ?? `${h.share.path}/${newName}`;
    });
  }

  /** Stat an open handle. */
  statHandle(handleId: number): Promise<SmbFileStat> {
    return this.#run(`stat(${String(handleId)})`, async () => {
      const h = this.#handles.get(handleId);
      if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "invalid handle");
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
    return this.#run(`queryDir(${String(handleId)})`, async () => {
      const h = this.#handles.get(handleId);
      if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "invalid handle");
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
  fsSpace(shareName: string): Promise<{ readonly totalBytes: number; readonly freeBytes: number }> {
    return this.#run(`fsSpace(${shareName})`, async () => {
      const share = this.findShare(shareName);
      if (!share || !this.#isShared(share.path)) {
        throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, "unknown share");
      }
      const free = (await this.#vfs.freeBytes?.()) ?? MAX_FILE_BYTES * 8;
      const clampedFree = Math.max(0, Math.min(free, 16 * 1024 * 1024 * 1024));
      return { totalBytes: Math.max(clampedFree, 1024 * 1024 * 1024), freeBytes: clampedFree };
    });
  }

  /** Close a handle: commit buffered write once by id, or delete if deleteOnClose / stopping. */
  closeHandle(handleId: number, abort = false): Promise<SmbFileStat | null> {
    return this.#run(`close(${String(handleId)})`, async () => {
      const h = this.#handles.get(handleId);
      if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "invalid handle");
      this.#handles.delete(handleId);
      return await this.#finalizeHandle(h, abort);
    });
  }

  async #finalizeHandle(h: OpenHandle, abort: boolean): Promise<SmbFileStat | null> {
    const buf = h.buffer;
    if (buf) {
      this.#bufferedBytes = Math.max(0, this.#bufferedBytes - buf.length);
      h.buffer = null;
    }
    h.blob = null;
    h.dirEntries = null;

    if (!h.vfsId) return null;

    // Delete on explicit deleteOnClose (even if opened with DELETE-only access)
    // OR if a write handle was aborted/stopped mid-write (no half-copied file left behind).
    if (h.deleteOnClose || (h.write && (abort || this.#stopping))) {
      if (this.#dropped.has(h.vfsId)) {
        await this.#vfs.removeById(h.vfsId).catch(() => {});
        this.#dropped.delete(h.vfsId);
      }
      return null;
    }

    if (!h.write) return null;

    if (!h.dirty || !buf) {
      const existing = await this.#vfs.statById(h.vfsId).catch(() => null);
      return existing ? this.#statOf(h.share, existing) : null;
    }

    const { entry, vfsPath } = await this.#validateHandle(h);
    const fileName = entry.name ?? vfsPath.slice(vfsPath.lastIndexOf("/") + 1);
    const bytes = new Uint8Array(buf.byteLength);
    bytes.set(buf);
    const blob = new Blob([bytes], { type: mimeForName(fileName) });
    const session = await this.#vfs.beginSession(vfsPath);
    try {
      const written = await this.#vfs.writeById(
        h.vfsId,
        {
          type: "file",
          blob,
          size: blob.size,
          mime: mimeForName(fileName),
          origName: fileName,
          creator: SMB_MADE,
          ...(h.pendingMtimeMs !== null ? { modifiedAt: h.pendingMtimeMs } : {}),
        },
        { session: session.id },
      );
      if (typeof written.size === "number" && written.size !== blob.size) {
        throw new SmbStatusError(NTSTATUS.DISK_FULL, "committed size mismatch");
      }
      this.#log?.(`commit ${vfsPath} ${String(blob.size)} bytes`);
      return this.#statOf(h.share, written);
    } finally {
      await session.end().catch(() => {});
    }
  }

  /** Abort and clean up every open handle owned by a disconnected TCP/SMB session. */
  async closeSessionHandles(ownerSession: string): Promise<void> {
    const run = this.#queue.then(async () => {
      const owned = [...this.#handles.values()].filter((h) => h.ownerSession === ownerSession);
      for (const h of owned) {
        this.#handles.delete(h.id);
        await this.#finalizeHandle(h, true).catch(() => {});
      }
    });
    this.#queue = run.catch(() => {});
    await run;
  }

  /**
   * Ordered stop: refuse new opens, wait for any in-flight commit, abort and
   * delete any still-open unfinished writes by id so nothing half-copied remains.
   */
  async close(): Promise<void> {
    this.#stopping = true;
    const run = this.#queue.then(async () => {
      const open = [...this.#handles.values()];
      this.#handles.clear();
      for (const h of open) {
        await this.#finalizeHandle(h, true).catch(() => {});
      }
      this.#closed = true;
      this.#bufferedBytes = 0;
    });
    this.#queue = run.catch(() => {});
    await run;
  }
}
