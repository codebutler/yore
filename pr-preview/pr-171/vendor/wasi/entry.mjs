// @bjorn3/browser_wasi_shim — a pure-JS WASI preview1 runtime with an
// in-memory, synchronous virtual filesystem. It runs any wasm32-wasi CLI
// binary in-browser: instantiate the module against `wasi.wasiImport`, set
// argv/env + an fd table (stdin/stdout/stderr + preopen dirs), call
// `wasi.start(inst)`, and read results back out of the virtual FS.
//
// This is the "POSIX compatibility layer" the terminal's kernel/WASI host
// (js/kernel/wasi/) and the Flite voice (js/apps/butler/voices/flite.js)
// both run on. It lives in its own subvendor — *just the shim, no wasm* —
// so the terminal can depend on it without pulling in flite's 21MB
// flite.wasm. The FS is "hook-first": File/Directory/Fd are plain JS
// objects you subclass, so the embedding app supplies the filesystem (our
// VFS-backed SyncVfs adapter does exactly that). MIT / Apache-2.0.
export {
  WASI,
  WASIProcExit,
  Fd,
  Inode,
  File,
  Directory,
  OpenFile,
  OpenDirectory,
  PreopenDirectory,
  ConsoleStdout,
} from "@bjorn3/browser_wasi_shim";

// The wasi_defs namespace (Filestat, Dirent, Fdstat, Prestat, ERRNO_*,
// FILETYPE_*, OFLAGS_*, WHENCE_*, FDFLAGS_*, RIGHTS_*) — needed to subclass
// `Fd` for the kernel's live VFS-backed filesystem (js/kernel/wasi/host.js).
export { wasi } from "@bjorn3/browser_wasi_shim";

