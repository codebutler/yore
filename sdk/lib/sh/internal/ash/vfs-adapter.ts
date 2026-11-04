// sdk/lib/sh/internal/ash/vfs-adapter.js — bridge the desktop VFS (js/vfs, async,
// IDB-backed, typed records) to the two shapes the terminal engine needs:
//   • `sync`     — the async SyncVfs (stat/list/read(range)/write(range)/
//                  truncate/mkdir/remove) the WASI servicer fulfils for the
//                  coreutils worker (sdk/system/kernel/futex.js).
//   • `execHook` — exec.js's whole-file vfs hook (read/write/append/list/stat)
//                  for `>`/`>>`/`<` redirection + glob listing.
//
// The VFS isn't a raw byte store — it's typed records — so bytes from coreutils
// are written as a `file` record (a Blob), and reads go through vfs.readBlob
// (which abstracts file:/blob:/body: backings). Range writes read-modify-write
// the record using Blob slices, preserving untouched bytes without copying the
// entire file into a JavaScript buffer for every small read/write.

import { YoreError } from "../../../../std/errors.ts";
import type * as VfsModule from "../../../../system/files.ts";

const TYPE_DIR = "dir";
const TYPE_FILE = "file";

// Minimal devfs view (#182 item 2): the desktop VFS has no /dev mount, but
// shell idiom leans hard on /dev/null (`2>/dev/null`, `< /dev/null`). Model
// it here — reads are EOF, writes/truncates succeed and vanish — so every
// consumer (WASI applets, redirect flushes, the JS shell's exec hook) gets
// it without each special-casing the path.
const DEV_DIR = "/dev";
const DEV_NULL = "/dev/null";

/** @param {typeof VfsModule} vfs the js/vfs module */
export function createVfsAdapter(vfs: typeof VfsModule) {
  const pendingWrites = new Set<Promise<unknown>>();
  async function track<T>(operation: () => Promise<T>): Promise<T> {
    const pending = operation();
    pendingWrites.add(pending);
    try {
      return await pending;
    } finally {
      pendingWrites.delete(pending);
    }
  }
  async function readWhole(path: string) {
    const blob = await vfs.readBlob(path);
    return new Uint8Array(await blob.arrayBuffer());
  }
  async function readBlobOrEmpty(path: string) {
    return (await vfs.stat(path)) ? vfs.readBlob(path) : new Blob([]);
  }
  async function writeBlob(path: string, blob: Blob) {
    if (typeof vfs.isWritablePath === "function" && !vfs.isWritablePath(path)) {
      throw new YoreError(`Read-only path: ${path}`, "EROFS");
    }
    await track(() =>
      vfs.write(path, {
        type: TYPE_FILE,
        blob,
        mime: "application/octet-stream",
        size: blob.size,
      }),
    );
    return blob.size;
  }
  const writeWhole = (path: string, bytes: Uint8Array) =>
    writeBlob(path, new Blob([bytes as BlobPart]));

  // Seeded `file:`-backed records and inline `body:` notes carry no `size`,
  // yet POSIX stat must report one (`ls -l`, and `file` says "empty" for 0).
  // Learn it from the bytes once per record version: the WASI host stats on
  // every seek and filestat, so an uncached read would fetch each time.
  const resolvedSizes = new Map<string, number>();
  async function sizeOf(path: string, r: { id?: string; modifiedAt?: number; size?: number }) {
    if (typeof r.size === "number") return r.size;
    const key = `${r.id ?? path}:${r.modifiedAt ?? ""}`;
    let size = resolvedSizes.get(key);
    if (size === undefined) {
      size = (await vfs.readBlob(path)).size;
      resolvedSizes.set(key, size);
    }
    return size;
  }

  const stat = async (path: string) => {
    if (path === DEV_NULL) return { type: TYPE_FILE, size: 0 };
    if (path === DEV_DIR) return { type: TYPE_DIR, size: 0 };
    const r = await vfs.stat(path);
    if (!r) return null;
    const isDir = r.type === "folder";
    return {
      type: isDir ? TYPE_DIR : TYPE_FILE,
      size: isDir ? (r.size ?? 0) : await sizeOf(path, r),
      modifiedAt: r.modifiedAt,
    };
  };

  const list = async (path: string) => {
    if (path === DEV_DIR) return [{ name: "null", type: TYPE_FILE }];
    const entries = await vfs.list(path);
    return entries.map((e) => ({
      name: e.name,
      type: e.type === "folder" ? TYPE_DIR : TYPE_FILE,
    }));
  };

  const sync = {
    stat,
    list,
    async read(path: string, offset = 0, length = Infinity) {
      if (path === DEV_NULL) return new Uint8Array(0);
      const blob = await vfs.readBlob(path);
      const start = Math.max(0, offset);
      const end = length === Infinity ? blob.size : start + length;
      return new Uint8Array(await blob.slice(start, end).arrayBuffer());
    },
    async write(path: string, offset: number, bytes: Uint8Array) {
      if (path === DEV_NULL) return bytes.length;
      const cur = await readBlobOrEmpty(path);
      const end = offset + bytes.length;
      await writeBlob(
        path,
        new Blob([
          cur.slice(0, offset),
          new Uint8Array(Math.max(0, offset - cur.size)),
          bytes as BlobPart,
          cur.slice(end),
        ]),
      );
      return bytes.length;
    },
    async truncate(path: string, size: number) {
      if (path === DEV_NULL) return;
      const cur = await readBlobOrEmpty(path);
      await writeBlob(
        path,
        new Blob([cur.slice(0, size), new Uint8Array(Math.max(0, size - cur.size))]),
      );
    },
    async mkdir(path: string) {
      if (typeof vfs.isWritablePath === "function" && !vfs.isWritablePath(path)) {
        throw new YoreError(`Read-only path: ${path}`, "EROFS");
      }
      // vfs/index.ts's inferred mkdir signature requires its (runtime-optional)
      // opts arg — retype locally until that module's conversion lands.
      await (vfs.mkdir as unknown as (p: string) => Promise<unknown>)(path);
    },
    async move(src: string, dst: string) {
      const source = await stat(src);
      if (!source) throw new YoreError(`Missing source: ${src}`, "ENOENT");
      if (src === dst) return;
      if (src === "/" || dst === "/" || dst.startsWith(src + "/"))
        throw new YoreError("Invalid rename destination", "EINVAL");
      if (
        src === DEV_DIR ||
        src.startsWith(DEV_DIR + "/") ||
        dst === DEV_DIR ||
        dst.startsWith(DEV_DIR + "/")
      )
        throw new YoreError("Cannot rename a device", "EPERM");
      const parent = dst.slice(0, dst.lastIndexOf("/")) || "/";
      const parentStat = await stat(parent);
      if (!parentStat) throw new YoreError(`Missing parent: ${parent}`, "ENOENT");
      if (parentStat.type !== TYPE_DIR)
        throw new YoreError(`Not a directory: ${parent}`, "ENOTDIR");
      const target = await stat(dst);
      if (target) {
        if (source.type === TYPE_DIR && target.type !== TYPE_DIR)
          throw new YoreError("Not a directory", "ENOTDIR");
        if (source.type !== TYPE_DIR && target.type === TYPE_DIR)
          throw new YoreError("Is a directory", "EISDIR");
        if (target.type === TYPE_DIR && (await list(dst)).length)
          throw new YoreError("Directory not empty", "ENOTEMPTY");
      }
      await vfs.move(src, dst);
    },
    async remove(path: string) {
      await vfs.remove(path);
    },
  };

  const execHook = {
    read: (path: string) =>
      path === DEV_NULL ? Promise.resolve(new Uint8Array(0)) : readWhole(path),
    write: (path: string, bytes: Uint8Array) =>
      path === DEV_NULL ? Promise.resolve(bytes.length) : writeWhole(path, bytes),
    async append(path: string, bytes: Uint8Array) {
      if (path === DEV_NULL) return;
      const cur = await readBlobOrEmpty(path);
      await writeBlob(path, new Blob([cur, bytes as BlobPart]));
    },
    list,
    stat,
  };

  return {
    sync: {
      ...sync,
      write: (...args: Parameters<typeof sync.write>) => track(() => sync.write(...args)),
      truncate: (...args: Parameters<typeof sync.truncate>) => track(() => sync.truncate(...args)),
      mkdir: (...args: Parameters<typeof sync.mkdir>) => track(() => sync.mkdir(...args)),
      move: (...args: Parameters<typeof sync.move>) => track(() => sync.move(...args)),
      remove: (...args: Parameters<typeof sync.remove>) => track(() => sync.remove(...args)),
      async sync() {
        // VFS writes resolve after their backing transaction commits. Capture
        // operations already in flight; writes started later belong to a later barrier.
        await Promise.all(pendingWrites);
      },
    },
    execHook,
  };
}
