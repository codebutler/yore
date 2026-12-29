// Worker-side 9P2000.L server over LinuxRootFs (#2562).
//
// Pure bytes-in / bytes-out protocol server (`handle(frame, cid)`) backed
// directly by `LinuxRootFs` (OPFS ByteTree + MetaStore) and `PosixLockTable`.
// Supports full 9P2000.L root filesystem semantics: POSIX metadata, symlinks,
// hard links (Tlink), special files (Tmknod: FIFO/socket/char/block), binary
// xattrs (Txattrwalk/Txattrcreate), advisory locks (Tlock/Tgetlock), fsync,
// atomic rename (Trenameat/Trename), O_TMPFILE, unlinked-open-inode lifetime,
// and multi-mount `aname` subpath exports (e.g. `/` coherent, `/nix/store`
// loose).

import {
  P9,
  P9_AT_REMOVEDIR,
  P9_DOTL_O,
  P9_DOTL_VERSION,
  P9_DT,
  P9_ERRNO,
  P9_GETATTR,
  P9_MSG_NAME,
  P9_QT,
  P9_V9FS_MAGIC,
  P9_XATTR_CREATE,
  P9_XATTR_REPLACE,
  decodeP9,
  encodeP9,
  makeP9Qid,
  packP9Dirent,
  peekP9Tag,
  type P9Dirent,
  type P9Message,
  type P9Qid,
  type P9Reply,
} from "./ninep-protocol.ts";
import { YoreError } from "../../../std/errors.ts";
import { createPosixLockTable, type PosixLockTable } from "./posix-locks.ts";
import type {
  LinuxRootCacheMode,
  LinuxRootFs,
  LinuxRootOpenHandle,
  LinuxRootStat,
} from "./linux-root-fs.ts";
import type { NixStoreMaterializer } from "./nix-store-materializer.ts";
import type { PosixNodeKind } from "../../../system/files/internal/linux-posix.ts";

export interface NinePRootConnectionConfig {
  readonly mountTag?: string;
  /** Guest-root-relative prefix anchored when this connection sends Tattach. */
  readonly anamePrefix?: string;
  /** Coherence mode advertised for this mount (`"loose"` or `"none"`). */
  readonly cacheMode?: LinuxRootCacheMode;
  /** Reject mutating 9P requests on this connection with EROFS. */
  readonly readOnly?: boolean;
  /** Ensure the attach prefix directory exists on Tattach (useful for `/nix/store/<arch>`). */
  readonly autoCreateAttachDir?: boolean;
}

export interface NinePRootServerOptions {
  readonly fs: LinuxRootFs;
  readonly locks?: PosixLockTable;
  /** Maximum negotiated message size in bytes (default: 512 KiB). */
  readonly maxMsize?: number;
  /** Optional lazy `/nix/store` NAR materializer invoked on first lookup miss. */
  readonly nixStore?: NixStoreMaterializer | null;
  /** Optional RPC trace callback for diagnostics. */
  readonly trace?: (line: string) => void;
}

export interface NinePRootServerStats {
  readonly requests: number;
  readonly errors: number;
  readonly bytesRead: number;
  readonly bytesWritten: number;
  readonly fids: number;
  readonly connections: number;
  /** How often `/etc/profile` of a root was followed: every login shell does it
   *  first, whatever its user has set up, and nothing else of a system does. */
  readonly shells: number;
}

export interface NinePRootServer {
  handle(reqBytes: Uint8Array, cid?: number): Promise<Uint8Array<ArrayBuffer>>;
  registerConnection(cid: number, config: NinePRootConnectionConfig): void;
  unregisterConnection(cid: number): Promise<void>;
  setNixStoreMaterializer(materializer: NixStoreMaterializer | null): void;
  readonly msize: number;
  readonly locks: PosixLockTable;
  stats(): NinePRootServerStats;
  dispose(): Promise<void>;
}

interface XattrWriteState {
  readonly name: string;
  readonly size: number;
  readonly flags: number;
  readonly buf: Uint8Array<ArrayBuffer>;
  written: number;
}

interface FidState {
  inodeId: string;
  /** Attach root inode that `..` walks cannot escape above. */
  rootInodeId: string;
  /** Best-known parent dir + entry name for legacy Trename / Tremove. */
  parentInodeId: string | null;
  entryName: string | null;
  uid: number;
  gid: number;
  handle: LinuxRootOpenHandle | null;
  dirents: P9Dirent[] | null;
  xattrReadBuf: Uint8Array<ArrayBuffer> | null;
  xattrWrite: XattrWriteState | null;
}

interface ConnState {
  msize: number;
  readonly fids: Map<number, FidState>;
  config: NinePRootConnectionConfig;
}

const DEFAULT_MAX_MSIZE = 512 * 1024;
const HEADER_OVERHEAD = 24;

const CODE_TO_ERRNO: Readonly<Record<string, number>> = {
  EPERM: P9_ERRNO.EPERM,
  ENOENT: P9_ERRNO.ENOENT,
  EIO: P9_ERRNO.EIO,
  EBADF: P9_ERRNO.EBADF,
  EAGAIN: P9_ERRNO.EAGAIN,
  ENOMEM: P9_ERRNO.ENOMEM,
  EACCES: P9_ERRNO.EACCES,
  EBUSY: P9_ERRNO.EBUSY,
  EEXIST: P9_ERRNO.EEXIST,
  EXDEV: P9_ERRNO.EXDEV,
  ENODEV: P9_ERRNO.ENODEV,
  ENOTDIR: P9_ERRNO.ENOTDIR,
  EISDIR: P9_ERRNO.EISDIR,
  EINVAL: P9_ERRNO.EINVAL,
  EFBIG: P9_ERRNO.EFBIG,
  ENOSPC: P9_ERRNO.ENOSPC,
  EROFS: P9_ERRNO.EROFS,
  EMLINK: P9_ERRNO.EMLINK,
  ERANGE: P9_ERRNO.ERANGE,
  ENAMETOOLONG: P9_ERRNO.ENAMETOOLONG,
  ENOSYS: P9_ERRNO.ENOSYS,
  ENOTEMPTY: P9_ERRNO.ENOTEMPTY,
  ELOOP: P9_ERRNO.ELOOP,
  ENODATA: P9_ERRNO.ENODATA,
  EOPNOTSUPP: P9_ERRNO.EOPNOTSUPP,
};

function p9Error(ecode: number): Error & { p9errno: number } {
  return Object.assign(new Error(`9p errno ${String(ecode)}`), { p9errno: ecode });
}

function errnoOf(error: unknown): number {
  if (typeof error !== "object" || error === null) return P9_ERRNO.EIO;
  if ("p9errno" in error && typeof error.p9errno === "number") return error.p9errno;
  let code = "code" in error ? error.code : undefined;
  if (!code && "message" in error && typeof error.message === "string") {
    const match = /^([A-Z]+):/.exec(error.message);
    if (match) code = match[1];
  }
  if (typeof code === "string") {
    const mapped = CODE_TO_ERRNO[code];
    if (mapped !== undefined) return mapped;
  }
  if (error instanceof Error) {
    if (error.name === "NotFoundError") return P9_ERRNO.ENOENT;
    if (error.name === "QuotaExceededError") return P9_ERRNO.ENOSPC;
    if (error.name === "TypeMismatchError") return P9_ERRNO.ENOTDIR;
  }
  return P9_ERRNO.EIO;
}

function qidTypeForKind(kind: PosixNodeKind): number {
  if (kind === "directory") return P9_QT.DIR;
  if (kind === "symlink") return P9_QT.SYMLINK;
  return P9_QT.FILE;
}

function dtForKind(kind: PosixNodeKind): number {
  switch (kind) {
    case "directory":
      return P9_DT.DIR;
    case "symlink":
      return P9_DT.LNK;
    case "fifo":
      return P9_DT.FIFO;
    case "char":
      return P9_DT.CHR;
    case "block":
      return P9_DT.BLK;
    case "socket":
      return P9_DT.SOCK;
    case "file":
      return P9_DT.REG;
  }
}

function qidFromStat(st: LinuxRootStat): P9Qid {
  return makeP9Qid(qidTypeForKind(st.kind), st.mtime.sec >>> 0, st.ino);
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export function createNinePRootServer(options: NinePRootServerOptions): NinePRootServer {
  const { fs, trace } = options;
  const locks = options.locks ?? createPosixLockTable();
  const maxMsize = options.maxMsize ?? DEFAULT_MAX_MSIZE;
  let nixStore: NixStoreMaterializer | null = options.nixStore ?? null;

  const conns = new Map<number, ConnState>();
  let latestMsize = maxMsize;
  let requests = 0;
  let errors = 0;
  let unexpectedErrorLogs = 0;
  let bytesRead = 0;
  let bytesWritten = 0;
  let shells = 0;

  function connFor(cid: number): ConnState {
    let conn = conns.get(cid);
    if (!conn) {
      conn = { msize: maxMsize, fids: new Map(), config: {} };
      conns.set(cid, conn);
    }
    return conn;
  }

  function requireWritable(conn: ConnState): void {
    if (conn.config.readOnly) {
      throw p9Error(P9_ERRNO.EROFS);
    }
  }

  function requireFid(cid: number, fid: number): FidState {
    const state = connFor(cid).fids.get(fid);
    if (!state) throw p9Error(P9_ERRNO.EBADF);
    return state;
  }

  async function closeFidState(f: FidState): Promise<void> {
    if (f.xattrWrite) {
      const xw = f.xattrWrite;
      f.xattrWrite = null;
      await fs.setxattr(f.inodeId, xw.name, xw.buf, xw.flags);
    }
    if (f.handle) {
      const handle = f.handle;
      f.handle = null;
      await fs.close(handle);
    }
    f.dirents = null;
    f.xattrReadBuf = null;
  }

  async function resolveAttachInode(conn: ConnState, aname: string): Promise<string> {
    const prefixClean = (conn.config.anamePrefix ?? "").replace(/^\/+/, "").replace(/\/+$/, "");
    const reqClean = aname.replace(/^\/+/, "").replace(/\/+$/, "");
    const combined =
      prefixClean && reqClean ? `${prefixClean}/${reqClean}` : prefixClean || reqClean;
    if (!combined) return fs.rootInodeId;
    let cur = fs.rootInodeId;
    const prefixSegCount = prefixClean ? prefixClean.split("/").filter(Boolean).length : 0;
    const segs = combined.split("/").filter((seg) => seg && seg !== ".");
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      if (!seg) continue;
      let next = await fs.lookup(cur, seg);
      if (!next && conn.config.autoCreateAttachDir && i < prefixSegCount) {
        try {
          next = await fs.mkdir(cur, seg, 0o755, 0, 0);
        } catch {
          next = await fs.lookup(cur, seg);
        }
      }
      if (!next) throw p9Error(P9_ERRNO.ENOENT);
      cur = next.inodeId;
    }
    return cur;
  }

  async function lookupWithLazyNixStore(
    dirInodeId: string,
    seg: string,
  ): Promise<LinuxRootStat | null> {
    const existing = await fs.lookup(dirInodeId, seg);
    if (existing) return existing;
    if (!nixStore || !nixStore.isStoreEntryName(seg)) return null;
    const dirPath = fs.pathOfInode(dirInodeId);
    if (dirPath !== nixStore.storeDirPath) return null;
    return await nixStore.ensureMaterialized(seg);
  }

  async function loadDirents(dirInodeId: string): Promise<P9Dirent[]> {
    const entries = await fs.readdir(dirInodeId);
    return entries.map((entry, idx) => ({
      qid: makeP9Qid(qidTypeForKind(entry.kind), entry.version, entry.ino),
      type: dtForKind(entry.kind),
      name: entry.name,
      offset: idx + 1,
    }));
  }

  async function dispatch(cid: number, msg: P9Message): Promise<P9Reply> {
    const c = connFor(cid);
    const iounit = Math.max(4096, c.msize - HEADER_OVERHEAD);

    switch (msg.type) {
      case P9.Tversion: {
        for (const f of c.fids.values()) {
          await closeFidState(f).catch(() => undefined);
        }
        c.fids.clear();
        c.msize = Math.min(msg.msize || 8192, maxMsize);
        latestMsize = c.msize;
        const version = msg.version.startsWith(P9_DOTL_VERSION) ? P9_DOTL_VERSION : "unknown";
        return { type: P9.Rversion, msize: c.msize, version };
      }

      case P9.Tauth:
        throw p9Error(P9_ERRNO.EOPNOTSUPP);

      case P9.Tattach: {
        const inodeId = await resolveAttachInode(c, msg.aname);
        const st = await fs.getattr(inodeId);
        const uid = msg.n_uname === 0xffffffff ? 0 : msg.n_uname >>> 0;
        c.fids.set(msg.fid, {
          inodeId,
          rootInodeId: inodeId,
          parentInodeId: null,
          entryName: null,
          uid,
          gid: uid,
          handle: null,
          dirents: null,
          xattrReadBuf: null,
          xattrWrite: null,
        });
        return { type: P9.Rattach, qid: qidFromStat(st) };
      }

      case P9.Tflush:
        return { type: P9.Rflush };

      case P9.Twalk: {
        const base = requireFid(cid, msg.fid);
        let curInodeId = base.inodeId;
        let curParentId = base.parentInodeId;
        let curName = base.entryName;
        const qids: P9Qid[] = [];

        for (let i = 0; i < msg.wnames.length; i++) {
          const seg = msg.wnames[i];
          if (seg === undefined) throw p9Error(P9_ERRNO.EINVAL);
          const next =
            seg === ".." && curInodeId === base.rootInodeId
              ? await fs.getattr(curInodeId)
              : await lookupWithLazyNixStore(curInodeId, seg);
          if (!next) {
            if (i === 0) throw p9Error(P9_ERRNO.ENOENT);
            break;
          }
          qids.push(qidFromStat(next));
          curParentId = seg === "." ? curParentId : seg === ".." ? null : curInodeId;
          curName = seg === "." ? curName : seg === ".." ? null : seg;
          curInodeId = next.inodeId;
        }

        if (qids.length === msg.wnames.length) {
          if (msg.newfid === msg.fid) {
            await closeFidState(base);
          }
          c.fids.set(msg.newfid, {
            inodeId: curInodeId,
            rootInodeId: base.rootInodeId,
            parentInodeId: curParentId,
            entryName: curName,
            uid: base.uid,
            gid: base.gid,
            handle: null,
            dirents: null,
            xattrReadBuf: null,
            xattrWrite: null,
          });
        }
        return { type: P9.Rwalk, qids };
      }

      case P9.Tgetattr: {
        const f = requireFid(cid, msg.fid);
        const st = await fs.getattr(f.inodeId);
        const valid =
          msg.request_mask & (P9_GETATTR.BASIC | P9_GETATTR.GEN | P9_GETATTR.DATA_VERSION) ||
          P9_GETATTR.BASIC;
        return {
          type: P9.Rgetattr,
          valid,
          qid: qidFromStat(st),
          mode: st.mode,
          uid: st.uid,
          gid: st.gid,
          nlink: st.nlink,
          rdev: st.rdev,
          size: st.size,
          blksize: st.blksize,
          blocks: st.blocks,
          atime_sec: st.atime.sec,
          atime_nsec: st.atime.nsec,
          mtime_sec: st.mtime.sec,
          mtime_nsec: st.mtime.nsec,
          ctime_sec: st.ctime.sec,
          ctime_nsec: st.ctime.nsec,
          btime_sec: 0,
          btime_nsec: 0,
          gen: st.gen,
          data_version: st.dataVersion,
        };
      }

      case P9.Tsetattr: {
        requireWritable(c);
        const f = requireFid(cid, msg.fid);
        await fs.setattr(f.inodeId, {
          valid: msg.valid,
          mode: msg.mode,
          uid: msg.uid,
          gid: msg.gid,
          size: msg.size,
          atime: { sec: msg.atime_sec, nsec: msg.atime_nsec },
          mtime: { sec: msg.mtime_sec, nsec: msg.mtime_nsec },
        });
        return { type: P9.Rsetattr };
      }

      case P9.Tlopen: {
        const f = requireFid(cid, msg.fid);
        const isTmpFile = (msg.flags & P9_DOTL_O.TMPFILE) === P9_DOTL_O.TMPFILE;
        const wantsWrite =
          isTmpFile ||
          (msg.flags & 0x3) !== 0 ||
          (msg.flags & (P9_DOTL_O.CREAT | P9_DOTL_O.TRUNC)) !== 0;
        if (wantsWrite) requireWritable(c);
        if (f.handle) {
          await fs.close(f.handle);
          f.handle = null;
        }
        if (isTmpFile) {
          const created = await fs.createTmpFile(f.inodeId, 0o600, f.uid, f.gid, msg.flags);
          f.inodeId = created.stat.inodeId;
          f.parentInodeId = null;
          f.entryName = null;
          f.handle = created.handle;
          f.dirents = null;
          return { type: P9.Rlopen, qid: qidFromStat(created.stat), iounit };
        }
        const handle = await fs.open(f.inodeId, msg.flags);
        const st = await fs.getattr(f.inodeId);
        f.handle = handle;
        f.dirents = null;
        return { type: P9.Rlopen, qid: qidFromStat(st), iounit };
      }

      case P9.Tlcreate: {
        requireWritable(c);
        const f = requireFid(cid, msg.fid);
        if (f.handle) {
          await fs.close(f.handle);
          f.handle = null;
        }
        const isTmpFile = (msg.flags & P9_DOTL_O.TMPFILE) === P9_DOTL_O.TMPFILE;
        if (isTmpFile) {
          const created = await fs.createTmpFile(f.inodeId, msg.mode, f.uid, msg.gid, msg.flags);
          f.inodeId = created.stat.inodeId;
          f.parentInodeId = null;
          f.entryName = null;
          f.handle = created.handle;
          f.dirents = null;
          return { type: P9.Rlcreate, qid: qidFromStat(created.stat), iounit };
        }
        const parentId = f.inodeId;
        const created = await fs.createFile(
          parentId,
          msg.name,
          msg.mode,
          f.uid,
          msg.gid,
          msg.flags,
        );
        f.inodeId = created.stat.inodeId;
        f.parentInodeId = parentId;
        f.entryName = msg.name;
        f.handle = created.handle;
        f.dirents = null;
        return { type: P9.Rlcreate, qid: qidFromStat(created.stat), iounit };
      }

      case P9.Tread: {
        const f = requireFid(cid, msg.fid);
        const count = Math.min(msg.count, iounit);
        if (f.xattrReadBuf) {
          const start = Math.min(msg.offset, f.xattrReadBuf.byteLength);
          const end = Math.min(f.xattrReadBuf.byteLength, start + count);
          const slice = f.xattrReadBuf.slice(start, end);
          bytesRead += slice.byteLength;
          return { type: P9.Rread, data: slice };
        }
        if (!f.handle) {
          f.handle = await fs.open(f.inodeId, P9_DOTL_O.RDONLY);
        }
        const data = await fs.read(f.handle, msg.offset, count);
        bytesRead += data.byteLength;
        return { type: P9.Rread, data };
      }

      case P9.Twrite: {
        requireWritable(c);
        const f = requireFid(cid, msg.fid);
        if (f.xattrWrite) {
          const xw = f.xattrWrite;
          if (msg.offset < 0 || msg.offset + msg.data.byteLength > xw.size) {
            throw p9Error(P9_ERRNO.EINVAL);
          }
          xw.buf.set(msg.data, msg.offset);
          xw.written = Math.max(xw.written, msg.offset + msg.data.byteLength);
          bytesWritten += msg.data.byteLength;
          return { type: P9.Rwrite, count: msg.data.byteLength };
        }
        if (!f.handle) {
          f.handle = await fs.open(f.inodeId, P9_DOTL_O.RDWR);
        }
        const written = await fs.write(f.handle, msg.offset, msg.data);
        bytesWritten += written;
        return { type: P9.Rwrite, count: written };
      }

      case P9.Treaddir: {
        const f = requireFid(cid, msg.fid);
        if (!f.dirents || msg.offset === 0) {
          f.dirents = await loadDirents(f.inodeId);
        }
        const limit = Math.min(msg.count, iounit);
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (const dirent of f.dirents) {
          if (dirent.offset <= msg.offset) continue;
          const packed = packP9Dirent(dirent);
          if (total + packed.byteLength > limit) break;
          chunks.push(packed);
          total += packed.byteLength;
        }
        return { type: P9.Rreaddir, data: concatChunks(chunks) };
      }

      case P9.Tmkdir: {
        requireWritable(c);
        const dir = requireFid(cid, msg.dfid);
        const st = await fs.mkdir(dir.inodeId, msg.name, msg.mode, dir.uid, msg.gid);
        return { type: P9.Rmkdir, qid: qidFromStat(st) };
      }

      case P9.Tsymlink: {
        requireWritable(c);
        const dir = requireFid(cid, msg.fid);
        const st = await fs.symlink(dir.inodeId, msg.name, msg.symtgt, dir.uid, msg.gid);
        return { type: P9.Rsymlink, qid: qidFromStat(st) };
      }

      case P9.Treadlink: {
        const f = requireFid(cid, msg.fid);
        const target = await fs.readlink(f.inodeId);
        if (f.entryName === "profile" && f.parentInodeId) {
          const root = fs.pathOfInode(f.rootInodeId) ?? "";
          const etc = `${root.replace(/\/+$/, "")}/etc`;
          if (fs.pathOfInode(f.parentInodeId) === etc) shells += 1;
        }
        return { type: P9.Rreadlink, target };
      }

      case P9.Tmknod: {
        requireWritable(c);
        const dir = requireFid(cid, msg.dfid);
        const st = await fs.mknod(
          dir.inodeId,
          msg.name,
          msg.mode,
          msg.major,
          msg.minor,
          dir.uid,
          msg.gid,
        );
        return { type: P9.Rmknod, qid: qidFromStat(st) };
      }

      case P9.Tlink: {
        requireWritable(c);
        const dir = requireFid(cid, msg.dfid);
        const target = requireFid(cid, msg.fid);
        await fs.link(target.inodeId, dir.inodeId, msg.name);
        return { type: P9.Rlink };
      }

      case P9.Trename: {
        requireWritable(c);
        const f = requireFid(cid, msg.fid);
        const dstDir = requireFid(cid, msg.dfid);
        if (!f.parentInodeId || !f.entryName) {
          throw p9Error(P9_ERRNO.EINVAL);
        }
        await fs.rename(f.parentInodeId, f.entryName, dstDir.inodeId, msg.name);
        f.parentInodeId = dstDir.inodeId;
        f.entryName = msg.name;
        return { type: P9.Rrename };
      }

      case P9.Trenameat: {
        requireWritable(c);
        const oldDir = requireFid(cid, msg.olddirfid);
        const newDir = requireFid(cid, msg.newdirfid);
        await fs.rename(oldDir.inodeId, msg.oldname, newDir.inodeId, msg.newname);
        return { type: P9.Rrenameat };
      }

      case P9.Tunlinkat: {
        requireWritable(c);
        const dir = requireFid(cid, msg.dirfid);
        const isDir = (msg.flags & P9_AT_REMOVEDIR) !== 0;
        const target = await fs.lookup(dir.inodeId, msg.name);
        await fs.unlink(dir.inodeId, msg.name, isDir);
        if (target && target.nlink <= 1) {
          // If no open handles remain, inode is gone; clean up any stale locks
          const stillAlive = await fs.getattr(target.inodeId).catch(() => null);
          if (!stillAlive) locks.releaseInode(target.inodeId);
        }
        return { type: P9.Runlinkat };
      }

      case P9.Tremove: {
        requireWritable(c);
        const f = requireFid(cid, msg.fid);
        const parentId = f.parentInodeId;
        const entryName = f.entryName;
        const inodeId = f.inodeId;
        try {
          await closeFidState(f);
          if (!parentId || !entryName) throw p9Error(P9_ERRNO.EINVAL);
          const st = await fs.getattr(inodeId);
          await fs.unlink(parentId, entryName, st.kind === "directory");
          const stillAlive = await fs.getattr(inodeId).catch(() => null);
          if (!stillAlive) locks.releaseInode(inodeId);
        } finally {
          // 9P spec: Tremove always clunks fid even on error.
          c.fids.delete(msg.fid);
        }
        return { type: P9.Rremove };
      }

      case P9.Tfsync: {
        const f = requireFid(cid, msg.fid);
        if (f.handle) {
          await fs.fsync(f.handle, msg.datasync !== 0);
        }
        return { type: P9.Rfsync };
      }

      case P9.Tstatfs: {
        requireFid(cid, msg.fid);
        return {
          type: P9.Rstatfs,
          fstype: P9_V9FS_MAGIC,
          bsize: 4096,
          blocks: 1 << 22,
          bfree: 1 << 21,
          bavail: 1 << 21,
          files: 1 << 20,
          ffree: 1 << 19,
          fsid: 0x594f5245, // "YORE"
          namelen: 255,
        };
      }

      case P9.Tlock: {
        const f = requireFid(cid, msg.fid);
        const status = locks.lock(f.inodeId, {
          locktype: msg.locktype,
          start: msg.start,
          length: msg.length,
          procId: msg.proc_id,
          clientId: msg.client_id,
        });
        return { type: P9.Rlock, status };
      }

      case P9.Tgetlock: {
        const f = requireFid(cid, msg.fid);
        const res = locks.getlock(f.inodeId, {
          locktype: msg.locktype,
          start: msg.start,
          length: msg.length,
          procId: msg.proc_id,
          clientId: msg.client_id,
        });
        return {
          type: P9.Rgetlock,
          locktype: res.locktype,
          start: res.start,
          length: res.length,
          proc_id: res.procId,
          client_id: res.clientId,
        };
      }

      case P9.Txattrwalk: {
        const f = requireFid(cid, msg.fid);
        const buf =
          msg.name === "" ? await fs.listxattr(f.inodeId) : await fs.getxattr(f.inodeId, msg.name);
        if (msg.newfid === msg.fid) {
          await closeFidState(f);
        }
        c.fids.set(msg.newfid, {
          inodeId: f.inodeId,
          rootInodeId: f.rootInodeId,
          parentInodeId: null,
          entryName: null,
          uid: f.uid,
          gid: f.gid,
          handle: null,
          dirents: null,
          xattrReadBuf: buf,
          xattrWrite: null,
        });
        return { type: P9.Rxattrwalk, size: buf.byteLength };
      }

      case P9.Txattrcreate: {
        requireWritable(c);
        const f = requireFid(cid, msg.fid);
        if (!msg.name || msg.name.includes("\0")) {
          throw p9Error(P9_ERRNO.EINVAL);
        }
        // Validate XATTR_CREATE / XATTR_REPLACE immediately per 9P2000.L spec.
        const existing = await fs.getxattr(f.inodeId, msg.name).catch(() => null);
        if (msg.flags & P9_XATTR_CREATE && existing !== null) {
          throw p9Error(P9_ERRNO.EEXIST);
        }
        if (msg.flags & P9_XATTR_REPLACE && existing === null) {
          throw p9Error(P9_ERRNO.ENODATA);
        }
        // Linux v9fs / QEMU convention: size === 0 with flags === 0 removes an
        // existing xattr (removexattr), while XATTR_CREATE with size === 0 sets
        // an empty value.
        if (msg.attr_size === 0 && msg.flags === 0) {
          await fs.removexattr(f.inodeId, msg.name);
          return { type: P9.Rxattrcreate };
        }
        if (msg.attr_size === 0) {
          await fs.setxattr(f.inodeId, msg.name, new Uint8Array(0), msg.flags);
          return { type: P9.Rxattrcreate };
        }
        f.xattrWrite = {
          name: msg.name,
          size: msg.attr_size,
          flags: msg.flags,
          buf: new Uint8Array(msg.attr_size),
          written: 0,
        };
        return { type: P9.Rxattrcreate };
      }

      case P9.Tclunk: {
        const f = requireFid(cid, msg.fid);
        const inodeId = f.inodeId;
        try {
          await closeFidState(f);
        } finally {
          c.fids.delete(msg.fid);
          const stillAlive = await fs.getattr(inodeId).catch(() => null);
          if (!stillAlive) locks.releaseInode(inodeId);
        }
        return { type: P9.Rclunk };
      }

      default:
        throw p9Error(P9_ERRNO.ENOSYS);
    }
  }

  return {
    get msize() {
      return latestMsize;
    },
    locks,
    registerConnection(cid, config) {
      const conn = connFor(cid);
      conn.config = { ...config };
    },
    async unregisterConnection(cid) {
      const conn = conns.get(cid);
      if (!conn) return;
      for (const f of conn.fids.values()) {
        await closeFidState(f).catch(() => undefined);
      }
      conn.fids.clear();
      conns.delete(cid);
    },
    setNixStoreMaterializer(materializer) {
      nixStore = materializer;
    },
    async handle(reqBytes, cid = 0) {
      requests += 1;
      let tag = peekP9Tag(reqBytes);
      let reqType: number | undefined;
      try {
        const msg = decodeP9(reqBytes);
        reqType = msg.type;
        tag = msg.tag ?? tag;
        const reply = await dispatch(cid, msg);
        if (trace)
          trace(`[9p-root] cid=${String(cid)} req=${String(msg.type)} rep=${String(reply.type)}`);
        return encodeP9({ ...reply, tag });
      } catch (error) {
        errors += 1;
        const ecode = errnoOf(error);
        const isExpectedPosix =
          error instanceof YoreError ||
          (typeof error === "object" && error !== null && "p9errno" in error);
        if (!isExpectedPosix && unexpectedErrorLogs < 20) {
          unexpectedErrorLogs += 1;
          const opName =
            reqType !== undefined ? (P9_MSG_NAME[reqType] ?? `op#${String(reqType)}`) : "decode";
          const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
          console.warn(
            `[9p-root] unexpected storage error on ${opName} (cid=${String(cid)}, errno=${String(ecode)}): ${detail}`,
          );
        }
        if (trace) trace(`[9p-root] cid=${String(cid)} err=${String(ecode)}`);
        return encodeP9({ type: P9.Rlerror, tag, ecode });
      }
    },
    stats() {
      let fids = 0;
      for (const c of conns.values()) fids += c.fids.size;
      return {
        requests,
        errors,
        bytesRead,
        bytesWritten,
        fids,
        connections: conns.size,
        shells,
      };
    },
    async dispose() {
      for (const c of conns.values()) {
        for (const f of c.fids.values()) {
          await closeFidState(f).catch(() => undefined);
        }
        c.fids.clear();
      }
      conns.clear();
      await fs.dispose();
    },
  };
}
