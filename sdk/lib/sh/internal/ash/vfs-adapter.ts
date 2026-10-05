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
// the whole record (v1: simple + correct; the VFS has no partial-write API).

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
  async function readWhole(path: string) {
    const blob = await vfs.readBlob(path);
    return new Uint8Array(await blob.arrayBuffer());
  }
  async function readWholeOrEmpty(path: string) {
    if (!(await vfs.stat(path))) return null;
    try {
      return await readWhole(path);
    } catch {
      return new Uint8Array(0);
    }
  }
  async function writeWhole(path: string, bytes: Uint8Array) {
    if (typeof vfs.isWritablePath === "function" && !vfs.isWritablePath(path)) {
      throw new YoreError(`Read-only path: ${path}`, "EROFS");
    }
    await vfs.write(path, {
      type: TYPE_FILE,
      blob: new Blob([bytes as BlobPart]),
      mime: "application/octet-stream",
      size: bytes.length,
    });
    return bytes.length;
  }

  const stat = async (path: string) => {
    if (path === DEV_NULL) return { type: TYPE_FILE, size: 0 };
    if (path === DEV_DIR) return { type: TYPE_DIR, size: 0 };
    const r = await vfs.stat(path);
    if (!r) return null;
    return { type: r.type === "folder" ? TYPE_DIR : TYPE_FILE, size: r.size ?? 0 };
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
      const buf = await readWhole(path);
      const end = length === Infinity ? buf.length : Math.min(buf.length, offset + length);
      return buf.slice(Math.max(0, offset), Math.max(offset, end));
    },
    async write(path: string, offset: number, bytes: Uint8Array) {
      if (path === DEV_NULL) return bytes.length;
      const cur = (await readWholeOrEmpty(path)) ?? new Uint8Array(0);
      const end = offset + bytes.length;
      const out = new Uint8Array(Math.max(cur.length, end));
      out.set(cur);
      out.set(bytes, offset);
      await writeWhole(path, out);
      return bytes.length;
    },
    async truncate(path: string, size: number) {
      if (path === DEV_NULL) return;
      const cur = (await readWholeOrEmpty(path)) ?? new Uint8Array(0);
      const out = new Uint8Array(size);
      out.set(cur.subarray(0, size));
      await writeWhole(path, out);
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
      const cur = (await readWholeOrEmpty(path)) ?? new Uint8Array(0);
      const out = new Uint8Array(cur.length + bytes.length);
      out.set(cur);
      out.set(bytes, cur.length);
      await writeWhole(path, out);
    },
    list,
    stat,
  };

  return { sync, execHook };
}
