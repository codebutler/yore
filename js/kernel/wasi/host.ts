// js/kernel/wasi/host.js — the WASI host (§13.3 of docs/terminal.md). Runs a
// wasm32-wasi program (the real uutils coreutils) on the @bjorn3 shim with a
// filesystem backed LIVE by a SyncVfs — every path_open / fd_read / fd_readdir
// calls straight into the SyncVfs (no prefetch, no snapshot). The process's
// stdio Streams become WASI fds 0/1/2.
//
// `runWasi` is SYNCHRONOUS: it codes against the synchronous SyncVfs interface,
// so it runs as-is on any thread given a synchronous backing (MemVfs in tests).
// In production it runs inside a Worker where the SyncVfs is the futex client
// (js/kernel/wasi/futex.js) blocking on Atomics.wait while the main thread
// services the async VFS — same code, different backing (route B). That worker
// wrapper + blocking-stdin is the next step; this module is the reusable core,
// fully `bun test`-able by running REAL coreutils over a MemVfs.

import { WASI, Fd, wasi } from "../../../vendor/wasi/wasi.mjs";

// ── helpers ──────────────────────────────────────────────────────────────

/** VfsError code → WASI errno (falls back to EIO). */
function errnoOf(code: any) {
  const e = wasi[`ERRNO_${String(code).replace(/^E/, "")}`];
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

const parentOf = (path: any) => joinVfs(path, "..");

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

// ── fds ──────────────────────────────────────────────────────────────────

/** stdin fed from a fixed byte buffer (the process's stdin drained up-front;
 * the worker path will block on the futex instead). Exported for the
 * cb.here_fd heredoc bridge (#182): the sh-worker inserts one of these into
 * the live WASI fd table so ash can dup2 a heredoc body onto fd 0. */
export class BytesStdin extends Fd {
  constructor(bytes: Uint8Array<ArrayBufferLike>) {
    super();
    this.data = bytes ?? new Uint8Array(0);
    this.pos = 0;
  }
  fd_fdstat_get() {
    return { ret: 0, fdstat: new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0) };
  }
  fd_read(size: any) {
    const slice = this.data.slice(this.pos, this.pos + size);
    this.pos += slice.length;
    return { ret: 0, data: slice };
  }
}

/** stdin that blocks on a synchronous reader (the futex `readStdin` in the
 * worker) — `read(size)` returns up to `size` bytes, or empty at EOF. */
export class BlockingStdin extends Fd {
  constructor(read: any) {
    super();
    this.read = read;
  }
  fd_fdstat_get() {
    return { ret: 0, fdstat: new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0) };
  }
  fd_read(size: any) {
    return { ret: 0, data: this.read(size) };
  }
}

/** stdout that BLOCKS on a synchronous writer (the futex `writeStdout` in the
 * worker) — the servicer end controls when the write completes, which gives
 * fork children real backpressure AND makes them suspendable at their next
 * write (^Z via deferred service, #180). */
export class BlockingStdout extends Fd {
  constructor(write: any, tty = true) {
    super();
    this.write = write;
    this.filetype = tty ? wasi.FILETYPE_CHARACTER_DEVICE : wasi.FILETYPE_UNKNOWN;
  }
  fd_fdstat_get() {
    const f = new wasi.Fdstat(this.filetype, 0);
    f.fs_rights_base = BigInt(wasi.RIGHTS_FD_WRITE);
    return { ret: 0, fdstat: f };
  }
  fd_filestat_get() {
    return { ret: 0, filestat: new wasi.Filestat(0n, this.filetype, 0n) };
  }
  fd_write(data: string | any[]) {
    return { ret: 0, nwritten: this.write(data.slice()) };
  }
}

/** stdout/stderr — each fd_write hands a (copied) chunk to a sink callback,
 * which pushes it onto the process's Stream. Non-blocking. `tty: false`
 * reports FILETYPE_UNKNOWN so isatty(1) is false for pipeline/capture stages
 * (#182 item 5 — `ls | grep` sees a pipe and lists one-per-line). */
class SinkStdout extends Fd {
  constructor(onWrite: { (b: Uint8Array): void; (b: Uint8Array): void; }, tty = true) {
    super();
    this.onWrite = onWrite;
    this.filetype = tty ? wasi.FILETYPE_CHARACTER_DEVICE : wasi.FILETYPE_UNKNOWN;
  }
  fd_fdstat_get() {
    const f = new wasi.Fdstat(this.filetype, 0);
    f.fs_rights_base = BigInt(wasi.RIGHTS_FD_WRITE);
    return { ret: 0, fdstat: f };
  }
  fd_filestat_get() {
    return { ret: 0, filestat: new wasi.Filestat(0n, this.filetype, 0n) };
  }
  fd_write(data: { slice: () => any; byteLength: any; }) {
    this.onWrite(data.slice());
    return { ret: 0, nwritten: data.byteLength };
  }
}

/** An open regular file backed by SyncVfs range read/write. */
class SyncVfsFile extends Fd {
  constructor(vfs: { stat: (arg0: any) => { (): any; new(): any; size: any; }; }, path: string, append: boolean) {
    super();
    this.vfs = vfs;
    this.path = path;
    this.pos = 0n;
    if (append) this.pos = BigInt(vfs.stat(path)?.size ?? 0);
  }
  _size() {
    return BigInt(this.vfs.stat(this.path)?.size ?? 0);
  }
  fd_fdstat_get() {
    return { ret: 0, fdstat: new wasi.Fdstat(FT_REG(), 0) };
  }
  fd_filestat_get() {
    return { ret: 0, filestat: new wasi.Filestat(inoFor(this.path), FT_REG(), this._size()) };
  }
  fd_read(size: any) {
    try {
      const data = this.vfs.read(this.path, Number(this.pos), size);
      this.pos += BigInt(data.length);
      return { ret: 0, data };
    } catch (e) {
      return { ret: errnoOf(e.code), data: new Uint8Array(0) };
    }
  }
  fd_pread(size: any, offset: any) {
    try {
      return { ret: 0, data: this.vfs.read(this.path, Number(offset), size) };
    } catch (e) {
      return { ret: errnoOf(e.code), data: new Uint8Array(0) };
    }
  }
  fd_write(data: any) {
    try {
      const n = this.vfs.write(this.path, Number(this.pos), data);
      this.pos += BigInt(n);
      return { ret: 0, nwritten: n };
    } catch (e) {
      return { ret: errnoOf(e.code), nwritten: 0 };
    }
  }
  fd_pwrite(data: any, offset: any) {
    try {
      const n = this.vfs.write(this.path, Number(offset), data);
      return { ret: 0, nwritten: n };
    } catch (e) {
      return { ret: errnoOf(e.code), nwritten: 0 };
    }
  }
  fd_seek(offset: string | number, whence: number) {
    let p;
    if (whence === wasi.WHENCE_SET) p = offset;
    else if (whence === wasi.WHENCE_CUR) p = this.pos + offset;
    else if (whence === wasi.WHENCE_END) p = this._size() + offset;
    else return { ret: wasi.ERRNO_INVAL, offset: 0n };
    if (p < 0n) return { ret: wasi.ERRNO_INVAL, offset: 0n };
    this.pos = p;
    return { ret: 0, offset: p };
  }
  fd_tell() {
    return { ret: 0, offset: this.pos };
  }
  fd_filestat_set_size(size: any) {
    try {
      this.vfs.truncate(this.path, Number(size));
      return 0;
    } catch (e) {
      return errnoOf(e.code);
    }
  }
  fd_allocate(offset: any, len: any) {
    const need = Number(offset + len);
    try {
      if (Number(this._size()) < need) this.vfs.truncate(this.path, need);
      return 0;
    } catch (e) {
      return errnoOf(e.code);
    }
  }
}

/** An open directory backed by SyncVfs. The preopen roots carry a prestat
 * name; directories opened beneath them don't. */
class SyncVfsDir extends Fd {
  constructor(vfs: object, path: string, prestatName = null) {
    super();
    this.vfs = vfs;
    this.path = path;
    this.prestatName = prestatName;
  }
  fd_fdstat_get() {
    return { ret: 0, fdstat: new wasi.Fdstat(FT_DIR(), 0) };
  }
  fd_filestat_get() {
    return { ret: 0, filestat: new wasi.Filestat(inoFor(this.path), FT_DIR(), 0n) };
  }
  fd_prestat_get() {
    if (this.prestatName == null) return { ret: wasi.ERRNO_NOTSUP, prestat: null };
    return { ret: 0, prestat: wasi.Prestat.dir(this.prestatName) };
  }
  fd_readdir_single(cookie: number | bigint) {
    if (cookie === 0n) {
      return { ret: 0, dirent: new wasi.Dirent(1n, inoFor(this.path), ".", FT_DIR()) };
    }
    if (cookie === 1n) {
      return { ret: 0, dirent: new wasi.Dirent(2n, inoFor(parentOf(this.path)), "..", FT_DIR()) };
    }
    let entries;
    try {
      entries = this.vfs.list(this.path);
    } catch (e) {
      return { ret: errnoOf(e.code), dirent: null };
    }
    const idx = Number(cookie - 2n);
    if (idx >= entries.length) return { ret: 0, dirent: null };
    const ent = entries[idx];
    const ino = inoFor(joinVfs(this.path, ent.name));
    return { ret: 0, dirent: new wasi.Dirent(cookie + 1n, ino, ent.name, ftOf(ent.type)) };
  }
  path_filestat_get(_flags: any, pathStr: any) {
    const p = joinVfs(this.path, pathStr);
    const st = this.vfs.stat(p);
    if (!st) return { ret: wasi.ERRNO_NOENT, filestat: null };
    return { ret: 0, filestat: new wasi.Filestat(inoFor(p), ftOf(st.type), BigInt(st.size || 0)) };
  }
  path_open(_dirflags: any, pathStr: any, oflags: number, _rightsBase: any, _rightsInh: any, fdFlags: number) {
    const p = joinVfs(this.path, pathStr);
    const wantDir = (oflags & wasi.OFLAGS_DIRECTORY) === wasi.OFLAGS_DIRECTORY;
    const creat = (oflags & wasi.OFLAGS_CREAT) === wasi.OFLAGS_CREAT;
    const excl = (oflags & wasi.OFLAGS_EXCL) === wasi.OFLAGS_EXCL;
    const trunc = (oflags & wasi.OFLAGS_TRUNC) === wasi.OFLAGS_TRUNC;
    let st = this.vfs.stat(p);
    if (st && excl) return { ret: wasi.ERRNO_EXIST, fd_obj: null };
    if (!st) {
      if (!creat) return { ret: wasi.ERRNO_NOENT, fd_obj: null };
      try {
        if (wantDir) this.vfs.mkdir(p);
        else this.vfs.write(p, 0, new Uint8Array(0));
      } catch (e) {
        return { ret: errnoOf(e.code), fd_obj: null };
      }
      st = this.vfs.stat(p);
    }
    if (wantDir && st.type !== "dir") return { ret: wasi.ERRNO_NOTDIR, fd_obj: null };
    if (st.type === "dir") return { ret: 0, fd_obj: new SyncVfsDir(this.vfs, p) };
    if (trunc) {
      try {
        this.vfs.truncate(p, 0);
      } catch (e) {
        return { ret: errnoOf(e.code), fd_obj: null };
      }
    }
    const append = (fdFlags & wasi.FDFLAGS_APPEND) === wasi.FDFLAGS_APPEND;
    return { ret: 0, fd_obj: new SyncVfsFile(this.vfs, p, append) };
  }
  path_create_directory(pathStr: any) {
    try {
      this.vfs.mkdir(joinVfs(this.path, pathStr));
      return 0;
    } catch (e) {
      return errnoOf(e.code);
    }
  }
  path_unlink_file(pathStr: any) {
    const p = joinVfs(this.path, pathStr);
    const st = this.vfs.stat(p);
    if (!st) return wasi.ERRNO_NOENT;
    if (st.type === "dir") return wasi.ERRNO_ISDIR;
    try {
      this.vfs.remove(p);
      return 0;
    } catch (e) {
      return errnoOf(e.code);
    }
  }
  path_remove_directory(pathStr: any) {
    const p = joinVfs(this.path, pathStr);
    const st = this.vfs.stat(p);
    if (!st) return wasi.ERRNO_NOENT;
    if (st.type !== "dir") return wasi.ERRNO_NOTDIR;
    try {
      this.vfs.remove(p);
      return 0;
    } catch (e) {
      return errnoOf(e.code);
    }
  }
  // touch / utimes — accept silently (the VFS has no mtime model in v1).
  path_filestat_set_times() {
    return 0;
  }
  // NB: the @bjorn3 shim doesn't route the `path_rename` syscall to Fds at all
  // (it returns ENOTSUP at the import layer), so `mv` (which only falls back to
  // copy+unlink on EXDEV, not ENOTSUP) doesn't work over this FS in v1 — use
  // `cp` + `rm`. Overriding path_rename here would be dead code.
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
 *   extraImports?: Record<string, Record<string, Function>>,
 *   onInstance?: (inst: WebAssembly.Instance) => void,
 *   onWasi?: (w: object) => void,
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
  onInstance,
  onWasi,
}: {
        module: WebAssembly.Module;
        argv: string[];
        env?: Record<string, string>;
        cwd?: string;
        syncVfs: object;
        stdin?: Uint8Array;
        stdinFd?: object;
        stdoutFd?: object;
        stdoutIsTty?: boolean;
        onStdout?: (b: Uint8Array) => void;
        onStderr?: (b: Uint8Array) => void;
        extraImports?: Record<string, Record<string, Function>>;
        onInstance?: (inst: WebAssembly.Instance) => void;
        onWasi?: (w: object) => void;
    }): number {
  // PWD defaults to cwd: the vendored guests chdir(getenv("PWD")) at startup
  // (wasi-pwd-chdir.patch in vendor/coreutils + vendor/busybox) so wasi-libc's
  // emulated cwd — which a WASI host cannot set directly — matches `cwd` and
  // relative paths resolve correctly. An explicit env.PWD wins.
  const envPairs = Object.entries({ PWD: joinVfs("/", cwd), ...env }).map(([k, v]) => `${k}=${v}`);
  const fds = [
    stdinFd ?? new BytesStdin(stdin),
    stdoutFd ?? new SinkStdout(onStdout ?? (() => {}), stdoutIsTty),
    new SinkStdout(onStderr ?? (() => {})),
    new SyncVfsDir(syncVfs, "/", "/"), // absolute paths
    // cwd preopen named by its ABSOLUTE path so wasi-libc's longest-prefix
    // matching routes "/Home/x" here and "/x" to the root preopen (naming it
    // "." made libc treat absolute "/Home" as cwd-relative → "/Home/Home").
    new SyncVfsDir(syncVfs, joinVfs("/", cwd), joinVfs("/", cwd)),
  ];
  const w = new WASI(argv, envPairs, fds, { debug: false });
  onWasi?.(w);
  const imports = { wasi_snapshot_preview1: w.wasiImport, ...extraImports };
  const inst = new WebAssembly.Instance(module, imports);
  onInstance?.(inst);
  // WASI.start() runs _start and RETURNS the exit code (0 on normal return,
  // the proc_exit code otherwise); it re-throws only genuine wasm traps.
  // WebAssembly.Instance.exports is the opaque Exports type; the shim wants
  // the narrowed { memory, _start } shape, which any wasm32-wasi command has.
  return w.start(/** @type {any} */ (inst));
}

export { joinVfs };
