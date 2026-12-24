import { promiseFrom } from "../../../../std/promise.ts";
// SyncVfs — the synchronous filesystem interface the WASI host codes against
// (§13.2 of docs/terminal.md). The @bjorn3/browser_wasi_shim FS is sync
// (fd_read/path_open return immediately), but the real VFS is async — so the
// host never touches the VFS directly. It targets THIS interface, and we
// supply two backings:
//   • MemVfs (here)        — a synchronous in-memory tree, for tests and as a
//                            same-thread backing.
//   • the futex bridge     — futex.js: a SyncVfs whose calls block on
//     (SyncVfsClient)        Atomics.wait in a worker while the main thread
//                            services the async VFS (route B, §13.5).
// Both satisfy the same shape, so the host and its tests are backing-agnostic.
//
// The interface is intentionally *range-capable* (read/write take an offset +
// length) so every transfer is bounded — the WASI Fd layer maps fd_read /
// fd_write straight onto ranges, and the futex bridge never has to chunk a
// whole-file payload through the SAB.
//
// Pure, browser-free — `bun test`-friendly.

import { YoreError } from "../../../../std/errors.ts";
//
// interface SyncVfs {
//   stat(path): { type: 'file'|'dir', size: number } | null
//   list(path): Array<{ name: string, type: 'file'|'dir' }>
//   read(path, offset, length): Uint8Array     // ≤ length bytes; throws ENOENT/EISDIR
//   write(path, offset, bytes): number          // bytes written; creates the file if absent
//   truncate(path, size): void
//   mkdir(path): void
//   remove(path): void                          // unlink file / rmdir empty dir
// }

/** errno code → POSIX number (the subset we surface across the futex wire). */
export const ERRNO = {
  ENXIO: 6,
  EPERM: 1,
  ENOENT: 2,
  EIO: 5,
  EBADF: 9,
  ENOMEM: 12,
  EACCES: 13,
  EEXIST: 17,
  EXDEV: 18, // cross-device link — a guest move across two sync-VFS mounts (#660)
  ENOTDIR: 20,
  EISDIR: 21,
  EINVAL: 22,
  EROFS: 30,
  ENOSYS: 38,
  ENOTEMPTY: 39,
  EMSGSIZE: 90,
};

/** number → code, for decoding a wire status back into a VfsError. */
export const ERRNO_NAME = Object.fromEntries(Object.entries(ERRNO).map(([k, v]) => [v, k]));

function errnoNumber(code: string): number {
  const numbers: Readonly<Partial<Record<string, number>>> = ERRNO;
  return numbers[code] ?? ERRNO.EIO;
}

/** The synchronous filesystem interface (see the module comment) — satisfied
 * by MemVfs here and by the futex bridge's SyncVfsClient (futex.js). */
export interface SyncVfs {
  stat(path: string): { type: "file" | "dir"; size: number; modifiedAt?: number } | null;
  list(path: string): Array<{ name: string; type: "file" | "dir" }>;
  read(path: string, offset: number, length: number): Uint8Array;
  write(path: string, offset: number, bytes: Uint8Array): number;
  truncate(path: string, size: number): void;
  mkdir(path: string): void;
  remove(path: string): void;
  move?(src: string, dst: string): void;
  sync?(): void;
  /** Moves an item to the Trash, a folder with all that is in it. */
  throwAway?(path: string): void;
}

/** The same operations when serviced by the host across a blocking worker bridge. */
export type VfsService = {
  [K in keyof SyncVfs]: (
    ...args: Parameters<NonNullable<SyncVfs[K]>>
  ) => ReturnType<NonNullable<SyncVfs[K]>> | Promise<ReturnType<NonNullable<SyncVfs[K]>>>;
};

/** A filesystem error carrying a POSIX-style `.code` (e.g. 'ENOENT'). */
export class VfsError extends YoreError<keyof typeof ERRNO> {
  errno: number;
  path?: string;
  constructor(code: keyof typeof ERRNO, path?: string) {
    super(path ? `VFS operation failed for ${path}` : "VFS operation failed", code);
    this.name = "VfsError";
    this.errno = errnoNumber(code);
    if (path) this.path = path;
  }
}

/** Normalize to an absolute, slash-collapsed path with no trailing slash
 * (root stays "/"). Resolves "." and ".." segments. */
export function normPath(path: string) {
  if (typeof path !== "string" || path.length === 0) return "/";
  const abs = path.startsWith("/") ? path : "/" + path;
  const out = [];
  for (const seg of abs.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return "/" + out.join("/");
}

/** Split a path into [parentPath, baseName]. */
export function splitPath(path: string): [string, string] {
  const p = normPath(path);
  if (p === "/") return ["/", ""];
  const i = p.lastIndexOf("/");
  return [i === 0 ? "/" : p.slice(0, i), p.slice(i + 1)];
}

/**
 * MemVfs — a synchronous in-memory SyncVfs. Files are Uint8Arrays; the tree is
 * a flat Map keyed by normalized path. Root "/" always exists. Used directly
 * by tests and as the async backing (via a trivial promise wrapper) the futex
 * servicer services.
 */
type MemNode = { type: "file"; data: Uint8Array } | { type: "dir" };
/** Seed-tree spec for MemVfs.from: string/Uint8Array = file; nested object =
 * directory. */
export type MemTree = { [name: string]: string | Uint8Array | MemTree };

export class MemVfs {
  // Writes are already committed to this in-memory backing when they return.
  sync() {}
  _nodes: Map<string, MemNode>;

  constructor() {
    this._nodes = new Map([["/", { type: "dir" }]]);
  }

  /** Convenience: seed a tree from a plain object. Values: string/Uint8Array =
   * file; nested object = directory. */
  static from(tree: MemTree) {
    const fs = new MemVfs();
    const walk = (base: string, obj: MemTree) => {
      for (const [name, val] of Object.entries(obj)) {
        const path = normPath(base + "/" + name);
        if (val && typeof val === "object" && !(val instanceof Uint8Array)) {
          fs.mkdir(path);
          walk(path, val);
        } else {
          const bytes = typeof val === "string" ? new TextEncoder().encode(val) : val;
          fs._nodes.set(path, { type: "file", data: new Uint8Array(bytes) });
        }
      }
    };
    walk("/", tree);
    return fs;
  }

  _node(path: string) {
    return this._nodes.get(normPath(path)) ?? null;
  }

  _requireParentDir(path: string) {
    const [parent] = splitPath(path);
    const node = this._nodes.get(parent);
    if (!node) throw new VfsError("ENOENT", parent);
    if (node.type !== "dir") throw new VfsError("ENOTDIR", parent);
  }

  stat(path: string) {
    const n = this._node(path);
    if (!n) return null;
    return { type: n.type, size: n.type === "file" ? n.data.length : 0 };
  }

  list(path: string) {
    const p = normPath(path);
    const node = this._nodes.get(p);
    if (!node) throw new VfsError("ENOENT", p);
    if (node.type !== "dir") throw new VfsError("ENOTDIR", p);
    const prefix = p === "/" ? "/" : p + "/";
    const out = [];
    for (const [key, n] of this._nodes) {
      if (key === p || !key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      if (rest.includes("/")) continue; // only immediate children
      out.push({ name: rest, type: n.type });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  read(path: string, offset = 0, length = Infinity) {
    const n = this._node(path);
    if (!n) throw new VfsError("ENOENT", path);
    if (n.type === "dir") throw new VfsError("EISDIR", path);
    const start = Math.max(0, offset | 0);
    const end = length === Infinity ? n.data.length : Math.min(n.data.length, start + (length | 0));
    return n.data.slice(start, Math.max(start, end));
  }

  write(path: string, offset: number, bytes: Uint8Array) {
    const p = normPath(path);
    let n = this._nodes.get(p);
    if (n && n.type === "dir") throw new VfsError("EISDIR", p);
    if (!n) {
      this._requireParentDir(p);
      n = { type: "file", data: new Uint8Array(0) };
      this._nodes.set(p, n);
    }
    const start = Math.max(0, offset | 0);
    const end = start + bytes.length;
    if (end > n.data.length) {
      const grown = new Uint8Array(end);
      grown.set(n.data);
      n.data = grown;
    }
    n.data.set(bytes, start);
    return bytes.length;
  }

  truncate(path: string, size: number) {
    const n = this._node(path);
    if (!n) throw new VfsError("ENOENT", path);
    if (n.type === "dir") throw new VfsError("EISDIR", path);
    const next = new Uint8Array(Math.max(0, size | 0));
    next.set(n.data.subarray(0, next.length));
    n.data = next;
  }

  mkdir(path: string) {
    const p = normPath(path);
    if (this._nodes.has(p)) throw new VfsError("EEXIST", p);
    this._requireParentDir(p);
    this._nodes.set(p, { type: "dir" });
  }

  move(src: string, dst: string) {
    src = normPath(src);
    dst = normPath(dst);
    const node = this._nodes.get(src);
    if (!node) throw new VfsError("ENOENT", src);
    this._requireParentDir(dst);
    if (src === dst) return;
    if (src === "/" || dst === "/" || dst.startsWith(src + "/")) throw new VfsError("EINVAL", dst);
    const target = this._nodes.get(dst);
    if (target) {
      if (node.type === "dir" && target.type !== "dir") throw new VfsError("ENOTDIR", dst);
      if (node.type !== "dir" && target.type === "dir") throw new VfsError("EISDIR", dst);
      if (target.type === "dir" && this.list(dst).length) throw new VfsError("ENOTEMPTY", dst);
    }
    const entries = [...this._nodes].filter(([key]) => key === src || key.startsWith(src + "/"));
    for (const [key] of entries) this._nodes.delete(key);
    for (const [key, value] of entries) this._nodes.set(dst + key.slice(src.length), value);
  }

  remove(path: string) {
    const p = normPath(path);
    const n = this._nodes.get(p);
    if (!n) throw new VfsError("ENOENT", p);
    if (n.type === "dir") {
      const prefix = p + "/";
      for (const key of this._nodes.keys()) {
        if (key.startsWith(prefix)) throw new VfsError("ENOTEMPTY", p);
      }
    }
    this._nodes.delete(p);
  }
}

/** Wrap a synchronous SyncVfs so every method returns a Promise — the shape
 * the futex servicer awaits. (The real bridge services the actual async VFS;
 * this lets tests drive the servicer over a MemVfs.) */
export function toAsyncVfs(sync: SyncVfs) {
  const wrap =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A) =>
      promiseFrom(() => fn(...args));
  return {
    stat: wrap(sync.stat.bind(sync)),
    list: wrap(sync.list.bind(sync)),
    read: wrap(sync.read.bind(sync)),
    write: wrap(sync.write.bind(sync)),
    truncate: wrap(sync.truncate.bind(sync)),
    mkdir: wrap(sync.mkdir.bind(sync)),
    remove: wrap(sync.remove.bind(sync)),
    ...(sync.move ? { move: wrap(sync.move.bind(sync)) } : {}),
    ...(sync.sync ? { sync: wrap(sync.sync.bind(sync)) } : {}),
  };
}
