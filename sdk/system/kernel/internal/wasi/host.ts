// sdk/system/kernel/internal/wasi/host.js — the WASI host (§13.3 of docs/terminal.md). Runs a
// wasm32-wasi program (the real uutils coreutils) on the @bjorn3 shim with a
// filesystem backed LIVE by a SyncVfs — every path_open / fd_read / fd_readdir
// calls straight into the SyncVfs (no prefetch, no snapshot). The process's
// stdio Streams become WASI fds 0/1/2.
//
// `runWasi` is SYNCHRONOUS: it codes against the synchronous SyncVfs interface,
// so it runs as-is on any thread given a synchronous backing (MemVfs in tests).
// In production it runs inside a Worker where the SyncVfs is the futex client
// (sdk/system/kernel/futex.js) blocking on Atomics.wait while the main thread
// services the async VFS — same code, different backing (route B). That worker
// wrapper + blocking-stdin is the next step; this module is the reusable core,
// fully `bun test`-able by running REAL coreutils over a MemVfs.

import { WASI, Fd, wasi } from "../../../../../vendor/wasi/wasi.mjs";
import type { SyncVfs } from "./sync-vfs.ts";

// ── helpers ──────────────────────────────────────────────────────────────

/** Thrown error → WASI errno via its VfsError-style `.code` (falls back to
 * EIO). Takes the whole caught value so call sites stay clean under
 * `useUnknownInCatchVariables`. */
function errnoOf(err: unknown) {
  const code =
    err && typeof err === "object" && "code" in err ? (err as { code?: unknown }).code : undefined;
  const e = (wasi as Record<string, unknown>)[`ERRNO_${String(code).replace(/^E/, "")}`];
  return typeof e === "number" ? e : wasi.ERRNO_IO;
}

/** Join + normalize a child path against an absolute VFS base. */
function joinVfs(base: string, rel: string) {
  const abs = rel.startsWith("/") ? rel : (base === "/" ? "" : base) + "/" + rel;
  const parts = [];
  for (const seg of abs.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return "/" + parts.join("/");
}

const parentOf = (path: string) => joinVfs(path, "..");

/** Stable inode number from a path (FNV-1a) — coreutils wants a non-zero ino
 * per dirent; it doesn't require cross-open stability. */
function inoFor(path: string) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return BigInt(h || 1);
}

const FT_DIR = () => wasi.FILETYPE_DIRECTORY;
const FT_REG = () => wasi.FILETYPE_REGULAR_FILE;
const ftOf = (type: string) => (type === "dir" ? FT_DIR() : FT_REG());

/** Preview 1's filestat is 64 bytes; timestamps start at 40/48/56.
 * The vendored shim's serializer uses incorrect offsets (38/46/52), which
 * overlapped size and timestamps. Own the ABI serialization in this host. */
class VfsFilestat extends wasi.Filestat {
  override write_bytes(view: DataView, ptr: number) {
    view.setBigUint64(ptr, this.dev, true);
    view.setBigUint64(ptr + 8, this.ino, true);
    view.setUint8(ptr + 16, this.filetype);
    view.setBigUint64(ptr + 24, this.nlink, true);
    view.setBigUint64(ptr + 32, this.size, true);
    view.setBigUint64(ptr + 40, this.atim, true);
    view.setBigUint64(ptr + 48, this.mtim, true);
    view.setBigUint64(ptr + 56, this.ctim, true);
  }
}
function vfsFilestat(path: string, stat: NonNullable<ReturnType<SyncVfs["stat"]>>) {
  const result = new VfsFilestat(inoFor(path), ftOf(stat.type), BigInt(stat.size || 0));
  if (
    typeof stat.modifiedAt === "number" &&
    Number.isFinite(stat.modifiedAt) &&
    stat.modifiedAt >= 0
  )
    result.mtim = BigInt(Math.trunc(stat.modifiedAt)) * 1_000_000n;
  return result;
}
function syncBacking(vfs: SyncVfs) {
  if (!vfs.sync) return wasi.ERRNO_NOSYS;
  try {
    vfs.sync();
    return 0;
  } catch (error) {
    return errnoOf(error);
  }
}

/** Standard preview1 preopen rights. wasi-libc `access()` checks
 * `fs_rights_inheriting` on the *directory* fd for R_OK/W_OK (FD_READ /
 * FD_WRITE / FD_READDIR). A zero mask makes every path look unreadable
 * and unwritable — Vim then opens every buffer `'readonly'`. */
const FILE_RIGHTS =
  BigInt(wasi.RIGHTS_FD_DATASYNC) |
  BigInt(wasi.RIGHTS_FD_READ) |
  BigInt(wasi.RIGHTS_FD_SEEK) |
  BigInt(wasi.RIGHTS_FD_FDSTAT_SET_FLAGS) |
  BigInt(wasi.RIGHTS_FD_SYNC) |
  BigInt(wasi.RIGHTS_FD_TELL) |
  BigInt(wasi.RIGHTS_FD_WRITE) |
  BigInt(wasi.RIGHTS_FD_ADVISE) |
  BigInt(wasi.RIGHTS_FD_ALLOCATE) |
  BigInt(wasi.RIGHTS_FD_FILESTAT_GET) |
  BigInt(wasi.RIGHTS_FD_FILESTAT_SET_SIZE) |
  BigInt(wasi.RIGHTS_FD_FILESTAT_SET_TIMES) |
  BigInt(wasi.RIGHTS_POLL_FD_READWRITE);
const DIR_RIGHTS =
  FILE_RIGHTS |
  BigInt(wasi.RIGHTS_PATH_CREATE_DIRECTORY) |
  BigInt(wasi.RIGHTS_PATH_CREATE_FILE) |
  BigInt(wasi.RIGHTS_PATH_LINK_SOURCE) |
  BigInt(wasi.RIGHTS_PATH_LINK_TARGET) |
  BigInt(wasi.RIGHTS_PATH_OPEN) |
  BigInt(wasi.RIGHTS_FD_READDIR) |
  BigInt(wasi.RIGHTS_PATH_READLINK) |
  BigInt(wasi.RIGHTS_PATH_RENAME_SOURCE) |
  BigInt(wasi.RIGHTS_PATH_RENAME_TARGET) |
  BigInt(wasi.RIGHTS_PATH_FILESTAT_GET) |
  BigInt(wasi.RIGHTS_PATH_FILESTAT_SET_SIZE) |
  BigInt(wasi.RIGHTS_PATH_FILESTAT_SET_TIMES) |
  BigInt(wasi.RIGHTS_PATH_SYMLINK) |
  BigInt(wasi.RIGHTS_PATH_REMOVE_DIRECTORY) |
  BigInt(wasi.RIGHTS_PATH_RENAME_SOURCE) |
  BigInt(wasi.RIGHTS_PATH_RENAME_TARGET) |
  BigInt(wasi.RIGHTS_PATH_UNLINK_FILE);

function fdstat(filetype: number, rights: bigint) {
  const f = new wasi.Fdstat(filetype, 0);
  f.fs_rights_base = rights;
  f.fs_rights_inherited = rights;
  return f;
}

// ── fds ──────────────────────────────────────────────────────────────────

/** stdin fed from a fixed byte buffer (the process's stdin drained up-front;
 * the worker path will block on the futex instead). Exported for the
 * cb.here_fd heredoc bridge (#182): the sh-worker inserts one of these into
 * the live WASI fd table so ash can dup2 a heredoc body onto fd 0. */
export class BytesStdin extends Fd {
  data: Uint8Array;
  pos: number;
  constructor(bytes?: Uint8Array) {
    super();
    this.data = bytes ?? new Uint8Array(0);
    this.pos = 0;
  }
  override fd_fdstat_get() {
    return { ret: 0, fdstat: new wasi.Fdstat(wasi.FILETYPE_UNKNOWN, 0) };
  }
  override fd_seek() {
    return { ret: wasi.ERRNO_SPIPE, offset: 0n };
  }
  override fd_read(size: number) {
    const slice = this.data.slice(this.pos, this.pos + size);
    this.pos += slice.length;
    return { ret: 0, data: slice };
  }
}

/** stdin that blocks on a synchronous reader (the futex `readStdin` in the
 * worker) — `read(size)` returns up to `size` bytes, or empty at EOF. */
export class BlockingStdin extends Fd {
  read: (size: number) => Uint8Array;
  filetype: number;
  constructor(read: (size: number) => Uint8Array, tty = true) {
    super();
    this.read = read;
    this.filetype = tty ? wasi.FILETYPE_CHARACTER_DEVICE : wasi.FILETYPE_UNKNOWN;
  }
  override fd_fdstat_get() {
    return { ret: 0, fdstat: new wasi.Fdstat(this.filetype, 0) };
  }
  override fd_seek() {
    return { ret: wasi.ERRNO_SPIPE, offset: 0n };
  }
  override fd_read(size: number) {
    return { ret: 0, data: this.read(size) };
  }
}

/** stdout that BLOCKS on a synchronous writer (the futex `writeStdout` in the
 * worker) — the servicer end controls when the write completes, which gives
 * fork children real backpressure AND makes them suspendable at their next
 * write (^Z via deferred service, #180). */
export class BlockingStdout extends Fd {
  write: (data: Uint8Array) => number;
  filetype: number;
  constructor(write: (data: Uint8Array) => number, tty = true) {
    super();
    this.write = write;
    this.filetype = tty ? wasi.FILETYPE_CHARACTER_DEVICE : wasi.FILETYPE_UNKNOWN;
  }
  override fd_fdstat_get() {
    const f = new wasi.Fdstat(this.filetype, 0);
    f.fs_rights_base = BigInt(wasi.RIGHTS_FD_WRITE);
    return { ret: 0, fdstat: f };
  }
  override fd_filestat_get() {
    return { ret: 0, filestat: new wasi.Filestat(0n, this.filetype, 0n) };
  }
  override fd_write(data: Uint8Array) {
    return { ret: 0, nwritten: this.write(data.slice()) };
  }
}

/** stdout/stderr — each fd_write hands a (copied) chunk to a sink callback,
 * which pushes it onto the process's Stream. Non-blocking. `tty: false`
 * reports FILETYPE_UNKNOWN so isatty(1) is false for pipeline/capture stages
 * (#182 item 5 — `ls | grep` sees a pipe and lists one-per-line). */
class SinkStdout extends Fd {
  onWrite: (b: Uint8Array) => void;
  filetype: number;
  constructor(onWrite: (b: Uint8Array) => void, tty = true) {
    super();
    this.onWrite = onWrite;
    this.filetype = tty ? wasi.FILETYPE_CHARACTER_DEVICE : wasi.FILETYPE_UNKNOWN;
  }
  override fd_fdstat_get() {
    const f = new wasi.Fdstat(this.filetype, 0);
    f.fs_rights_base = BigInt(wasi.RIGHTS_FD_WRITE);
    return { ret: 0, fdstat: f };
  }
  override fd_filestat_get() {
    return { ret: 0, filestat: new wasi.Filestat(0n, this.filetype, 0n) };
  }
  override fd_write(data: Uint8Array) {
    // libc hands over its empty buffer before a large write.
    if (data.byteLength) this.onWrite(data.slice());
    return { ret: 0, nwritten: data.byteLength };
  }
}

/** An open regular file backed by SyncVfs range read/write. */
class SyncVfsFile extends Fd {
  override fd_sync() {
    return syncBacking(this.vfs);
  }
  vfs: SyncVfs;
  path: string;
  pos: bigint;
  constructor(vfs: SyncVfs, path: string, append: boolean) {
    super();
    this.vfs = vfs;
    this.path = path;
    this.pos = 0n;
    if (append) this.pos = BigInt(vfs.stat(path)?.size ?? 0);
  }
  _size() {
    return BigInt(this.vfs.stat(this.path)?.size ?? 0);
  }
  override fd_fdstat_get() {
    return { ret: 0, fdstat: fdstat(FT_REG(), FILE_RIGHTS) };
  }
  override fd_filestat_get() {
    const stat = this.vfs.stat(this.path);
    return stat
      ? { ret: 0, filestat: vfsFilestat(this.path, stat) }
      : { ret: wasi.ERRNO_NOENT, filestat: null };
  }
  override fd_read(size: number) {
    try {
      const data = this.vfs.read(this.path, Number(this.pos), size);
      this.pos += BigInt(data.length);
      return { ret: 0, data };
    } catch (e) {
      return { ret: errnoOf(e), data: new Uint8Array(0) };
    }
  }
  override fd_pread(size: number, offset: bigint) {
    try {
      return { ret: 0, data: this.vfs.read(this.path, Number(offset), size) };
    } catch (e) {
      return { ret: errnoOf(e), data: new Uint8Array(0) };
    }
  }
  override fd_write(data: Uint8Array) {
    try {
      const n = this.vfs.write(this.path, Number(this.pos), data);
      this.pos += BigInt(n);
      return { ret: 0, nwritten: n };
    } catch (e) {
      return { ret: errnoOf(e), nwritten: 0 };
    }
  }
  override fd_pwrite(data: Uint8Array, offset: bigint) {
    try {
      const n = this.vfs.write(this.path, Number(offset), data);
      return { ret: 0, nwritten: n };
    } catch (e) {
      return { ret: errnoOf(e), nwritten: 0 };
    }
  }
  override fd_seek(offset: bigint, whence: number) {
    let p;
    if (whence === wasi.WHENCE_SET) p = offset;
    else if (whence === wasi.WHENCE_CUR) p = this.pos + offset;
    else if (whence === wasi.WHENCE_END) p = this._size() + offset;
    else return { ret: wasi.ERRNO_INVAL, offset: 0n };
    if (p < 0n) return { ret: wasi.ERRNO_INVAL, offset: 0n };
    this.pos = p;
    return { ret: 0, offset: p };
  }
  override fd_tell() {
    return { ret: 0, offset: this.pos };
  }
  override fd_filestat_set_size(size: bigint) {
    try {
      this.vfs.truncate(this.path, Number(size));
      return 0;
    } catch (e) {
      return errnoOf(e);
    }
  }
  override fd_allocate(offset: bigint, len: bigint) {
    const need = Number(offset + len);
    try {
      if (Number(this._size()) < need) this.vfs.truncate(this.path, need);
      return 0;
    } catch (e) {
      return errnoOf(e);
    }
  }
}

/** Synchronous controlling-terminal endpoint (worker callbacks use the futex). */
export interface TerminalDevice {
  read: (size: number) => Uint8Array;
  write: (bytes: Uint8Array) => number;
  poll?: (timeout: number) => number;
}

export class TerminalFd extends Fd {
  constructor(
    readonly terminal: TerminalDevice,
    readonly rights = FILE_RIGHTS,
  ) {
    super();
  }
  override fd_fdstat_get() {
    return { ret: 0, fdstat: fdstat(wasi.FILETYPE_CHARACTER_DEVICE, this.rights) };
  }
  override fd_filestat_get() {
    return {
      ret: 0,
      filestat: new wasi.Filestat(inoFor("/dev/tty"), wasi.FILETYPE_CHARACTER_DEVICE, 0n),
    };
  }
  override fd_read(size: number) {
    if (!(this.rights & BigInt(wasi.RIGHTS_FD_READ)))
      return { ret: wasi.ERRNO_BADF, data: new Uint8Array(0) };
    return { ret: 0, data: size === 0 ? new Uint8Array(0) : this.terminal.read(size) };
  }
  override fd_write(bytes: Uint8Array) {
    if (!(this.rights & BigInt(wasi.RIGHTS_FD_WRITE))) return { ret: wasi.ERRNO_BADF, nwritten: 0 };
    return { ret: 0, nwritten: this.terminal.write(bytes) };
  }
  override fd_seek() {
    return { ret: wasi.ERRNO_SPIPE, offset: 0n };
  }
  override fd_tell() {
    return { ret: wasi.ERRNO_SPIPE, offset: 0n };
  }
}

/** An open directory backed by SyncVfs. The preopen roots carry a prestat
 * name; directories opened beneath them don't. */
class SyncVfsDir extends Fd {
  override fd_sync() {
    return syncBacking(this.vfs);
  }
  vfs: SyncVfs;
  path: string;
  prestatName: string | null;
  constructor(
    vfs: SyncVfs,
    path: string,
    prestatName: string | null = null,
    readonly terminal?: TerminalDevice,
  ) {
    super();
    this.vfs = vfs;
    this.path = path;
    this.prestatName = prestatName;
  }
  override fd_fdstat_get() {
    return { ret: 0, fdstat: fdstat(FT_DIR(), DIR_RIGHTS) };
  }
  override fd_filestat_get() {
    return {
      ret: 0,
      filestat: vfsFilestat(this.path, this.vfs.stat(this.path) ?? { type: "dir", size: 0 }),
    };
  }
  override fd_prestat_get() {
    if (this.prestatName == null) return { ret: wasi.ERRNO_BADF, prestat: null };
    return { ret: 0, prestat: wasi.Prestat.dir(this.prestatName) };
  }
  override fd_readdir_single(cookie: bigint) {
    if (cookie === 0n) {
      return { ret: 0, dirent: new wasi.Dirent(1n, inoFor(this.path), ".", FT_DIR()) };
    }
    if (cookie === 1n) {
      return { ret: 0, dirent: new wasi.Dirent(2n, inoFor(parentOf(this.path)), "..", FT_DIR()) };
    }
    let entries;
    try {
      entries =
        this.path === "/dev"
          ? [
              ...(this.vfs.stat(this.path)?.type === "dir" ? this.vfs.list(this.path) : []).filter(
                (e) => e.name !== "tty",
              ),
              { name: "tty", type: "file" as const },
            ]
          : this.vfs.list(this.path);
    } catch (e) {
      return { ret: errnoOf(e), dirent: null };
    }
    const idx = Number(cookie - 2n);
    if (idx >= entries.length) return { ret: 0, dirent: null };
    const ent = entries[idx];
    if (!ent) return { ret: 0, dirent: null };
    const ino = inoFor(joinVfs(this.path, ent.name));
    return {
      ret: 0,
      dirent: new wasi.Dirent(
        cookie + 1n,
        ino,
        ent.name,
        this.path === "/dev" && ent.name === "tty"
          ? wasi.FILETYPE_CHARACTER_DEVICE
          : ftOf(ent.type),
      ),
    };
  }
  override path_filestat_get(_flags: number, pathStr: string) {
    const p = joinVfs(this.path, pathStr);
    if (p === "/dev/tty")
      return { ret: 0, filestat: new wasi.Filestat(inoFor(p), wasi.FILETYPE_CHARACTER_DEVICE, 0n) };
    const st = p === "/dev" ? { type: "dir" as const, size: 0 } : this.vfs.stat(p);
    if (!st) return { ret: wasi.ERRNO_NOENT, filestat: null };
    return { ret: 0, filestat: vfsFilestat(p, st) };
  }
  override path_open(
    _dirflags: number,
    pathStr: string,
    oflags: number,
    _rightsBase: bigint,
    _rightsInh: bigint,
    fdFlags: number,
  ): { ret: number; fd_obj: Fd | null } {
    const p = joinVfs(this.path, pathStr);
    const wantDir = (oflags & wasi.OFLAGS_DIRECTORY) === wasi.OFLAGS_DIRECTORY;
    const creat = (oflags & wasi.OFLAGS_CREAT) === wasi.OFLAGS_CREAT;
    const excl = (oflags & wasi.OFLAGS_EXCL) === wasi.OFLAGS_EXCL;
    const trunc = (oflags & wasi.OFLAGS_TRUNC) === wasi.OFLAGS_TRUNC;
    if (p === "/dev/tty") {
      if (!this.terminal) return { ret: wasi.ERRNO_NXIO, fd_obj: null };
      if (wantDir) return { ret: wasi.ERRNO_NOTDIR, fd_obj: null };
      if (creat && excl) return { ret: wasi.ERRNO_EXIST, fd_obj: null };
      return { ret: 0, fd_obj: new TerminalFd(this.terminal, _rightsBase) };
    }
    let st = p === "/dev" ? { type: "dir", size: 0 } : this.vfs.stat(p);
    if (st && excl) return { ret: wasi.ERRNO_EXIST, fd_obj: null };
    if (!st) {
      if (!creat) return { ret: wasi.ERRNO_NOENT, fd_obj: null };
      try {
        if (wantDir) this.vfs.mkdir(p);
        else this.vfs.write(p, 0, new Uint8Array(0));
      } catch (e) {
        return { ret: errnoOf(e), fd_obj: null };
      }
      st = this.vfs.stat(p);
      // Can't happen (we just created it) — guards the null-typed re-stat.
      if (!st) return { ret: wasi.ERRNO_IO, fd_obj: null };
    }
    if (wantDir && st.type !== "dir") return { ret: wasi.ERRNO_NOTDIR, fd_obj: null };
    if (st.type === "dir")
      return { ret: 0, fd_obj: new SyncVfsDir(this.vfs, p, null, this.terminal) };
    if (trunc) {
      try {
        this.vfs.truncate(p, 0);
      } catch (e) {
        return { ret: errnoOf(e), fd_obj: null };
      }
    }
    const append = (fdFlags & wasi.FDFLAGS_APPEND) === wasi.FDFLAGS_APPEND;
    return { ret: 0, fd_obj: new SyncVfsFile(this.vfs, p, append) };
  }
  override path_create_directory(pathStr: string) {
    try {
      this.vfs.mkdir(joinVfs(this.path, pathStr));
      return 0;
    } catch (e) {
      return errnoOf(e);
    }
  }
  override path_unlink_file(pathStr: string) {
    const p = joinVfs(this.path, pathStr);
    const st = this.vfs.stat(p);
    if (!st) return wasi.ERRNO_NOENT;
    if (st.type === "dir") return wasi.ERRNO_ISDIR;
    try {
      this.vfs.remove(p);
      return 0;
    } catch (e) {
      return errnoOf(e);
    }
  }
  override path_remove_directory(pathStr: string) {
    const p = joinVfs(this.path, pathStr);
    const st = this.vfs.stat(p);
    if (!st) return wasi.ERRNO_NOENT;
    if (st.type !== "dir") return wasi.ERRNO_NOTDIR;
    try {
      this.vfs.remove(p);
      return 0;
    } catch (e) {
      return errnoOf(e);
    }
  }
  // touch / utimes — accept silently (the VFS has no mtime model in v1).
  override path_filestat_set_times() {
    return 0;
  }
}

/**
 * Run a wasm32-wasi program synchronously over a SyncVfs.
 * @param {{
 *   module: WebAssembly.Module,
 *   argv: string[],
 *   env?: Record<string,string>,
 *   cwd?: string,
 *   syncVfs: object,
 *   stdin?: Uint8Array,
 *   stdinFd?: object,
 *   stdoutFd?: object,
 *   stdoutIsTty?: boolean,
 *   onStdout?: (b: Uint8Array) => void,
 *   onStderr?: (b: Uint8Array) => void,
 *   extraImports?: WebAssembly.Imports,
 *   onInstance?: (inst: WebAssembly.Instance) => void,
 *   onWasi?: (w: WASI) => void,
 * }} spec
 * @returns {number} exit code
 */
export function runWasi({
  module,
  argv,
  env = {},
  cwd = "/",
  syncVfs,
  stdin,
  stdinFd,
  stdoutFd,
  stdoutIsTty = true,
  onStdout,
  onStderr,
  extraImports,
  extraPreopens,
  onInstance,
  onWasi,
  terminal,
  inheritedFds,
  runCommand,
}: {
  module: WebAssembly.Module;
  argv: string[];
  env?: Record<string, string>;
  cwd?: string;
  // Loose `object` (not SyncVfs) on the seam: the untyped worker/futex callers
  // (coreutils.ts, sh-worker) annotate their backing as `object`; narrowed once
  // below.
  syncVfs: object;
  stdin?: Uint8Array;
  stdinFd?: Fd;
  stdoutFd?: Fd;
  stdoutIsTty?: boolean;
  onStdout?: (b: Uint8Array) => void;
  onStderr?: (b: Uint8Array) => void;
  extraImports?: WebAssembly.Imports;
  // Extra read-only preopens beyond "/" and cwd, each named by its ABSOLUTE
  // path so wasi-libc's longest-prefix matching routes it (e.g. "/etc" for
  // curl's CA bundle, a synchronous MemVfs local to the worker — no futex/SAB).
  extraPreopens?: Array<{ path: string; syncVfs: object }>;
  onInstance?: (inst: WebAssembly.Instance) => void;
  onWasi?: (w: WASI) => void;
  terminal?: TerminalDevice;
  inheritedFds?: Fd[];
  runCommand?: (argv: string[], env: Record<string, string>, cwd: string, fds: Fd[]) => number;
}): number {
  // PWD defaults to cwd: the vendored guests chdir(getenv("PWD")) at startup
  // (wasi-pwd-chdir.patch in vendor/coreutils + vendor/busybox) so wasi-libc's
  // emulated cwd — which a WASI host cannot set directly — matches `cwd` and
  // relative paths resolve correctly. An explicit env.PWD wins.
  const envPairs = Object.entries({ PWD: joinVfs("/", cwd), ...env }).map(([k, v]) => `${k}=${v}`);
  const vfs = syncVfs as SyncVfs;
  const fds = inheritedFds?.slice() ?? [
    stdinFd ?? new BytesStdin(stdin),
    stdoutFd ?? new SinkStdout(onStdout ?? (() => {}), stdoutIsTty),
    new SinkStdout(onStderr ?? (() => {})),
    new SyncVfsDir(vfs, "/", "/", terminal), // absolute paths
    // cwd preopen named by its ABSOLUTE path so wasi-libc's longest-prefix
    // matching routes "<cwd>/x" here and "/x" to the root preopen (naming it
    // "." made libc treat an absolute cwd as cwd-relative → "<cwd><cwd>").
    new SyncVfsDir(vfs, joinVfs("/", cwd), joinVfs("/", cwd), terminal),
  ];
  // Extra read-only preopens (e.g. curl's /etc CA bundle). Named by absolute
  // path so a longer prefix ("/etc") wins over the root preopen ("/").
  for (const pre of extraPreopens ?? []) {
    fds.push(
      new SyncVfsDir(pre.syncVfs as SyncVfs, joinVfs("/", pre.path), joinVfs("/", pre.path)),
    );
  }
  const w = new WASI(argv, envPairs, fds, { debug: false });
  // libc discovers preopens until BADF. Inherited ordinary descriptors are
  // valid fds but are not preopens; the shim's default NOTSUP breaks startup.
  const prestatGet = w.wasiImport.fd_prestat_get;
  if (!prestatGet) throw new Error("WASI shim does not provide fd_prestat_get");
  w.wasiImport.fd_prestat_get = (...args: number[]) => {
    const ret = prestatGet(...args);
    return ret === wasi.ERRNO_NOTSUP ? wasi.ERRNO_BADF : ret;
  };
  // The upstream shim leaves path_rename unsupported at its import layer.
  // Route the standard WASI syscall to the same live VFS used by other paths.
  w.wasiImport.path_rename = (
    oldFd: number,
    oldPtr: number,
    oldLen: number,
    newFd: number,
    newPtr: number,
    newLen: number,
  ) => {
    const from = oldFd < 0 ? undefined : w.fds.at(oldFd),
      to = newFd < 0 ? undefined : w.fds.at(newFd);
    if (!from || !to) return wasi.ERRNO_BADF;
    if (!(from instanceof SyncVfsDir) || !(to instanceof SyncVfsDir)) return wasi.ERRNO_NOTDIR;
    if (from.vfs !== to.vfs) return wasi.ERRNO_XDEV;
    if (!from.vfs.move) return wasi.ERRNO_NOTSUP;
    const bytes = new Uint8Array(w.inst.exports.memory.buffer);
    if (
      oldPtr < 0 ||
      newPtr < 0 ||
      oldLen < 0 ||
      newLen < 0 ||
      oldPtr + oldLen > bytes.length ||
      newPtr + newLen > bytes.length
    )
      return wasi.ERRNO_FAULT;
    const decoder = new TextDecoder();
    const oldPath = decoder.decode(bytes.subarray(oldPtr, oldPtr + oldLen));
    const newPath = decoder.decode(bytes.subarray(newPtr, newPtr + newLen));
    if (!oldPath || !newPath) return wasi.ERRNO_NOENT;
    if (oldPath.includes("\0") || newPath.includes("\0")) return wasi.ERRNO_INVAL;
    const src = joinVfs(from.path, oldPath),
      dst = joinVfs(to.path, newPath);
    if ([src, dst].some((p) => p === "/dev" || p.startsWith("/dev/"))) return wasi.ERRNO_PERM;
    try {
      from.vfs.move(src, dst);
      return 0;
    } catch (error) {
      return errnoOf(error);
    }
  };
  if (env.YORE_DEBUG_COMMANDS === "1") {
    for (const name of ["path_open", "fd_read", "fd_write", "fd_prestat_get", "fd_renumber"]) {
      const original = w.wasiImport[name];
      if (!original) throw new Error(`WASI shim does not provide ${name}`);
      w.wasiImport[name] = (...args: number[]) => {
        const result = original(...args);
        console.log("[wasi-syscall]", argv, name, args, result);
        return result;
      };
    }
  }
  onWasi?.(w);
  // Synchronous child execution is distinct from fork: each child has a new
  // WASM instance and linear memory, while open descriptors are inherited.
  const runGuestCommand = (argvPtr: number, envPtr: number, cwdPtr: number) => {
    if (!runCommand) return -wasi.ERRNO_NOSYS; // ENOSYS, never pretend fork is available
    const bytes = new Uint8Array(w.inst.exports.memory.buffer);
    const view = new DataView(bytes.buffer);
    const decoder = new TextDecoder();
    const string = (ptr: number) => {
      if (ptr < 0 || ptr >= bytes.length) throw new Error("Invalid guest string");
      const end = bytes.indexOf(0, ptr);
      if (end < 0) throw new Error("Unterminated guest string");
      return decoder.decode(bytes.subarray(ptr, end));
    };
    const vector = (ptr: number) => {
      const values: string[] = [];
      while (ptr >= 0 && ptr + 4 <= bytes.length) {
        const item = view.getUint32(ptr, true);
        if (!item) return values;
        values.push(string(item));
        ptr += 4;
      }
      throw new Error("Invalid guest vector");
    };
    let args, environment, directory;
    try {
      args = vector(argvPtr);
      environment = Object.fromEntries(
        vector(envPtr).map((entry) => {
          const eq = entry.indexOf("=");
          return [entry.slice(0, eq), entry.slice(eq + 1)];
        }),
      );
      directory = string(cwdPtr);
    } catch {
      return -wasi.ERRNO_FAULT;
    } // EFAULT
    return runCommand(args, environment, directory, w.fds.slice());
  };
  // Return the NUL-terminated path of an open directory for libc's fchdir.
  // Like other current VFS descriptors, this is path-backed, not an inode
  // handle that survives renaming/removing the open directory.
  const directoryPath = (fd: number, ptr: number, size: number) => {
    const directory = fd < 0 ? undefined : w.fds.at(fd);
    if (!directory) return -wasi.ERRNO_BADF;
    if (!(directory instanceof SyncVfsDir)) return -wasi.ERRNO_NOTDIR;
    const bytes = new Uint8Array(w.inst.exports.memory.buffer);
    if (ptr < 0 || size < 0 || ptr + size > bytes.length) return -wasi.ERRNO_FAULT;
    const path = new TextEncoder().encode(directory.path);
    if (size <= path.length) return -wasi.ERRNO_RANGE;
    bytes.set(path, ptr);
    bytes[ptr + path.length] = 0;
    return path.length;
  };
  const imports = {
    ...extraImports,
    wasi_snapshot_preview1: w.wasiImport,
    yore: {
      run_command: runGuestCommand,
      fd_path: directoryPath,
      sync: () => syncBacking(syncVfs as SyncVfs),
      fd_replace: (fd: number, ptr: number, size: number) => {
        if (!w.fds[fd]) return wasi.ERRNO_BADF;
        const bytes = new Uint8Array(w.inst.exports.memory.buffer);
        if (ptr < 0 || size < 0 || ptr + size > bytes.length) return wasi.ERRNO_FAULT;
        if (size > 64 * 1024 * 1024) return wasi.ERRNO_FBIG;
        // Preserve pipe semantics: archive readers must not seek back into
        // decoded bytes using offsets from the original compressed container.
        const decoded = new BytesStdin(bytes.slice(ptr, ptr + size));
        w.fds[fd].fd_close();
        w.fds[fd] = decoded;
        return 0;
      },
      ...extraImports?.yore,
    },
  };
  const inst = new WebAssembly.Instance(module, imports);
  onInstance?.(inst);
  // WASI.start() runs _start and RETURNS the exit code (0 on normal return,
  // the proc_exit code otherwise); it re-throws only genuine wasm traps.
  // WebAssembly.Instance.exports is the opaque Exports type; the shim wants
  // the narrowed { memory, _start } shape, which any wasm32-wasi command has.
  return w.start(
    inst as unknown as { exports: { memory: WebAssembly.Memory; _start: () => unknown } },
  );
}

export { joinVfs };
