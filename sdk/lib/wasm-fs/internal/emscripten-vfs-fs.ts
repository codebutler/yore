// VFSFS — a custom emscripten filesystem backend whose node_ops/stream_ops call
// a *synchronous* SyncVfs client (Strategy A of docs/vfs-sync-api-plan.md).
// Mounted exactly like MEMFS/IDBFS —
//   FS.mount(createVfsFs(FS, client), {}, mountpoint)
// — it makes the guest's filesystem a live read-through/write-through view of
// the desktop VFS instead of a bulk-copied MEMFS snapshot. It runs on whatever
// thread the emscripten FS runs on (a dedicated worker for the single-threaded
// engines — ScummVM/TIC-80/DOSBox), where the client is a futex SyncVfsClient
// that blocks on Atomics.wait while the main thread services the async VFS.
//
// Modeled directly on emscripten's own MEMFS structure (createNode → set
// node_ops/stream_ops by kind; lookup throws ErrnoError(ENOENT) on a miss so
// O_CREAT can mknod). The only state we hold is each node's mount-relative VFS
// path (`vfsRel`), stamped at creation; everything else lives in the VFS.
//
// Emscripten-facing, so it can't be a no-DOM app module — but it IS pure over
// its injected `FS`/`client` seams, so bun tests drive it with a fake FS + a
// synchronous MemVfs (see emscripten-vfs-fs.test.ts). Real-engine fidelity
// (errno table, stream contract) is proven in-browser by its first consumer.

import { type SyncVfs, VfsError, ERRNO } from "../../../system/kernel/internal/wasi/sync-vfs.ts";

/** The synchronous FS the backend drives — SyncVfs plus `move` (a guest
 * rename). In the worker this is a futex SyncVfsClient; in tests a MemVfs
 * wrapper. */
export interface SyncFsClient extends Omit<SyncVfs, "write"> {
  /** Writes all bytes synchronously or throws. This mount reports the supplied
   * byte length itself; clients may return a count, but it is not consumed. */
  write(path: string, offset: number, bytes: Uint8Array): void;
  move(src: string, dst: string): void;
}

// mode bits (musl / emscripten): S_IFDIR=0o040000, S_IFREG=0o100000.
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const DIR_MODE = S_IFDIR | 0o777;
const FILE_MODE = S_IFREG | 0o666;
const EPOCH = new Date(0);

/** The slice of emscripten's `FS` the backend needs. `createNode` returns an
 * FSNode we decorate; the rest are the standard helpers/ctor. */
interface EmFsNode {
  id?: number;
  name: string;
  mode: number;
  parent: EmFsNode | null;
  node_ops?: unknown;
  stream_ops?: unknown;
  vfsRel?: string;
  [k: string]: unknown;
}
interface EmFsStream {
  node: EmFsNode;
  position: number;
  [k: string]: unknown;
}
interface EmFs {
  createNode(parent: EmFsNode | null, name: string, mode: number, dev: number): EmFsNode;
  isDir(mode: number): boolean;
  isFile(mode: number): boolean;
  ErrnoError: new (errno: number) => Error;
}

/** Whence constants for llseek (SEEK_SET/CUR/END). */
const SEEK_CUR = 1;
const SEEK_END = 2;

/** Translate a sync-vfs errno (classic musl numbering — ENOENT=2, see
 * kernel/wasi/sync-vfs.ts ERRNO) into WASI-preview1 numbering (ENOENT=44).
 * Newer emscripten glues (emsdk 4.x — Executor) compile musl with WASI errno
 * values, so an `FS.ErrnoError(2)` surfaces in the guest as EACCES and a
 * throwing boost::filesystem overload turns the first missing-file probe into
 * an uncaught C++ exception. The older vendored engines (ScummVM/TIC-80/
 * DOSBox) predate the switch and take the classic numbers unchanged — so this
 * is an opt-in `createVfsFs` hook, not the default. */
const WASI_ERRNO: Record<number, number> = {
  1: 63, // EPERM
  2: 44, // ENOENT
  5: 29, // EIO
  9: 8, // EBADF
  12: 48, // ENOMEM
  13: 2, // EACCES
  17: 20, // EEXIST
  18: 75, // EXDEV
  20: 54, // ENOTDIR
  21: 31, // EISDIR
  22: 28, // EINVAL
  30: 69, // EROFS
  39: 55, // ENOTEMPTY
  90: 35, // EMSGSIZE
};
export const wasiErrno = (errno: number): number => WASI_ERRNO[errno] ?? 29; // EIO

export interface VfsFsOpts {
  /** Map sync-vfs errnos onto the target module's ABI numbering (see
   * `wasiErrno`). Default: identity (classic-numbered glues). */
  errno?: (errno: number) => number;
}

const joinRel = (rel: string, name: string) => (rel === "/" ? "/" + name : rel + "/" + name);
const relOf = (node: EmFsNode) => node.vfsRel ?? "/";

/**
 * Build a VFSFS backend bound to an emscripten `FS` and a synchronous VFS
 * `client`. The returned object is what you hand to `FS.mount`.
 */
export function createVfsFs(FS: EmFs, client: SyncFsClient, opts: VfsFsOpts = {}) {
  const toAbi = opts.errno ?? ((e: number) => e);
  // Translate a thrown VfsError (carries a POSIX errno) into the emscripten
  // ErrnoError the FS layer expects. A missing errno falls back to EIO.
  const wrap = (e: unknown): never => {
    const errno = e instanceof VfsError ? e.errno : ERRNO.EIO;
    throw new FS.ErrnoError(toAbi(errno));
  };
  const call = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (e) {
      return wrap(e);
    }
  };

  // node_ops/stream_ops are defined once and shared by every node of that kind
  // (MEMFS does the same via its ops_table). They read the node's `vfsRel`, so
  // a single shared object works for the whole tree.
  const dirNodeOps = {
    getattr(node: EmFsNode) {
      return attr(node, 4096);
    },
    setattr(node: EmFsNode, a: { mode?: number; timestamp?: unknown }) {
      if (a.mode != null) node.mode = a.mode;
    },
    lookup(parent: EmFsNode, name: string): EmFsNode {
      const rel = joinRel(relOf(parent), name);
      const st = call(() => client.stat(rel));
      if (!st) throw new FS.ErrnoError(toAbi(ERRNO.ENOENT));
      return makeNode(parent, name, st.type === "dir" ? DIR_MODE : FILE_MODE);
    },
    mknod(parent: EmFsNode, name: string, mode: number, _dev: number): EmFsNode {
      const rel = joinRel(relOf(parent), name);
      call(() => {
        if (FS.isDir(mode)) client.mkdir(rel);
        else client.write(rel, 0, new Uint8Array(0)); // create empty file
      });
      return makeNode(parent, name, mode);
    },
    rename(oldNode: EmFsNode, newDir: EmFsNode, newName: string) {
      const dst = joinRel(relOf(newDir), newName);
      call(() => {
        client.move(relOf(oldNode), dst);
      });
      oldNode.parent = newDir;
      oldNode.name = newName;
      oldNode.vfsRel = dst;
    },
    unlink(parent: EmFsNode, name: string) {
      call(() => {
        client.remove(joinRel(relOf(parent), name));
      });
    },
    rmdir(parent: EmFsNode, name: string) {
      call(() => {
        client.remove(joinRel(relOf(parent), name));
      });
    },
    readdir(node: EmFsNode): string[] {
      const items = call(() => client.list(relOf(node)));
      return [".", "..", ...items.map((i) => i.name)];
    },
    symlink(): never {
      throw new FS.ErrnoError(toAbi(ERRNO.EPERM));
    },
  };

  const fileNodeOps = {
    getattr(node: EmFsNode) {
      const size = call(() => client.stat(relOf(node))?.size ?? 0);
      return attr(node, size);
    },
    setattr(node: EmFsNode, a: { mode?: number; size?: number; timestamp?: unknown }) {
      if (a.mode != null) node.mode = a.mode;
      const size = a.size;
      if (size != null)
        call(() => {
          client.truncate(relOf(node), size);
        });
    },
  };

  const fileStreamOps = {
    llseek(stream: EmFsStream, offset: number, whence: number): number {
      let pos = offset;
      if (whence === SEEK_CUR) pos += stream.position;
      else if (whence === SEEK_END) pos += call(() => client.stat(relOf(stream.node))?.size ?? 0);
      if (pos < 0) throw new FS.ErrnoError(toAbi(ERRNO.EINVAL));
      return pos;
    },
    read(
      stream: EmFsStream,
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number,
    ): number {
      const bytes = call(() => client.read(relOf(stream.node), position, length));
      buffer.set(bytes, offset);
      return bytes.length;
    },
    write(
      stream: EmFsStream,
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number,
    ): number {
      // Copy out of the (possibly SAB-backed) HEAP view before handing to the
      // client — the client may transfer/serialize it.
      const chunk = buffer.slice(offset, offset + length);
      call(() => {
        client.write(relOf(stream.node), position, chunk);
      });
      return length;
    },
  };

  // Directory streams only need llseek (index positioning for readdir).
  const dirStreamOps = {
    llseek(stream: EmFsStream, offset: number, whence: number): number {
      let pos = offset;
      if (whence === SEEK_CUR) pos += stream.position;
      // SEEK_END on a dir is meaningless here; treat as current.
      if (pos < 0) throw new FS.ErrnoError(toAbi(ERRNO.EINVAL));
      return pos;
    },
  };

  function attr(node: EmFsNode, size: number) {
    return {
      dev: 1,
      ino: node.id ?? 0,
      mode: node.mode,
      nlink: 1,
      uid: 0,
      gid: 0,
      rdev: 0,
      size,
      atime: EPOCH,
      mtime: EPOCH,
      ctime: EPOCH,
      blksize: 4096,
      blocks: Math.ceil(size / 4096),
    };
  }

  function makeNode(parent: EmFsNode | null, name: string, mode: number): EmFsNode {
    const node = FS.createNode(parent, name, mode, 0);
    node.vfsRel = parent ? joinRel(relOf(parent), name) : "/";
    if (FS.isDir(node.mode)) {
      node.node_ops = dirNodeOps;
      node.stream_ops = dirStreamOps;
    } else {
      node.node_ops = fileNodeOps;
      node.stream_ops = fileStreamOps;
    }
    return node;
  }

  return {
    // FS.mount(type, opts, mountpoint) calls type.mount(mount) and expects the
    // root FSNode back.
    mount(_mount: unknown): EmFsNode {
      return makeNode(null, "/", DIR_MODE);
    },
  };
}
