// Worker-direct POSIX filesystem engine over YoreFS's OPFS ByteTree + MetaStore
// rooted at `appDataFolder("linux")` (#2562).
//
// Runs directly next to OPFS storage inside a worker (never bouncing through the
// main-thread VFS API), while sharing the exact same `home/Library/linux/...`
// OPFS tree and `entries` metadata store as `tree-user-fs.ts` so Filer and Yore
// apps see ordinary files and folders.
//
// Supports full POSIX / 9P2000.L semantics:
//   - uid, gid, full st_mode (incl. suid/sgid/sticky), nanosecond atime/mtime/ctime
//   - symlinks (raw POSIX target)
//   - hard links (shared inodeId, shared bytes/metadata/xattrs, accurate nlink)
//   - special files: FIFO, socket, char/block devices with major/minor rdev
//   - binary extended attributes (get/list/set/remove with XATTR_CREATE/REPLACE)
//   - case-sensitive names (any UTF-8 except '/' and NUL, <= 255 bytes)
//   - atomic rename (incl. rename-over open files and directory cycle checks)
//   - fsync (byte flush + durable metadata commit)
//   - O_TMPFILE and unlinked-open-inode semantics (via private/linux-unlinked/)
//   - hard delete on unlink (never moves to Trash)
//   - configurable cache modes (`loose` vs `none`, per-path prefix rules)

import { YoreError } from "../../../std/errors.ts";
import { USER_FS_ROOT_ID } from "../../../system/files/internal/user-fs-contract.ts";
import { HOME_DIR, PRIVATE_DIR } from "../../../system/files/internal/backends/tree-user-fs.ts";
import type {
  ByteTree,
  EntryRow,
  MetaStore,
  TreeEntry,
} from "../../../system/files/internal/backends/tree-store.ts";
import { LINUX_ROOT_SUBPATH } from "../../../system/files/internal/folder-policy.ts";
import {
  S_IFREG,
  S_PERM_MASK,
  clonePosixMeta,
  defaultPosixMeta,
  isDevicePosixKind,
  isSpecialPosixKind,
  kindFromMode,
  linuxMakeDev,
  modeTypeForKind,
  msFromTimespec,
  posixKindToRecordType,
  posixMetaFromRecord,
  timespecFromMs,
  validatePosixName,
  type LinuxPosixMeta,
  type PosixNodeKind,
  type PosixTimespec,
} from "../../../system/files/internal/linux-posix.ts";
import { mimeForName } from "../../../system/files/internal/mime.ts";
import { P9_DOTL_O, P9_SETATTR, P9_XATTR_CREATE, P9_XATTR_REPLACE } from "./ninep-protocol.ts";

const UNLINKED_DIR = `${PRIVATE_DIR}/linux-unlinked`;
const BLOCK_SIZE = 64 * 1024;
const enc = new TextEncoder();

export type LinuxRootCacheMode = "loose" | "none";

export interface LinuxRootCacheRule {
  /** Guest-root-relative path prefix (e.g. "/nix/store", "/home"). */
  readonly prefix: string;
  readonly mode: LinuxRootCacheMode;
}

export interface LinuxRootCachePolicy {
  readonly defaultMode: LinuxRootCacheMode;
  readonly rules?: readonly LinuxRootCacheRule[];
}

export function defaultLinuxRootCachePolicy(): LinuxRootCachePolicy {
  return {
    defaultMode: "none",
    rules: [
      { prefix: "/nix/store", mode: "loose" },
      { prefix: "/home", mode: "none" },
    ],
  };
}

function normalizeGuestPath(path: string): string {
  if (!path || path === "/") return "/";
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed) return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function resolveCacheMode(
  guestPath: string,
  policy: LinuxRootCachePolicy,
): LinuxRootCacheMode {
  const norm = normalizeGuestPath(guestPath);
  const rules = policy.rules;
  if (!rules || rules.length === 0) return policy.defaultMode;
  let bestLen = -1;
  let bestMode: LinuxRootCacheMode = policy.defaultMode;
  for (const rule of rules) {
    const prefix = normalizeGuestPath(rule.prefix);
    const matches = prefix === "/" || norm === prefix || norm.startsWith(`${prefix}/`);
    if (matches && prefix.length > bestLen) {
      bestLen = prefix.length;
      bestMode = rule.mode;
    }
  }
  return bestMode;
}

export function mountOptionsForCacheMode(
  mode: LinuxRootCacheMode,
  options: { readonly msize?: number; readonly trans?: string } = {},
): string {
  const trans = options.trans ?? "virtio";
  const msize = options.msize ?? 512 * 1024;
  return `trans=${trans},version=9p2000.L,msize=${String(msize)},cache=${mode}`;
}

export interface LinuxRootStat {
  readonly inodeId: string;
  readonly ino: number;
  readonly kind: PosixNodeKind;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  readonly nlink: number;
  readonly rdev: number;
  readonly size: number;
  readonly blksize: number;
  readonly blocks: number;
  readonly atime: PosixTimespec;
  readonly mtime: PosixTimespec;
  readonly ctime: PosixTimespec;
  readonly gen: number;
  readonly dataVersion: number;
  readonly target?: string;
}

export interface LinuxRootDirEntry {
  readonly name: string;
  readonly inodeId: string;
  readonly ino: number;
  readonly kind: PosixNodeKind;
  readonly version: number;
}

export interface LinuxRootSetAttr {
  readonly valid: number;
  readonly mode?: number;
  readonly uid?: number;
  readonly gid?: number;
  readonly size?: number;
  readonly atime?: PosixTimespec;
  readonly mtime?: PosixTimespec;
}

export interface LinuxRootOpenHandle {
  readonly handleId: number;
  readonly inodeId: string;
  readonly flags: number;
}

export interface LinuxRootFsMetrics {
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly opfsStats: number;
  readonly opfsReads: number;
  readonly opfsWrites: number;
  readonly inodes: number;
  readonly openInodes: number;
}

export interface LinuxRootFsOptions {
  readonly tree: ByteTree;
  readonly meta: MetaStore;
  /** Home-relative subpath of the Linux root (defaults to `LINUX_ROOT_SUBPATH`). */
  readonly rootSubPath?: string;
  readonly cachePolicy?: LinuxRootCachePolicy;
  readonly createId?: () => string;
  readonly now?: () => number;
}

export interface LinuxRootFs {
  readonly rootInodeId: string;
  init(): Promise<void>;
  dispose(): Promise<void>;
  getCachePolicy(): LinuxRootCachePolicy;
  setCachePolicy(policy: LinuxRootCachePolicy): void;
  cacheModeForPath(guestPath: string): LinuxRootCacheMode;
  invalidate(guestPath?: string): void;
  pathOfInode(inodeId: string): string | null;
  metrics(): LinuxRootFsMetrics;

  lookup(dirInodeId: string, name: string): Promise<LinuxRootStat | null>;
  getattr(inodeId: string): Promise<LinuxRootStat>;
  setattr(inodeId: string, patch: LinuxRootSetAttr): Promise<LinuxRootStat>;
  readdir(dirInodeId: string): Promise<LinuxRootDirEntry[]>;

  open(inodeId: string, flags: number): Promise<LinuxRootOpenHandle>;
  createFile(
    dirInodeId: string,
    name: string,
    mode: number,
    uid: number,
    gid: number,
    flags: number,
  ): Promise<{ stat: LinuxRootStat; handle: LinuxRootOpenHandle }>;
  createTmpFile(
    dirInodeId: string,
    mode: number,
    uid: number,
    gid: number,
    flags: number,
  ): Promise<{ stat: LinuxRootStat; handle: LinuxRootOpenHandle }>;
  read(
    handle: LinuxRootOpenHandle,
    offset: number,
    count: number,
  ): Promise<Uint8Array<ArrayBuffer>>;
  write(handle: LinuxRootOpenHandle, offset: number, data: Uint8Array): Promise<number>;
  fsync(handle: LinuxRootOpenHandle, datasync: boolean): Promise<void>;
  close(handle: LinuxRootOpenHandle): Promise<void>;

  mkdir(
    dirInodeId: string,
    name: string,
    mode: number,
    uid: number,
    gid: number,
  ): Promise<LinuxRootStat>;
  symlink(
    dirInodeId: string,
    name: string,
    target: string,
    uid: number,
    gid: number,
  ): Promise<LinuxRootStat>;
  readlink(inodeId: string): Promise<string>;
  mknod(
    dirInodeId: string,
    name: string,
    mode: number,
    major: number,
    minor: number,
    uid: number,
    gid: number,
  ): Promise<LinuxRootStat>;
  link(targetInodeId: string, newDirInodeId: string, newName: string): Promise<void>;
  unlink(dirInodeId: string, name: string, isDir: boolean): Promise<void>;
  rename(
    oldDirInodeId: string,
    oldName: string,
    newDirInodeId: string,
    newName: string,
  ): Promise<void>;

  listxattr(inodeId: string): Promise<Uint8Array<ArrayBuffer>>;
  getxattr(inodeId: string, name: string): Promise<Uint8Array<ArrayBuffer>>;
  setxattr(inodeId: string, name: string, value: Uint8Array, flags: number): Promise<void>;
  removexattr(inodeId: string, name: string): Promise<void>;
}

interface InodeState {
  readonly inodeId: string;
  readonly ino: number;
  posix: LinuxPosixMeta;
  /** Logical byte size (for symlink: UTF-8 byte length of target; for dir: 0). */
  size: number;
  /** True when a regular file was loaded from a MetaStore row without attrs.size and not yet stat'd in OPFS. */
  sizeUnknown?: boolean;
  /** Live OPFS mtime observed on disk, for external-edit detection under cache=none. */
  diskModifiedAt: number;
  /** Symlink target when posix.kind === "symlink". */
  target?: string;
  gen: number;
  dataVersion: number;
}

interface OpenInodeState {
  refCount: number;
  dirty: boolean;
  metaDirty: boolean;
  size: number;
  baseBlob: Blob | null;
  blocks: Map<number, Uint8Array<ArrayBuffer>>;
  /** Backing path in `private/linux-unlinked/` when nlink === 0. */
  unlinkedPath: string | null;
}

function defaultCreateId(): string {
  return crypto.randomUUID();
}

function encodeFileName(value: string): string {
  return encodeURIComponent(value).replace(/\./g, "%2E");
}

function joinTreePath(base: string, name: string): string {
  return base ? `${base}/${name}` : name;
}

function unsharedCopy(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out;
}

function resizeBlob(blob: Blob, size: number): Blob {
  if (size <= blob.size) return blob.slice(0, size);
  let gap = size - blob.size;
  let zeros = new Blob([new Uint8Array(1)]);
  const parts: BlobPart[] = [blob];
  while (gap > 0) {
    if (gap % 2 === 1) parts.push(zeros);
    gap = Math.floor(gap / 2);
    if (gap > 0) zeros = new Blob([zeros, zeros]);
  }
  return new Blob(parts);
}

function assembleRange(
  baseBlob: Blob,
  blocks: ReadonlyMap<number, Uint8Array<ArrayBuffer>>,
  start: number,
  end: number,
): Blob {
  if (end <= start) return new Blob([]);
  const parts: BlobPart[] = [];
  let at = start;
  const indices = [...blocks.keys()].sort((a, b) => a - b);
  for (const index of indices) {
    const left = index * BLOCK_SIZE;
    const right = left + BLOCK_SIZE;
    if (right <= start || left >= end) continue;
    if (left > at) {
      const sliceEnd = Math.min(left, baseBlob.size);
      if (at < sliceEnd) parts.push(baseBlob.slice(at, sliceEnd));
      if (left > Math.max(at, sliceEnd)) {
        parts.push(resizeBlob(new Blob([]), left - Math.max(at, sliceEnd)));
      }
    }
    const block = blocks.get(index);
    if (block) {
      const bStart = Math.max(0, start - left);
      const bEnd = Math.min(BLOCK_SIZE, end - left);
      parts.push(block.subarray(bStart, bEnd));
    }
    at = Math.min(end, right);
  }
  if (end > at) {
    const sliceEnd = Math.min(end, baseBlob.size);
    if (at < sliceEnd) parts.push(baseBlob.slice(at, sliceEnd));
    if (end > Math.max(at, sliceEnd)) {
      parts.push(resizeBlob(new Blob([]), end - Math.max(at, sliceEnd)));
    }
  }
  return new Blob(parts);
}

export function createLinuxRootFs(options: LinuxRootFsOptions): LinuxRootFs {
  const { tree, meta } = options;
  const rootSubPath = normalizeGuestPath(options.rootSubPath ?? LINUX_ROOT_SUBPATH);
  const rootSegments = rootSubPath.split("/").filter(Boolean);
  if (rootSegments.length === 0) {
    throw new YoreError("EINVAL: Linux rootSubPath must be non-root", "EINVAL");
  }
  const treeRootPrefix = `${HOME_DIR}/${rootSegments.join("/")}`;
  const createId = options.createId ?? defaultCreateId;
  const now = options.now ?? Date.now;

  let cachePolicy: LinuxRootCachePolicy = options.cachePolicy ?? defaultLinuxRootCachePolicy();
  let initialized = false;
  let rootInodeId = "";
  let nextIno = 1;
  let nextHandleId = 1;

  // Metrics
  let cacheHits = 0;
  let cacheMisses = 0;
  let opfsStats = 0;
  let opfsReads = 0;
  let opfsWrites = 0;

  // In-memory index for the Linux root subtree
  const inodes = new Map<string, InodeState>();
  const entryRows = new Map<string, EntryRow>();
  const entryToInode = new Map<string, string>();
  const inodeEntries = new Map<string, Set<string>>();
  /** dirInodeId → (childName → entryId) */
  const dentries = new Map<string, Map<string, string>>();
  /** dirInodeId → parentDirInodeId (root maps to itself) */
  const dirParent = new Map<string, string>();
  /** Directories whose OPFS children have been enumerated at least once. */
  const loadedDirs = new Set<string>();
  /** Negative lookup cache (dirInodeId → Set<missingName>) used under cache=loose. */
  const negativeCache = new Map<string, Set<string>>();
  /** Open inode state keyed by canonical inodeId. */
  const openInodes = new Map<string, OpenInodeState>();
  /** Active open handles keyed by handleId. */
  const openHandles = new Map<number, LinuxRootOpenHandle>();

  function clearNegative(dirInodeId: string, name?: string) {
    if (name === undefined) negativeCache.delete(dirInodeId);
    else negativeCache.get(dirInodeId)?.delete(name);
  }

  function recordNegative(dirInodeId: string, name: string) {
    let set = negativeCache.get(dirInodeId);
    if (!set) {
      set = new Set();
      negativeCache.set(dirInodeId, set);
    }
    set.add(name);
  }

  function childMap(dirInodeId: string): Map<string, string> {
    let map = dentries.get(dirInodeId);
    if (!map) {
      map = new Map();
      dentries.set(dirInodeId, map);
    }
    return map;
  }

  function entrySetFor(inodeId: string): Set<string> {
    let set = inodeEntries.get(inodeId);
    if (!set) {
      set = new Set();
      inodeEntries.set(inodeId, set);
    }
    return set;
  }

  function guestPathOfEntry(entryId: string): string | null {
    if (entryId === rootInodeId) return "/";
    const parts: string[] = [];
    let cur = entryRows.get(entryId);
    let guard = 0;
    while (cur && cur.id !== rootInodeId && guard++ < 256) {
      parts.push(cur.name);
      if (!cur.parentId) return null;
      if (cur.parentId === rootInodeId) break;
      cur = entryRows.get(cur.parentId);
    }
    if (!cur) return null;
    parts.reverse();
    return `/${parts.join("/")}`;
  }

  function guestPathOfInode(inodeId: string): string | null {
    if (inodeId === rootInodeId) return "/";
    const entries = inodeEntries.get(inodeId);
    if (!entries || entries.size === 0) return null;
    const first = entries.values().next().value;
    return first ? guestPathOfEntry(first) : null;
  }

  function treePathForGuestPath(guestPath: string): string {
    const norm = normalizeGuestPath(guestPath);
    return norm === "/" ? treeRootPrefix : `${treeRootPrefix}${norm}`;
  }

  function treePathOfEntry(entryId: string): string | null {
    const gp = guestPathOfEntry(entryId);
    return gp === null ? null : treePathForGuestPath(gp);
  }

  function treePathsOfInode(inodeId: string): string[] {
    if (inodeId === rootInodeId) return [treeRootPrefix];
    const entries = inodeEntries.get(inodeId);
    if (!entries) return [];
    const out: string[] = [];
    for (const entryId of entries) {
      const tp = treePathOfEntry(entryId);
      if (tp) out.push(tp);
    }
    return out;
  }

  function cacheModeForDirAndName(dirInodeId: string, name?: string): LinuxRootCacheMode {
    const base = guestPathOfInode(dirInodeId) ?? "/";
    const gp = name ? (base === "/" ? `/${name}` : `${base}/${name}`) : base;
    return resolveCacheMode(gp, cachePolicy);
  }

  function buildEntryRow(
    entryId: string,
    parentId: string | null,
    name: string,
    inode: InodeState,
  ): EntryRow {
    const kind: TreeEntry["kind"] = inode.posix.kind === "directory" ? "directory" : "file";
    const recordType = posixKindToRecordType(inode.posix.kind);
    const attrs: Record<string, unknown> = {
      type: recordType,
      versioning: false,
      posix: clonePosixMeta(inode.posix),
    };
    if (inode.posix.kind === "symlink") {
      attrs.target = inode.target ?? "";
    } else if (inode.posix.kind === "file") {
      attrs.mime = mimeForName(name);
      attrs.size = inode.size;
    }
    const content =
      inode.posix.kind === "directory" ||
      inode.posix.kind === "symlink" ||
      isSpecialPosixKind(inode.posix.kind)
        ? "none"
        : "blob";
    return {
      id: entryId,
      parentId,
      name,
      kind,
      attrs,
      modifiedAt: msFromTimespec(inode.posix.mtime),
      content,
      contentType: content === "blob" ? mimeForName(name) : "",
      gen: inode.gen,
      forks: {},
    };
  }

  function statOfInode(inode: InodeState): LinuxRootStat {
    const open = openInodes.get(inode.inodeId);
    const size =
      inode.posix.kind === "directory"
        ? 0
        : inode.posix.kind === "symlink"
          ? enc.encode(inode.target ?? "").byteLength
          : (open?.size ?? inode.size);
    return {
      inodeId: inode.inodeId,
      ino: inode.ino,
      kind: inode.posix.kind,
      mode: inode.posix.mode,
      uid: inode.posix.uid,
      gid: inode.posix.gid,
      nlink: inode.posix.nlink,
      rdev: inode.posix.rdev,
      size,
      blksize: 4096,
      blocks: Math.ceil(size / 512),
      atime: { ...inode.posix.atime },
      mtime: { ...inode.posix.mtime },
      ctime: { ...inode.posix.ctime },
      gen: inode.gen,
      dataVersion: inode.dataVersion,
      ...(inode.posix.kind === "symlink" ? { target: inode.target ?? "" } : {}),
    };
  }

  function requireInode(inodeId: string): InodeState {
    const inode = inodes.get(inodeId);
    if (!inode) throw new YoreError(`ENOENT: inode ${inodeId}`, "ENOENT");
    return inode;
  }

  function requireDir(dirInodeId: string): InodeState {
    const dir = requireInode(dirInodeId);
    if (dir.posix.kind !== "directory") {
      throw new YoreError(`ENOTDIR: ${dirInodeId}`, "ENOTDIR");
    }
    return dir;
  }

  async function persistInodeRows(inode: InodeState, durable = false): Promise<void> {
    const entries = inodeEntries.get(inode.inodeId);
    if (!entries || entries.size === 0) return;
    const rows: EntryRow[] = [];
    for (const entryId of entries) {
      const prior = entryRows.get(entryId);
      if (!prior) continue;
      const updated = buildEntryRow(entryId, prior.parentId, prior.name, inode);
      entryRows.set(entryId, updated);
      rows.push(updated);
    }
    if (rows.length === 0) return;
    await meta.transact(
      "readwrite",
      async (tx) => {
        for (const row of rows) await tx.put("entries", row);
      },
      { durable },
    );
  }

  async function opfsStat(path: string): Promise<TreeEntry | null> {
    opfsStats += 1;
    return tree.stat(path);
  }

  async function opfsRead(path: string): Promise<Blob> {
    opfsReads += 1;
    return tree.read(path);
  }

  async function opfsWrite(path: string, data: Blob): Promise<void> {
    opfsWrites += 1;
    await tree.write(path, data);
  }

  function registerRowInMemory(row: EntryRow, treeEntry?: TreeEntry | null): InodeState {
    const posix = posixMetaFromRecord(
      {
        id: row.id,
        type:
          typeof row.attrs.type === "string"
            ? row.attrs.type
            : row.kind === "directory"
              ? "folder"
              : "file",
        modifiedAt: row.modifiedAt,
        posix: row.attrs.posix,
      },
      row.kind === "directory" ? "directory" : undefined,
    );
    const inodeId = posix.inodeId ?? row.id;
    let inode = inodes.get(inodeId);
    if (!inode) {
      const target =
        posix.kind === "symlink" && typeof row.attrs.target === "string"
          ? row.attrs.target
          : undefined;
      const hasKnownSize =
        posix.kind !== "file" ||
        (treeEntry !== undefined && treeEntry !== null) ||
        typeof row.attrs.size === "number";
      const size =
        posix.kind === "directory"
          ? 0
          : posix.kind === "symlink"
            ? enc.encode(target ?? "").byteLength
            : (treeEntry?.size ?? (typeof row.attrs.size === "number" ? row.attrs.size : 0));
      inode = {
        inodeId,
        ino: nextIno++,
        posix: { ...posix, inodeId },
        size,
        ...(hasKnownSize ? {} : { sizeUnknown: true }),
        diskModifiedAt: treeEntry?.modifiedAt ?? row.modifiedAt,
        ...(target !== undefined ? { target } : {}),
        gen: row.gen,
        dataVersion: 1,
      };
      inodes.set(inodeId, inode);
    }
    entryRows.set(row.id, row);
    entryToInode.set(row.id, inodeId);
    const set = entrySetFor(inodeId);
    set.add(row.id);
    if (inode.posix.kind !== "directory" && inode.posix.nlink < set.size) {
      inode.posix = { ...inode.posix, nlink: set.size };
    }
    if (row.parentId && row.id !== rootInodeId) {
      const parentInode = entryToInode.get(row.parentId) ?? row.parentId;
      childMap(parentInode).set(row.name, row.id);
      if (inode.posix.kind === "directory") {
        dirParent.set(inodeId, parentInode);
      }
    }
    return inode;
  }

  /** Adopt an unrowed OPFS file/folder created externally (e.g. by Filer/Text) into MetaStore + cache. */
  async function adoptExternalEntry(
    dirInodeId: string,
    name: string,
    disk: TreeEntry,
  ): Promise<InodeState> {
    const id = createId();
    const kind: PosixNodeKind = disk.kind === "directory" ? "directory" : "file";
    const stamp = disk.modifiedAt || now();
    const posix = defaultPosixMeta(kind, stamp, { inodeId: id });
    const inode: InodeState = {
      inodeId: id,
      ino: nextIno++,
      posix,
      size: kind === "directory" ? 0 : disk.size,
      diskModifiedAt: disk.modifiedAt,
      gen: 0,
      dataVersion: 1,
    };
    const row = buildEntryRow(id, dirInodeId, name, inode);
    await meta.transact("readwrite", async (tx) => {
      await tx.put("entries", row);
    });
    inodes.set(id, inode);
    entryRows.set(id, row);
    entryToInode.set(id, id);
    entrySetFor(id).add(id);
    childMap(dirInodeId).set(name, id);
    if (kind === "directory") {
      dirParent.set(id, dirInodeId);
      const parent = inodes.get(dirInodeId);
      if (parent) {
        parent.posix = { ...parent.posix, nlink: parent.posix.nlink + 1 };
      }
    }
    clearNegative(dirInodeId, name);
    return inode;
  }

  function removeCachedEntry(dirInodeId: string, name: string, entryId: string): void {
    childMap(dirInodeId).delete(name);
    entryRows.delete(entryId);
    const inodeId = entryToInode.get(entryId);
    entryToInode.delete(entryId);
    if (!inodeId) return;
    const set = inodeEntries.get(inodeId);
    if (set) {
      set.delete(entryId);
      if (set.size === 0) {
        inodeEntries.delete(inodeId);
        if (!openInodes.has(inodeId)) inodes.delete(inodeId);
      }
    }
    dirParent.delete(inodeId);
    dentries.delete(inodeId);
    loadedDirs.delete(inodeId);
  }

  /** Revalidate one cached child against live OPFS state (used under cache=none). */
  async function revalidateChild(dirInodeId: string, name: string): Promise<InodeState | null> {
    const dirTreePath = treePathOfEntry(dirInodeId);
    if (dirTreePath === null) return null;
    const childTreePath = joinTreePath(dirTreePath, name);
    const disk = await opfsStat(childTreePath);
    const existingEntryId = dentries.get(dirInodeId)?.get(name);

    if (!disk) {
      if (existingEntryId) {
        const inodeId = entryToInode.get(existingEntryId);
        if (inodeId && openInodes.get(inodeId)?.dirty) {
          // Locally created/modified dirty file not flushed yet
          return inodes.get(inodeId) ?? null;
        }
        removeCachedEntry(dirInodeId, name, existingEntryId);
        await meta.transact("readwrite", (tx) => tx.delete("entries", existingEntryId));
      }
      return null;
    }

    if (!existingEntryId) {
      // Check MetaStore first (a YoreFS app like Text may have written an EntryRow + file!)
      const rows = await meta.transact("readonly", (tx) =>
        tx.getAllBy("entries", "byLocation", [dirInodeId, name]),
      );
      const match = rows.find((r) => r.kind === disk.kind);
      if (match) return registerRowInMemory(match, disk);
      return adoptExternalEntry(dirInodeId, name, disk);
    }

    const inodeId = entryToInode.get(existingEntryId);
    const inode = inodeId ? inodes.get(inodeId) : undefined;
    if (!inode) return adoptExternalEntry(dirInodeId, name, disk);

    // If the kind on disk changed externally, re-adopt
    const expectedKind = inode.posix.kind === "directory" ? "directory" : "file";
    if (disk.kind !== expectedKind) {
      removeCachedEntry(dirInodeId, name, existingEntryId);
      return adoptExternalEntry(dirInodeId, name, disk);
    }

    const open = openInodes.get(inode.inodeId);
    if (!open?.dirty && inode.posix.kind === "file") {
      inode.sizeUnknown = false;
      if (
        disk.size !== inode.size ||
        (disk.modifiedAt > 0 && disk.modifiedAt !== inode.diskModifiedAt)
      ) {
        inode.size = disk.size;
        inode.diskModifiedAt = disk.modifiedAt;
        if (disk.modifiedAt > 0) {
          const ts = timespecFromMs(disk.modifiedAt);
          inode.posix = { ...inode.posix, mtime: ts, ctime: ts };
        }
        inode.dataVersion += 1;
        if (open) {
          open.size = disk.size;
          open.baseBlob = null;
          open.blocks.clear();
        }
      }
    }
    return inode;
  }

  /** Reconcile a directory's children with live OPFS `list()`. */
  async function syncDirectoryFromDisk(dirInodeId: string): Promise<void> {
    const dirTreePath = treePathOfEntry(dirInodeId);
    if (dirTreePath === null) return;
    const diskEntries = await tree.list(dirTreePath);
    const diskByName = new Map<string, TreeEntry>();
    for (const entry of diskEntries) diskByName.set(entry.name, entry);

    const children = childMap(dirInodeId);
    // Drop cached children that disappeared externally
    for (const [name, entryId] of Array.from(children.entries())) {
      if (!diskByName.has(name)) {
        const inodeId = entryToInode.get(entryId);
        if (inodeId && openInodes.get(inodeId)?.dirty) continue;
        removeCachedEntry(dirInodeId, name, entryId);
      }
    }

    // Check MetaStore for any rows added externally (e.g. by Filer/Text)
    const metaChildren = await meta.transact("readonly", (tx) =>
      tx.getAllBy("entries", "byParent", dirInodeId),
    );
    const metaByName = new Map<string, EntryRow>();
    for (const row of metaChildren) metaByName.set(`${row.kind}:${row.name}`, row);

    for (const disk of diskEntries) {
      const existingEntryId = children.get(disk.name);
      if (!existingEntryId) {
        const row = metaByName.get(`${disk.kind}:${disk.name}`);
        if (row) registerRowInMemory(row, disk);
        else await adoptExternalEntry(dirInodeId, disk.name, disk);
      } else {
        const inodeId = entryToInode.get(existingEntryId);
        const inode = inodeId ? inodes.get(inodeId) : undefined;
        const open = inodeId ? openInodes.get(inodeId) : undefined;
        if (inode && !open?.dirty && inode.posix.kind === "file") {
          if (
            disk.size !== inode.size ||
            (disk.modifiedAt > 0 && disk.modifiedAt !== inode.diskModifiedAt)
          ) {
            inode.size = disk.size;
            inode.diskModifiedAt = disk.modifiedAt;
            if (disk.modifiedAt > 0) {
              const ts = timespecFromMs(disk.modifiedAt);
              inode.posix = { ...inode.posix, mtime: ts, ctime: ts };
            }
            inode.dataVersion += 1;
          }
        }
      }
    }
    loadedDirs.add(dirInodeId);
    clearNegative(dirInodeId);
  }

  /** Flush any dirty bytes and metadata of an open inode to OPFS & MetaStore. */
  async function flushInode(inodeId: string, durable: boolean): Promise<void> {
    const inode = inodes.get(inodeId);
    const open = openInodes.get(inodeId);
    if (!inode || !open) return;

    if (open.dirty && inode.posix.kind === "file") {
      const base = open.baseBlob ?? new Blob([]);
      const blob = assembleRange(base, open.blocks, 0, open.size);
      const targets = open.unlinkedPath ? [open.unlinkedPath] : treePathsOfInode(inodeId);
      for (const target of targets) {
        await opfsWrite(target, blob);
      }
      inode.size = open.size;
      inode.sizeUnknown = false;
      inode.gen += 1;
      inode.dataVersion += 1;
      const firstTarget = targets[0];
      if (firstTarget) {
        const st = await opfsStat(firstTarget);
        if (st) inode.diskModifiedAt = st.modifiedAt;
      }
      open.baseBlob = blob;
      open.blocks.clear();
      open.dirty = false;
      open.metaDirty = true;
    }

    if (open.metaDirty || durable) {
      if (inode.posix.nlink > 0) {
        await persistInodeRows(inode, durable);
      }
      open.metaDirty = false;
    }
  }

  async function ensureOpenBaseBlob(inode: InodeState, open: OpenInodeState): Promise<Blob> {
    if (open.baseBlob) return open.baseBlob;
    const path = open.unlinkedPath ?? treePathsOfInode(inode.inodeId)[0];
    if (!path) {
      open.baseBlob = new Blob([]);
      return open.baseBlob;
    }
    try {
      const blob = await opfsRead(path);
      open.baseBlob = blob;
      if (!open.dirty) open.size = blob.size;
      return blob;
    } catch {
      open.baseBlob = new Blob([]);
      return open.baseBlob;
    }
  }

  function acquireOpenInode(inode: InodeState, initialBlob?: Blob): OpenInodeState {
    let open = openInodes.get(inode.inodeId);
    if (!open) {
      open = {
        refCount: 0,
        dirty: false,
        metaDirty: false,
        size: inode.size,
        baseBlob: initialBlob ?? null,
        blocks: new Map(),
        unlinkedPath: null,
      };
      openInodes.set(inode.inodeId, open);
    }
    open.refCount += 1;
    return open;
  }

  async function ensureMetaDirChain(): Promise<string> {
    // Ensure __root__ → Library → linux exist in MetaStore (reusing existing rows).
    return meta.transact("readwrite", async (tx) => {
      let rootRow = await tx.get("entries", USER_FS_ROOT_ID);
      if (!rootRow) {
        rootRow = {
          id: USER_FS_ROOT_ID,
          parentId: null,
          name: "",
          kind: "directory",
          attrs: { type: "folder" },
          modifiedAt: now(),
          content: "none",
          contentType: "",
          gen: 0,
          forks: {},
        };
        await tx.put("entries", rootRow);
      }
      let parentId = USER_FS_ROOT_ID;
      for (let i = 0; i < rootSegments.length; i++) {
        const seg = rootSegments[i] as string;
        const isTarget = i === rootSegments.length - 1;
        const matches = await tx.getAllBy("entries", "byLocation", [parentId, seg]);
        let row = matches.find((r) => r.kind === "directory");
        if (!row) {
          const id = createId();
          const ts = now();
          const attrs: Record<string, unknown> = isTarget
            ? {
                type: "folder",
                versioning: false,
                posix: defaultPosixMeta("directory", ts, { inodeId: id }),
              }
            : { type: "folder" };
          row = {
            id,
            parentId,
            name: seg,
            kind: "directory",
            attrs,
            modifiedAt: ts,
            content: "none",
            contentType: "",
            gen: 0,
            forks: {},
          };
          await tx.put("entries", row);
        } else if (isTarget && !row.attrs.posix) {
          row = {
            ...row,
            attrs: {
              ...row.attrs,
              versioning: false,
              posix: defaultPosixMeta("directory", row.modifiedAt || now(), { inodeId: row.id }),
            },
          };
          await tx.put("entries", row);
        }
        parentId = row.id;
      }
      return parentId;
    });
  }

  async function loadExistingSubtree(linuxRootId: string): Promise<void> {
    const allRows = await meta.transact("readonly", (tx) => tx.getAll("entries"));
    const byId = new Map<string, EntryRow>();
    const byParent = new Map<string, EntryRow[]>();
    for (const row of allRows) {
      byId.set(row.id, row);
      if (row.parentId) {
        let list = byParent.get(row.parentId);
        if (!list) {
          list = [];
          byParent.set(row.parentId, list);
        }
        list.push(row);
      }
    }
    const rootRow = byId.get(linuxRootId);
    if (!rootRow) throw new YoreError("EIO: Linux root metadata row missing", "EIO");
    registerRowInMemory(rootRow);
    dirParent.set(linuxRootId, linuxRootId);

    // BFS down the Linux root subtree
    const queue: string[] = [linuxRootId];
    while (queue.length > 0) {
      const parentId = queue.shift() as string;
      const children = byParent.get(parentId) ?? [];
      for (const child of children) {
        const inode = registerRowInMemory(child);
        if (inode.posix.kind === "directory") {
          queue.push(child.id);
        }
      }
    }

    // Recompute directory nlinks (2 + number of subdirectory children)
    for (const inode of inodes.values()) {
      if (inode.posix.kind !== "directory") continue;
      let subdirs = 0;
      const kids = dentries.get(inode.inodeId);
      if (kids) {
        for (const entryId of kids.values()) {
          const kidInodeId = entryToInode.get(entryId);
          const kidInode = kidInodeId ? inodes.get(kidInodeId) : undefined;
          if (kidInode?.posix.kind === "directory") subdirs += 1;
        }
      }
      inode.posix = { ...inode.posix, nlink: 2 + subdirs };
    }
  }

  async function moveTreeDirectory(fromPath: string, toPath: string): Promise<void> {
    if (tree.moveDirectory) {
      await tree.moveDirectory(fromPath, toPath);
      return;
    }
    await tree.mkdir(toPath);
    for (const entry of await tree.list(fromPath)) {
      const a = joinTreePath(fromPath, entry.name);
      const b = joinTreePath(toPath, entry.name);
      if (entry.kind === "directory") {
        await moveTreeDirectory(a, b);
      } else {
        await tree.move(a, b);
      }
    }
    await tree.remove(fromPath, { recursive: true });
  }

  function isDescendantDir(candidateId: string, ancestorId: string): boolean {
    let cur: string | undefined = candidateId;
    let guard = 0;
    while (cur && guard++ < 512) {
      if (cur === ancestorId) return true;
      const parent = dirParent.get(cur);
      if (!parent || parent === cur) return false;
      cur = parent;
    }
    return false;
  }

  const fs: LinuxRootFs = {
    get rootInodeId() {
      return rootInodeId;
    },

    async init() {
      if (initialized) return;
      // Ensure physical OPFS directory chain exists
      await tree.mkdir(HOME_DIR);
      let acc = HOME_DIR;
      for (const seg of rootSegments) {
        acc = `${acc}/${seg}`;
        await tree.mkdir(acc);
      }
      await tree.mkdir(PRIVATE_DIR);
      await tree.mkdir(UNLINKED_DIR);

      // Sweep any abandoned unlinked-open files from a prior crash
      const staleUnlinked = await tree.list(UNLINKED_DIR).catch(() => []);
      for (const item of staleUnlinked) {
        await tree
          .remove(`${UNLINKED_DIR}/${item.name}`, { recursive: true })
          .catch(() => undefined);
      }

      rootInodeId = await ensureMetaDirChain();
      await loadExistingSubtree(rootInodeId);
      // Hydrate root directory listing from OPFS so pre-existing files are visible
      await syncDirectoryFromDisk(rootInodeId);
      initialized = true;
    },

    async dispose() {
      for (const inodeId of Array.from(openInodes.keys())) {
        await flushInode(inodeId, true);
      }
      for (const [, open] of openInodes) {
        if (open.unlinkedPath) {
          await tree.remove(open.unlinkedPath).catch(() => undefined);
        }
      }
      openHandles.clear();
      openInodes.clear();
    },

    getCachePolicy() {
      return cachePolicy;
    },

    setCachePolicy(policy) {
      cachePolicy = policy;
      negativeCache.clear();
    },

    cacheModeForPath(guestPath) {
      return resolveCacheMode(guestPath, cachePolicy);
    },

    invalidate(guestPath) {
      if (!guestPath || guestPath === "/") {
        loadedDirs.clear();
        negativeCache.clear();
        return;
      }
      const norm = normalizeGuestPath(guestPath);
      negativeCache.clear();
      // Find matching directory or parent directory and mark unloaded
      for (const dirId of Array.from(loadedDirs)) {
        const dp = guestPathOfInode(dirId);
        if (
          !dp ||
          dp === norm ||
          dp.startsWith(`${norm}/`) ||
          norm.startsWith(dp === "/" ? "/" : `${dp}/`)
        ) {
          loadedDirs.delete(dirId);
        }
      }
    },

    pathOfInode(inodeId) {
      return guestPathOfInode(inodeId);
    },

    metrics() {
      return {
        cacheHits,
        cacheMisses,
        opfsStats,
        opfsReads,
        opfsWrites,
        inodes: inodes.size,
        openInodes: openInodes.size,
      };
    },

    async lookup(dirInodeId, name) {
      requireDir(dirInodeId);
      if (name === ".") {
        cacheHits += 1;
        return statOfInode(requireInode(dirInodeId));
      }
      if (name === "..") {
        cacheHits += 1;
        const parentId = dirParent.get(dirInodeId) ?? rootInodeId;
        return statOfInode(requireInode(parentId));
      }
      validatePosixName(name);

      const mode = cacheModeForDirAndName(dirInodeId, name);
      if (mode === "loose") {
        const entryId = dentries.get(dirInodeId)?.get(name);
        if (entryId) {
          const inodeId = entryToInode.get(entryId);
          const inode = inodeId ? inodes.get(inodeId) : undefined;
          if (inode) {
            if (inode.sizeUnknown && !openInodes.get(inode.inodeId)?.dirty) {
              const gp = guestPathOfInode(inode.inodeId);
              if (gp !== null) {
                const disk = await opfsStat(treePathForGuestPath(gp));
                if (disk && disk.kind === "file") {
                  inode.size = disk.size;
                  inode.diskModifiedAt = disk.modifiedAt;
                }
                inode.sizeUnknown = false;
              }
            }
            cacheHits += 1;
            return statOfInode(inode);
          }
        }
        if (loadedDirs.has(dirInodeId) || negativeCache.get(dirInodeId)?.has(name)) {
          cacheHits += 1;
          return null;
        }
        cacheMisses += 1;
        const found = await revalidateChild(dirInodeId, name);
        if (!found) {
          recordNegative(dirInodeId, name);
          return null;
        }
        return statOfInode(found);
      }

      // cache=none: always revalidate live OPFS state for external-edit coherence
      cacheMisses += 1;
      const found = await revalidateChild(dirInodeId, name);
      return found ? statOfInode(found) : null;
    },

    async getattr(inodeId) {
      const inode = requireInode(inodeId);
      const open = openInodes.get(inodeId);
      const gp = guestPathOfInode(inodeId);
      if (!open?.dirty && inode.posix.kind === "file" && gp !== null) {
        const mode = resolveCacheMode(gp, cachePolicy);
        if (mode === "none" || inode.sizeUnknown) {
          cacheMisses += 1;
          const tp = treePathForGuestPath(gp);
          const disk = await opfsStat(tp);
          inode.sizeUnknown = false;
          if (disk && disk.kind === "file") {
            if (
              disk.size !== inode.size ||
              (disk.modifiedAt > 0 && disk.modifiedAt !== inode.diskModifiedAt)
            ) {
              inode.size = disk.size;
              inode.diskModifiedAt = disk.modifiedAt;
              if (disk.modifiedAt > 0) {
                const ts = timespecFromMs(disk.modifiedAt);
                inode.posix = { ...inode.posix, mtime: ts, ctime: ts };
              }
              inode.dataVersion += 1;
              if (open) {
                open.size = disk.size;
                open.baseBlob = null;
                open.blocks.clear();
              }
            }
          }
        } else {
          cacheHits += 1;
        }
      } else {
        cacheHits += 1;
      }
      return statOfInode(inode);
    },

    async setattr(inodeId, patch) {
      const inode = requireInode(inodeId);
      const stamp = timespecFromMs(now());
      let { mode, uid, gid, atime, mtime, ctime } = inode.posix;
      let changed = false;

      if (patch.valid & P9_SETATTR.MODE && patch.mode !== undefined) {
        mode = modeTypeForKind(inode.posix.kind) | (patch.mode & S_PERM_MASK);
        changed = true;
      }
      if (patch.valid & P9_SETATTR.UID && patch.uid !== undefined) {
        uid = patch.uid >>> 0;
        changed = true;
      }
      if (patch.valid & P9_SETATTR.GID && patch.gid !== undefined) {
        gid = patch.gid >>> 0;
        changed = true;
      }
      if (patch.valid & P9_SETATTR.ATIME) {
        atime =
          patch.valid & P9_SETATTR.ATIME_SET && patch.atime
            ? { sec: patch.atime.sec, nsec: patch.atime.nsec }
            : stamp;
        changed = true;
      }
      if (patch.valid & P9_SETATTR.MTIME) {
        mtime =
          patch.valid & P9_SETATTR.MTIME_SET && patch.mtime
            ? { sec: patch.mtime.sec, nsec: patch.mtime.nsec }
            : stamp;
        changed = true;
      }
      if (patch.valid & P9_SETATTR.SIZE && patch.size !== undefined) {
        if (inode.posix.kind === "directory") throw new YoreError("EISDIR", "EISDIR");
        if (inode.posix.kind !== "file") throw new YoreError("EINVAL", "EINVAL");
        const nextSize = Math.max(0, Math.trunc(patch.size));
        const open = openInodes.get(inodeId);
        if (open) {
          await ensureOpenBaseBlob(inode, open);
          if (nextSize < open.size) {
            if (open.baseBlob && nextSize < open.baseBlob.size) {
              open.baseBlob = open.baseBlob.slice(0, nextSize);
            }
            for (const [idx, block] of open.blocks) {
              if (idx * BLOCK_SIZE >= nextSize) open.blocks.delete(idx);
              else if ((idx + 1) * BLOCK_SIZE > nextSize) block.fill(0, nextSize % BLOCK_SIZE);
            }
          }
          open.size = nextSize;
          open.dirty = true;
          open.metaDirty = true;
        } else {
          const targets = treePathsOfInode(inodeId);
          const first = targets[0];
          const current = first ? await opfsRead(first) : new Blob([]);
          const resized = resizeBlob(current, nextSize);
          for (const target of targets) {
            await opfsWrite(target, resized);
          }
          inode.size = nextSize;
          inode.sizeUnknown = false;
          inode.gen += 1;
          inode.dataVersion += 1;
          if (first) {
            const st = await opfsStat(first);
            if (st) inode.diskModifiedAt = st.modifiedAt;
          }
        }
        mtime = stamp;
        changed = true;
      }
      if (changed || patch.valid & P9_SETATTR.CTIME) {
        ctime = stamp;
        inode.posix = { ...inode.posix, mode, uid, gid, atime, mtime, ctime };
        inode.dataVersion += 1;
        const open = openInodes.get(inodeId);
        if (open) open.metaDirty = true;
        if (inode.posix.nlink > 0) {
          await persistInodeRows(inode, false);
        }
      }
      return statOfInode(inode);
    },

    async readdir(dirInodeId) {
      const dir = requireDir(dirInodeId);
      const mode = cacheModeForDirAndName(dirInodeId);
      if (mode === "none" || !loadedDirs.has(dirInodeId)) {
        cacheMisses += 1;
        await syncDirectoryFromDisk(dirInodeId);
      } else {
        cacheHits += 1;
      }
      const parentId = dirParent.get(dirInodeId) ?? rootInodeId;
      const parent = requireInode(parentId);
      const out: LinuxRootDirEntry[] = [
        {
          name: ".",
          inodeId: dir.inodeId,
          ino: dir.ino,
          kind: "directory",
          version: dir.posix.mtime.sec >>> 0,
        },
        {
          name: "..",
          inodeId: parent.inodeId,
          ino: parent.ino,
          kind: "directory",
          version: parent.posix.mtime.sec >>> 0,
        },
      ];
      const kids = dentries.get(dirInodeId);
      if (kids) {
        const sortedNames = [...kids.keys()].sort();
        for (const name of sortedNames) {
          const entryId = kids.get(name);
          if (!entryId) continue;
          const childInodeId = entryToInode.get(entryId);
          const child = childInodeId ? inodes.get(childInodeId) : undefined;
          if (!child) continue;
          out.push({
            name,
            inodeId: child.inodeId,
            ino: child.ino,
            kind: child.posix.kind,
            version: child.posix.mtime.sec >>> 0,
          });
        }
      }
      return out;
    },

    open(inodeId, flags) {
      try {
        const inode = requireInode(inodeId);
        if (flags & P9_DOTL_O.DIRECTORY && inode.posix.kind !== "directory") {
          throw new YoreError("ENOTDIR", "ENOTDIR");
        }
        if (flags & P9_DOTL_O.NOFOLLOW && inode.posix.kind === "symlink") {
          throw new YoreError("ELOOP", "ELOOP");
        }
        if (inode.posix.kind === "file") {
          const open = acquireOpenInode(inode);
          if (flags & P9_DOTL_O.TRUNC) {
            open.baseBlob = new Blob([]);
            open.blocks.clear();
            open.size = 0;
            open.dirty = true;
            open.metaDirty = true;
            const ts = timespecFromMs(now());
            inode.posix = { ...inode.posix, mtime: ts, ctime: ts };
            inode.size = 0;
            inode.sizeUnknown = false;
            inode.dataVersion += 1;
          }
        }
        const handle: LinuxRootOpenHandle = {
          handleId: nextHandleId++,
          inodeId,
          flags,
        };
        openHandles.set(handle.handleId, handle);
        return Promise.resolve(handle);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },

    async createFile(dirInodeId, name, mode, uid, gid, flags) {
      const dir = requireDir(dirInodeId);
      validatePosixName(name);
      const existing = await fs.lookup(dirInodeId, name);
      if (existing) {
        if (flags & P9_DOTL_O.EXCL) {
          throw new YoreError(`EEXIST: ${name}`, "EEXIST");
        }
        if (existing.kind === "directory") {
          throw new YoreError(`EISDIR: ${name}`, "EISDIR");
        }
        const handle = await fs.open(existing.inodeId, flags);
        return { stat: await fs.getattr(existing.inodeId), handle };
      }

      const dirTreePath = treePathOfEntry(dirInodeId);
      if (dirTreePath === null) throw new YoreError("ENOENT", "ENOENT");
      const id = createId();
      const stamp = now();
      const posix = defaultPosixMeta("file", stamp, {
        mode: S_IFREG | (mode & S_PERM_MASK),
        uid,
        gid,
        inodeId: id,
      });
      const inode: InodeState = {
        inodeId: id,
        ino: nextIno++,
        posix,
        size: 0,
        diskModifiedAt: stamp,
        gen: 0,
        dataVersion: 1,
      };
      const childTreePath = joinTreePath(dirTreePath, name);
      await opfsWrite(childTreePath, new Blob([]));
      const disk = await opfsStat(childTreePath);
      if (disk) inode.diskModifiedAt = disk.modifiedAt;

      const row = buildEntryRow(id, dirInodeId, name, inode);
      const dirTs = timespecFromMs(stamp);
      dir.posix = { ...dir.posix, mtime: dirTs, ctime: dirTs };
      const dirRow = buildEntryRow(
        dirInodeId,
        entryRows.get(dirInodeId)?.parentId ?? null,
        entryRows.get(dirInodeId)?.name ?? "",
        dir,
      );

      await meta.transact("readwrite", async (tx) => {
        await tx.put("entries", row);
        await tx.put("entries", dirRow);
      });

      inodes.set(id, inode);
      entryRows.set(id, row);
      entryRows.set(dirInodeId, dirRow);
      entryToInode.set(id, id);
      entrySetFor(id).add(id);
      childMap(dirInodeId).set(name, id);
      clearNegative(dirInodeId, name);

      acquireOpenInode(inode, new Blob([]));
      const handle: LinuxRootOpenHandle = {
        handleId: nextHandleId++,
        inodeId: id,
        flags,
      };
      openHandles.set(handle.handleId, handle);
      return { stat: statOfInode(inode), handle };
    },

    async createTmpFile(dirInodeId, mode, uid, gid, flags) {
      requireDir(dirInodeId);
      const id = createId();
      const stamp = now();
      const posix = defaultPosixMeta("file", stamp, {
        mode: S_IFREG | (mode & S_PERM_MASK),
        uid,
        gid,
        nlink: 0,
        inodeId: id,
      });
      const inode: InodeState = {
        inodeId: id,
        ino: nextIno++,
        posix,
        size: 0,
        diskModifiedAt: stamp,
        gen: 0,
        dataVersion: 1,
      };
      const unlinkedPath = `${UNLINKED_DIR}/${encodeFileName(id)}`;
      await opfsWrite(unlinkedPath, new Blob([]));
      inodes.set(id, inode);
      const open = acquireOpenInode(inode, new Blob([]));
      open.unlinkedPath = unlinkedPath;
      const handle: LinuxRootOpenHandle = {
        handleId: nextHandleId++,
        inodeId: id,
        flags,
      };
      openHandles.set(handle.handleId, handle);
      return { stat: statOfInode(inode), handle };
    },

    async read(handle, offset, count) {
      const active = openHandles.get(handle.handleId);
      if (!active) throw new YoreError("EBADF", "EBADF");
      const inode = requireInode(active.inodeId);
      if (inode.posix.kind === "directory") throw new YoreError("EISDIR", "EISDIR");
      if (inode.posix.kind !== "file") return new Uint8Array(0);
      if (offset < 0 || count < 0) throw new YoreError("EINVAL", "EINVAL");
      if (count === 0) return new Uint8Array(0);

      const open = openInodes.get(inode.inodeId);
      if (open?.dirty) {
        const base = await ensureOpenBaseBlob(inode, open);
        const end = Math.min(open.size, offset + count);
        if (offset >= end) return new Uint8Array(0);
        const slice = assembleRange(base, open.blocks, offset, end);
        return new Uint8Array(await slice.arrayBuffer());
      }

      const gp = guestPathOfInode(inode.inodeId);
      const backingPath = open?.unlinkedPath ?? (gp !== null ? treePathForGuestPath(gp) : null);
      if (!backingPath) return new Uint8Array(0);

      // Under cache=none, always read fresh from OPFS so host/Yore edits are visible
      let blob: Blob;
      if (
        open?.baseBlob &&
        (open.unlinkedPath !== null ||
          (gp !== null && resolveCacheMode(gp, cachePolicy) === "loose"))
      ) {
        blob = open.baseBlob;
      } else {
        blob = await opfsRead(backingPath);
        inode.size = blob.size;
        inode.sizeUnknown = false;
        if (open) {
          open.baseBlob = blob;
          open.size = blob.size;
        }
      }
      const end = Math.min(blob.size, offset + count);
      if (offset >= end) return new Uint8Array(0);
      return new Uint8Array(await blob.slice(offset, end).arrayBuffer());
    },

    async write(handle, offset, data) {
      const active = openHandles.get(handle.handleId);
      if (!active) throw new YoreError("EBADF", "EBADF");
      const inode = requireInode(active.inodeId);
      if (inode.posix.kind === "directory") throw new YoreError("EISDIR", "EISDIR");
      if (inode.posix.kind !== "file") throw new YoreError("EINVAL", "EINVAL");
      if (offset < 0) throw new YoreError("EINVAL", "EINVAL");

      const open = openInodes.get(inode.inodeId) ?? acquireOpenInode(inode);
      const base = await ensureOpenBaseBlob(inode, open);
      const writeAt = active.flags & P9_DOTL_O.APPEND ? open.size : offset;
      const bytes = unsharedCopy(data);

      for (let pos = 0; pos < bytes.byteLength; ) {
        const cur = writeAt + pos;
        const blockIndex = Math.floor(cur / BLOCK_SIZE);
        const inside = cur % BLOCK_SIZE;
        let block = open.blocks.get(blockIndex);
        if (!block) {
          block = new Uint8Array(BLOCK_SIZE);
          const blockStart = blockIndex * BLOCK_SIZE;
          if (blockStart < base.size) {
            const existing = new Uint8Array(
              await base.slice(blockStart, blockStart + BLOCK_SIZE).arrayBuffer(),
            );
            block.set(existing);
          }
          open.blocks.set(blockIndex, block);
        }
        const chunk = Math.min(BLOCK_SIZE - inside, bytes.byteLength - pos);
        block.set(bytes.subarray(pos, pos + chunk), inside);
        pos += chunk;
      }

      open.size = Math.max(open.size, writeAt + bytes.byteLength);
      open.dirty = true;
      open.metaDirty = true;
      const ts = timespecFromMs(now());
      inode.posix = { ...inode.posix, mtime: ts, ctime: ts };
      inode.size = open.size;
      inode.dataVersion += 1;
      return bytes.byteLength;
    },

    async fsync(handle, datasync) {
      const active = openHandles.get(handle.handleId);
      if (!active) throw new YoreError("EBADF", "EBADF");
      const inode = requireInode(active.inodeId);
      if (inode.posix.kind === "file") {
        await flushInode(
          inode.inodeId,
          !datasync || Boolean(openInodes.get(inode.inodeId)?.metaDirty),
        );
      } else if (!datasync && inode.posix.nlink > 0) {
        await persistInodeRows(inode, true);
      }
    },

    async close(handle) {
      const active = openHandles.get(handle.handleId);
      if (!active) return;
      openHandles.delete(handle.handleId);
      const open = openInodes.get(active.inodeId);
      if (!open) return;

      const lastRef = open.refCount <= 1;
      const inode = inodes.get(active.inodeId);
      if (open.dirty && inode && inode.posix.nlink > 0) {
        await flushInode(active.inodeId, false);
      } else if (open.dirty && !lastRef) {
        await flushInode(active.inodeId, false);
      }
      open.refCount -= 1;
      if (open.refCount <= 0) {
        openInodes.delete(active.inodeId);
        if (inode && inode.posix.nlink === 0) {
          if (open.unlinkedPath) {
            await tree.remove(open.unlinkedPath).catch(() => undefined);
          }
          inodes.delete(active.inodeId);
        }
      }
    },

    async mkdir(dirInodeId, name, mode, uid, gid) {
      const dir = requireDir(dirInodeId);
      validatePosixName(name);
      if (await fs.lookup(dirInodeId, name)) {
        throw new YoreError(`EEXIST: ${name}`, "EEXIST");
      }
      const dirTreePath = treePathOfEntry(dirInodeId);
      if (dirTreePath === null) throw new YoreError("ENOENT", "ENOENT");
      const childTreePath = joinTreePath(dirTreePath, name);
      await tree.mkdir(childTreePath);

      const id = createId();
      const stamp = now();
      const posix = defaultPosixMeta("directory", stamp, {
        mode: mode & S_PERM_MASK,
        uid,
        gid,
        nlink: 2,
        inodeId: id,
      });
      const inode: InodeState = {
        inodeId: id,
        ino: nextIno++,
        posix,
        size: 0,
        diskModifiedAt: stamp,
        gen: 0,
        dataVersion: 1,
      };
      const row = buildEntryRow(id, dirInodeId, name, inode);
      const ts = timespecFromMs(stamp);
      dir.posix = { ...dir.posix, nlink: dir.posix.nlink + 1, mtime: ts, ctime: ts };
      const priorDir = entryRows.get(dirInodeId);
      const dirRow = buildEntryRow(
        dirInodeId,
        priorDir?.parentId ?? null,
        priorDir?.name ?? "",
        dir,
      );

      await meta.transact("readwrite", async (tx) => {
        await tx.put("entries", row);
        await tx.put("entries", dirRow);
      });

      inodes.set(id, inode);
      entryRows.set(id, row);
      entryRows.set(dirInodeId, dirRow);
      entryToInode.set(id, id);
      entrySetFor(id).add(id);
      childMap(dirInodeId).set(name, id);
      dirParent.set(id, dirInodeId);
      loadedDirs.add(id);
      clearNegative(dirInodeId, name);
      return statOfInode(inode);
    },

    async symlink(dirInodeId, name, target, uid, gid) {
      const dir = requireDir(dirInodeId);
      validatePosixName(name);
      if (typeof target !== "string" || target.length === 0 || target.includes("\0")) {
        throw new YoreError("EINVAL: invalid symlink target", "EINVAL");
      }
      if (await fs.lookup(dirInodeId, name)) {
        throw new YoreError(`EEXIST: ${name}`, "EEXIST");
      }
      const dirTreePath = treePathOfEntry(dirInodeId);
      if (dirTreePath === null) throw new YoreError("ENOENT", "ENOENT");
      const childTreePath = joinTreePath(dirTreePath, name);
      await opfsWrite(childTreePath, new Blob([]));

      const id = createId();
      const stamp = now();
      const posix = defaultPosixMeta("symlink", stamp, {
        mode: 0o777,
        uid,
        gid,
        nlink: 1,
        inodeId: id,
      });
      const inode: InodeState = {
        inodeId: id,
        ino: nextIno++,
        posix,
        size: enc.encode(target).byteLength,
        diskModifiedAt: stamp,
        target,
        gen: 0,
        dataVersion: 1,
      };
      const row = buildEntryRow(id, dirInodeId, name, inode);
      const ts = timespecFromMs(stamp);
      dir.posix = { ...dir.posix, mtime: ts, ctime: ts };
      const priorDir = entryRows.get(dirInodeId);
      const dirRow = buildEntryRow(
        dirInodeId,
        priorDir?.parentId ?? null,
        priorDir?.name ?? "",
        dir,
      );

      await meta.transact("readwrite", async (tx) => {
        await tx.put("entries", row);
        await tx.put("entries", dirRow);
      });

      inodes.set(id, inode);
      entryRows.set(id, row);
      entryRows.set(dirInodeId, dirRow);
      entryToInode.set(id, id);
      entrySetFor(id).add(id);
      childMap(dirInodeId).set(name, id);
      clearNegative(dirInodeId, name);
      return statOfInode(inode);
    },

    readlink(inodeId) {
      try {
        const inode = requireInode(inodeId);
        if (inode.posix.kind !== "symlink") {
          throw new YoreError("EINVAL: not a symlink", "EINVAL");
        }
        return Promise.resolve(inode.target ?? "");
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },

    async mknod(dirInodeId, name, mode, major, minor, uid, gid) {
      const dir = requireDir(dirInodeId);
      validatePosixName(name);
      const kind = kindFromMode(mode);
      if (!kind || kind === "directory" || kind === "symlink") {
        throw new YoreError("EINVAL: invalid mknod mode", "EINVAL");
      }
      if (await fs.lookup(dirInodeId, name)) {
        throw new YoreError(`EEXIST: ${name}`, "EEXIST");
      }
      const dirTreePath = treePathOfEntry(dirInodeId);
      if (dirTreePath === null) throw new YoreError("ENOENT", "ENOENT");
      const childTreePath = joinTreePath(dirTreePath, name);
      await opfsWrite(childTreePath, new Blob([]));

      const id = createId();
      const stamp = now();
      const rdev = isDevicePosixKind(kind) ? linuxMakeDev(major, minor) : 0;
      const posix = defaultPosixMeta(kind, stamp, {
        mode: mode & S_PERM_MASK,
        uid,
        gid,
        rdev,
        nlink: 1,
        inodeId: id,
      });
      const inode: InodeState = {
        inodeId: id,
        ino: nextIno++,
        posix,
        size: 0,
        diskModifiedAt: stamp,
        gen: 0,
        dataVersion: 1,
      };
      const row = buildEntryRow(id, dirInodeId, name, inode);
      const ts = timespecFromMs(stamp);
      dir.posix = { ...dir.posix, mtime: ts, ctime: ts };
      const priorDir = entryRows.get(dirInodeId);
      const dirRow = buildEntryRow(
        dirInodeId,
        priorDir?.parentId ?? null,
        priorDir?.name ?? "",
        dir,
      );

      await meta.transact("readwrite", async (tx) => {
        await tx.put("entries", row);
        await tx.put("entries", dirRow);
      });

      inodes.set(id, inode);
      entryRows.set(id, row);
      entryRows.set(dirInodeId, dirRow);
      entryToInode.set(id, id);
      entrySetFor(id).add(id);
      childMap(dirInodeId).set(name, id);
      clearNegative(dirInodeId, name);
      return statOfInode(inode);
    },

    async link(targetInodeId, newDirInodeId, newName) {
      const target = requireInode(targetInodeId);
      const newDir = requireDir(newDirInodeId);
      validatePosixName(newName);
      if (target.posix.kind === "directory") {
        throw new YoreError("EPERM: cannot hard-link a directory", "EPERM");
      }
      if (await fs.lookup(newDirInodeId, newName)) {
        throw new YoreError(`EEXIST: ${newName}`, "EEXIST");
      }
      const newDirTreePath = treePathOfEntry(newDirInodeId);
      if (newDirTreePath === null) throw new YoreError("ENOENT", "ENOENT");
      const newTreePath = joinTreePath(newDirTreePath, newName);

      // Flush any dirty open writes before cloning/materializing the new link
      const open = openInodes.get(targetInodeId);
      if (open?.dirty) {
        await flushInode(targetInodeId, false);
      }

      if (target.posix.nlink === 0 && open?.unlinkedPath) {
        // Materializing an O_TMPFILE / unlinked open inode into a directory
        await tree.move(open.unlinkedPath, newTreePath);
        open.unlinkedPath = null;
        open.baseBlob = null;
      } else if (target.posix.kind === "file") {
        const srcPath = treePathsOfInode(targetInodeId)[0];
        const blob = srcPath ? await opfsRead(srcPath) : new Blob([]);
        await opfsWrite(newTreePath, blob);
      } else {
        await opfsWrite(newTreePath, new Blob([]));
      }

      const stamp = now();
      const ts = timespecFromMs(stamp);
      target.posix = {
        ...target.posix,
        nlink: target.posix.nlink + 1,
        ctime: ts,
      };
      target.dataVersion += 1;

      const newEntryId = createId();
      const newRow = buildEntryRow(newEntryId, newDirInodeId, newName, target);
      newDir.posix = { ...newDir.posix, mtime: ts, ctime: ts };
      const priorDir = entryRows.get(newDirInodeId);
      const dirRow = buildEntryRow(
        newDirInodeId,
        priorDir?.parentId ?? null,
        priorDir?.name ?? "",
        newDir,
      );

      entryRows.set(newEntryId, newRow);
      entryToInode.set(newEntryId, targetInodeId);
      entrySetFor(targetInodeId).add(newEntryId);
      childMap(newDirInodeId).set(newName, newEntryId);
      entryRows.set(newDirInodeId, dirRow);
      clearNegative(newDirInodeId, newName);

      // Persist the new entry, updated parent, and all sibling hard-link rows atomically
      const rowsToPut: EntryRow[] = [dirRow];
      for (const entryId of entrySetFor(targetInodeId)) {
        const prior = entryRows.get(entryId);
        if (!prior) continue;
        const updated = buildEntryRow(entryId, prior.parentId, prior.name, target);
        entryRows.set(entryId, updated);
        rowsToPut.push(updated);
      }
      await meta.transact("readwrite", async (tx) => {
        for (const row of rowsToPut) await tx.put("entries", row);
      });
    },

    async unlink(dirInodeId, name, isDir) {
      const dir = requireDir(dirInodeId);
      validatePosixName(name);
      const stat = await fs.lookup(dirInodeId, name);
      if (!stat) throw new YoreError(`ENOENT: ${name}`, "ENOENT");
      const entryId = dentries.get(dirInodeId)?.get(name);
      if (!entryId) throw new YoreError(`ENOENT: ${name}`, "ENOENT");
      const target = requireInode(stat.inodeId);

      if (isDir) {
        if (target.posix.kind !== "directory") throw new YoreError(`ENOTDIR: ${name}`, "ENOTDIR");
        const children = await fs.readdir(target.inodeId);
        if (children.length > 2) throw new YoreError(`ENOTEMPTY: ${name}`, "ENOTEMPTY");
      } else if (target.posix.kind === "directory") {
        throw new YoreError(`EISDIR: ${name}`, "EISDIR");
      }

      const targetTreePath = treePathOfEntry(entryId);
      if (targetTreePath === null) throw new YoreError(`ENOENT: ${name}`, "ENOENT");

      const stamp = now();
      const ts = timespecFromMs(stamp);
      const nextNlink = target.posix.kind === "directory" ? 0 : Math.max(0, target.posix.nlink - 1);
      const open = openInodes.get(target.inodeId);

      if (nextNlink === 0 && open && open.refCount > 0 && target.posix.kind === "file") {
        // Unlinked while open: preserve backing bytes under private/linux-unlinked/
        const unlinkedPath = `${UNLINKED_DIR}/${encodeFileName(target.inodeId)}`;
        if (open.dirty) {
          await flushInode(target.inodeId, false);
        }
        await tree.move(targetTreePath, unlinkedPath);
        open.unlinkedPath = unlinkedPath;
        // OPFS File snapshots die on move; reload from unlinkedPath on next read/write.
        open.baseBlob = null;
      } else {
        // Hard delete directly from OPFS (never Trash)
        await tree.remove(targetTreePath, { recursive: false });
      }

      childMap(dirInodeId).delete(name);
      entryRows.delete(entryId);
      entryToInode.delete(entryId);
      const set = inodeEntries.get(target.inodeId);
      set?.delete(entryId);

      dir.posix = {
        ...dir.posix,
        nlink:
          target.posix.kind === "directory" ? Math.max(2, dir.posix.nlink - 1) : dir.posix.nlink,
        mtime: ts,
        ctime: ts,
      };
      const priorDir = entryRows.get(dirInodeId);
      const dirRow = buildEntryRow(
        dirInodeId,
        priorDir?.parentId ?? null,
        priorDir?.name ?? "",
        dir,
      );
      entryRows.set(dirInodeId, dirRow);

      target.posix = { ...target.posix, nlink: nextNlink, ctime: ts };
      target.dataVersion += 1;

      const siblingRows: EntryRow[] = [];
      if (nextNlink > 0 && set && set.size > 0) {
        for (const sibId of set) {
          const prior = entryRows.get(sibId);
          if (!prior) continue;
          const updated = buildEntryRow(sibId, prior.parentId, prior.name, target);
          entryRows.set(sibId, updated);
          siblingRows.push(updated);
        }
      } else {
        inodeEntries.delete(target.inodeId);
        if (target.posix.kind === "directory") {
          dirParent.delete(target.inodeId);
          dentries.delete(target.inodeId);
          loadedDirs.delete(target.inodeId);
        }
        if (!open || open.refCount <= 0) {
          inodes.delete(target.inodeId);
        }
      }

      await meta.transact("readwrite", async (tx) => {
        await tx.delete("entries", entryId);
        await tx.put("entries", dirRow);
        for (const sib of siblingRows) await tx.put("entries", sib);
      });
      if (cacheModeForDirAndName(dirInodeId, name) === "loose") {
        recordNegative(dirInodeId, name);
      }
    },

    async rename(oldDirInodeId, oldName, newDirInodeId, newName) {
      const oldDir = requireDir(oldDirInodeId);
      const newDir = requireDir(newDirInodeId);
      validatePosixName(oldName);
      validatePosixName(newName);

      const srcStat = await fs.lookup(oldDirInodeId, oldName);
      if (!srcStat) throw new YoreError(`ENOENT: ${oldName}`, "ENOENT");
      const srcEntryId = dentries.get(oldDirInodeId)?.get(oldName);
      if (!srcEntryId) throw new YoreError(`ENOENT: ${oldName}`, "ENOENT");
      const srcInode = requireInode(srcStat.inodeId);

      if (oldDirInodeId === newDirInodeId && oldName === newName) return;

      const dstStat = await fs.lookup(newDirInodeId, newName);
      const dstEntryId = dstStat ? dentries.get(newDirInodeId)?.get(newName) : undefined;
      const dstInode = dstStat ? requireInode(dstStat.inodeId) : null;

      // POSIX: renaming two hard links to the same inode is a no-op
      if (dstInode && dstInode.inodeId === srcInode.inodeId) return;

      if (srcInode.posix.kind === "directory") {
        if (isDescendantDir(newDirInodeId, srcInode.inodeId)) {
          throw new YoreError("EINVAL: cannot move directory into itself", "EINVAL");
        }
        if (dstInode) {
          if (dstInode.posix.kind !== "directory") {
            throw new YoreError(`ENOTDIR: ${newName}`, "ENOTDIR");
          }
          const dstChildren = await fs.readdir(dstInode.inodeId);
          if (dstChildren.length > 2) {
            throw new YoreError(`ENOTEMPTY: ${newName}`, "ENOTEMPTY");
          }
        }
      } else if (dstInode && dstInode.posix.kind === "directory") {
        throw new YoreError(`EISDIR: ${newName}`, "EISDIR");
      }

      // Flush dirty open state on source before physical move
      const srcOpen = openInodes.get(srcInode.inodeId);
      if (srcOpen?.dirty) {
        await flushInode(srcInode.inodeId, false);
      }

      const srcTreePath = treePathOfEntry(srcEntryId);
      const newDirTreePath = treePathOfEntry(newDirInodeId);
      if (srcTreePath === null || newDirTreePath === null) {
        throw new YoreError("ENOENT", "ENOENT");
      }
      const dstTreePath = joinTreePath(newDirTreePath, newName);

      // If replacing a destination entry, handle its open unlinked inode or empty dir
      const deletedEntryIds: string[] = [];
      const extraRowsToPut: EntryRow[] = [];
      const stamp = now();
      const ts = timespecFromMs(stamp);

      if (dstInode && dstEntryId) {
        const dstNextNlink =
          dstInode.posix.kind === "directory" ? 0 : Math.max(0, dstInode.posix.nlink - 1);
        const dstOpen = openInodes.get(dstInode.inodeId);
        if (
          dstNextNlink === 0 &&
          dstOpen &&
          dstOpen.refCount > 0 &&
          dstInode.posix.kind === "file"
        ) {
          const unlinkedPath = `${UNLINKED_DIR}/${encodeFileName(dstInode.inodeId)}`;
          if (dstOpen.dirty) await flushInode(dstInode.inodeId, false);
          await tree.move(dstTreePath, unlinkedPath);
          dstOpen.unlinkedPath = unlinkedPath;
          dstOpen.baseBlob = null;
        } else if (dstInode.posix.kind === "directory") {
          await tree.remove(dstTreePath, { recursive: false });
        }
        childMap(newDirInodeId).delete(newName);
        entryRows.delete(dstEntryId);
        entryToInode.delete(dstEntryId);
        deletedEntryIds.push(dstEntryId);
        const dstSet = inodeEntries.get(dstInode.inodeId);
        dstSet?.delete(dstEntryId);
        dstInode.posix = { ...dstInode.posix, nlink: dstNextNlink, ctime: ts };
        if (dstNextNlink > 0 && dstSet && dstSet.size > 0) {
          for (const sibId of dstSet) {
            const prior = entryRows.get(sibId);
            if (!prior) continue;
            const updated = buildEntryRow(sibId, prior.parentId, prior.name, dstInode);
            entryRows.set(sibId, updated);
            extraRowsToPut.push(updated);
          }
        } else {
          inodeEntries.delete(dstInode.inodeId);
          if (dstInode.posix.kind === "directory") {
            dirParent.delete(dstInode.inodeId);
            dentries.delete(dstInode.inodeId);
            loadedDirs.delete(dstInode.inodeId);
          }
          if (!dstOpen || dstOpen.refCount <= 0) {
            inodes.delete(dstInode.inodeId);
          }
        }
      }

      // Physical move (file move replaces any remaining file atomically in OPFS)
      if (srcInode.posix.kind === "directory") {
        await moveTreeDirectory(srcTreePath, dstTreePath);
        // Directory move invalidates any live OPFS File handles for descendants
        for (const open of openInodes.values()) {
          if (!open.dirty && !open.unlinkedPath) open.baseBlob = null;
        }
      } else {
        await tree.move(srcTreePath, dstTreePath);
        if (srcOpen && !srcOpen.dirty) srcOpen.baseBlob = null;
      }

      // Update in-memory tree & metadata rows
      childMap(oldDirInodeId).delete(oldName);
      childMap(newDirInodeId).set(newName, srcEntryId);
      clearNegative(newDirInodeId, newName);
      if (cacheModeForDirAndName(oldDirInodeId, oldName) === "loose") {
        recordNegative(oldDirInodeId, oldName);
      }

      if (srcInode.posix.kind === "directory") {
        dirParent.set(srcInode.inodeId, newDirInodeId);
        if (oldDirInodeId !== newDirInodeId) {
          oldDir.posix = {
            ...oldDir.posix,
            nlink: Math.max(2, oldDir.posix.nlink - 1),
            mtime: ts,
            ctime: ts,
          };
          newDir.posix = {
            ...newDir.posix,
            nlink: dstInode ? newDir.posix.nlink : newDir.posix.nlink + 1,
            mtime: ts,
            ctime: ts,
          };
        } else {
          oldDir.posix = {
            ...oldDir.posix,
            nlink: dstInode ? Math.max(2, oldDir.posix.nlink - 1) : oldDir.posix.nlink,
            mtime: ts,
            ctime: ts,
          };
        }
      } else {
        oldDir.posix = { ...oldDir.posix, mtime: ts, ctime: ts };
        if (newDirInodeId !== oldDirInodeId) {
          newDir.posix = { ...newDir.posix, mtime: ts, ctime: ts };
        }
      }

      srcInode.posix = { ...srcInode.posix, ctime: ts };
      srcInode.dataVersion += 1;

      const movedRow = buildEntryRow(srcEntryId, newDirInodeId, newName, srcInode);
      entryRows.set(srcEntryId, movedRow);
      extraRowsToPut.push(movedRow);

      // Update sibling hard links with updated ctime
      for (const sibId of entrySetFor(srcInode.inodeId)) {
        if (sibId === srcEntryId) continue;
        const prior = entryRows.get(sibId);
        if (!prior) continue;
        const updated = buildEntryRow(sibId, prior.parentId, prior.name, srcInode);
        entryRows.set(sibId, updated);
        extraRowsToPut.push(updated);
      }

      const oldDirPrior = entryRows.get(oldDirInodeId);
      const oldDirRow = buildEntryRow(
        oldDirInodeId,
        oldDirPrior?.parentId ?? null,
        oldDirPrior?.name ?? "",
        oldDir,
      );
      entryRows.set(oldDirInodeId, oldDirRow);
      extraRowsToPut.push(oldDirRow);

      if (newDirInodeId !== oldDirInodeId) {
        const newDirPrior = entryRows.get(newDirInodeId);
        const newDirRow = buildEntryRow(
          newDirInodeId,
          newDirPrior?.parentId ?? null,
          newDirPrior?.name ?? "",
          newDir,
        );
        entryRows.set(newDirInodeId, newDirRow);
        extraRowsToPut.push(newDirRow);
      }

      await meta.transact("readwrite", async (tx) => {
        for (const id of deletedEntryIds) await tx.delete("entries", id);
        for (const row of extraRowsToPut) await tx.put("entries", row);
      });
    },

    listxattr(inodeId) {
      try {
        const inode = requireInode(inodeId);
        const xattrs = inode.posix.xattrs;
        if (!xattrs) return Promise.resolve(new Uint8Array(0));
        const names = Object.keys(xattrs).sort();
        if (names.length === 0) return Promise.resolve(new Uint8Array(0));
        const parts = names.map((name) => enc.encode(`${name}\0`));
        const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
        const out = new Uint8Array(total);
        let at = 0;
        for (const part of parts) {
          out.set(part, at);
          at += part.byteLength;
        }
        return Promise.resolve(out);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },

    getxattr(inodeId, name) {
      try {
        const inode = requireInode(inodeId);
        if (!name || name.includes("\0")) throw new YoreError("EINVAL", "EINVAL");
        const value = inode.posix.xattrs?.[name];
        if (!value) throw new YoreError(`ENODATA: ${name}`, "ENODATA");
        return Promise.resolve(unsharedCopy(value));
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },

    async setxattr(inodeId, name, value, flags) {
      const inode = requireInode(inodeId);
      if (!name || name.includes("\0")) throw new YoreError("EINVAL", "EINVAL");
      const current = inode.posix.xattrs ?? {};
      const exists = Object.hasOwn(current, name);
      if (flags & P9_XATTR_CREATE && exists) {
        throw new YoreError(`EEXIST: xattr ${name}`, "EEXIST");
      }
      if (flags & P9_XATTR_REPLACE && !exists) {
        throw new YoreError(`ENODATA: xattr ${name}`, "ENODATA");
      }
      const nextXattrs: Record<string, Uint8Array> = { ...current, [name]: unsharedCopy(value) };
      const ts = timespecFromMs(now());
      inode.posix = { ...inode.posix, xattrs: nextXattrs, ctime: ts };
      inode.dataVersion += 1;
      if (inode.posix.nlink > 0) {
        await persistInodeRows(inode, false);
      }
    },

    async removexattr(inodeId, name) {
      const inode = requireInode(inodeId);
      if (!name || name.includes("\0")) throw new YoreError("EINVAL", "EINVAL");
      const current = inode.posix.xattrs;
      if (!current || !Object.hasOwn(current, name)) {
        throw new YoreError(`ENODATA: xattr ${name}`, "ENODATA");
      }
      const next: Record<string, Uint8Array> = {};
      for (const [k, v] of Object.entries(current)) {
        if (k !== name) next[k] = v;
      }
      const ts = timespecFromMs(now());
      inode.posix = {
        ...inode.posix,
        xattrs: Object.keys(next).length ? next : undefined,
        ctime: ts,
      };
      inode.dataVersion += 1;
      if (inode.posix.nlink > 0) {
        await persistInodeRows(inode, false);
      }
    },
  };

  return fs;
}
