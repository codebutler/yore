// hostFS — read/write VFS backend serving a host-computer folder through
// a File System Access API directory handle (Chromium-only). One instance
// per mounted folder; created and registered by js/vfs/host-mount.js via
// vfs mount()/unmount().
//
// The handle graph is walked fresh from the root on every op (no handle
// cache) — host-side renames/deletes can invalidate any cached handle at
// any time, and directory walks are cheap. Bytes stay lazy: readBlob()
// returns the live File, so a large file costs nothing until read.
//
// Ids: 'host:<key>:<subPath>' — derived from the path, so a rename mints
// a new id (host files have no persistent inode identity). Ids die with
// the mount.
//
// The module never touches window/DOM/picker APIs — the root handle and
// the permission gate are injected — so it stays bun-testable with a
// fake handle tree (see host-fs.test.js).

import { mimeForName, iconForMime } from "../mime.ts";
import type { VfsEntry } from "../entries.ts";

// Structural handle types — the File System Access API surface this
// backend drives. Structural (not lib.dom's FileSystem*Handle) so the
// bun-test fake handle tree satisfies them too.
export type HostFileHandle = {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: Blob): Promise<void>;
    close(): Promise<void>;
    abort?(): Promise<void>;
  }>;
  move?(parent: HostDirHandle, name: string): Promise<void>;
};
export type HostDirHandle = {
  name: string;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<HostDirHandle>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<HostFileHandle>;
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
  values(): AsyncIterable<HostChildHandle>;
};
type HostChildHandle =
  | ({ kind: "directory" } & HostDirHandle)
  | ({ kind: "file" } & HostFileHandle);

// resolve()'s answer: what lives at a sub-path.
type Resolved =
  | { kind: "dir"; handle: HostDirHandle; parent: HostDirHandle | null; name: string }
  | { kind: "file"; handle: HostFileHandle; parent: HostDirHandle; name: string };

// The slice of a written/patched record this backend materializes.
type HostWriteRecord = {
  blob?: Blob;
  body?: string;
  mime?: string;
  origName?: string;
};

function segmentsOf(sub: string) {
  return sub.split("/").filter(Boolean);
}

function dirnameOf(sub: string) {
  const i = sub.lastIndexOf("/");
  return i <= 0 ? "/" : sub.slice(0, i);
}

function basenameOf(sub: string) {
  return sub.slice(sub.lastIndexOf("/") + 1);
}

// Decode a record's content into a Blob the way the VFS dispatcher's
// bodyToBlob does: Blob field verbatim; data-URL body → bytes; plain
// string body → text file. Records written into a host mount lose
// their record-ness — only the bytes land on the host disk.
function contentBlob(record: HostWriteRecord) {
  if (record.blob instanceof Blob) return record.blob;
  const body = record.body;
  if (typeof body !== "string") return new Blob([], { type: record.mime || "" });
  if (body.startsWith("data:")) {
    const comma = body.indexOf(",");
    if (comma < 0) return new Blob([]);
    const header = body.slice(5, comma);
    const payload = body.slice(comma + 1);
    const semi = header.lastIndexOf(";");
    const isB64 = semi >= 0 && header.slice(semi + 1) === "base64";
    const mime = (isB64 ? header.slice(0, semi) : header) || "application/octet-stream";
    if (isB64) {
      const bin = atob(payload);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(payload)], { type: mime });
  }
  return new Blob([body], { type: record.mime || "text/plain" });
}

// Imported records arrive with the extension stripped off the name
// (external-drop's nameHint convention). On a real host filesystem an
// extensionless "song" next to the original "song.mp3" is a downgrade,
// so restore the original extension when the chosen name lacks one.
function hostFileName(name: string, record: HostWriteRecord) {
  if (name.includes(".")) return name;
  const orig = record?.origName || "";
  const dot = orig.lastIndexOf(".");
  if (dot > 0) return name + orig.slice(dot);
  return name;
}

export function createHostFs({
  root,
  key,
  rootName,
  icon = "px-computer",
  ensurePermission,
}: {
  root: HostDirHandle; // FileSystemDirectoryHandle (or fake)
  key: string;
  rootName: string;
  icon?: string;
  ensurePermission?: (mode: "read" | "readwrite") => Promise<void>;
}) {
  const idPrefix = "host:" + key + ":";
  const ensure = ensurePermission || (async () => {});

  // Walk from the root to the directory handle at `sub`. With create,
  // intermediate directories are created too (mkdir semantics).
  async function dirAt(sub: string, { create = false } = {}) {
    let dir = root;
    for (const seg of segmentsOf(sub)) {
      try {
        dir = await dir.getDirectoryHandle(seg, { create });
      } catch (err) {
        if ((err as { name?: string } | null)?.name === "NotFoundError") {
          throw new YoreError(`No such path: ${sub}`, "ENOENT");
        }
        throw err;
      }
    }
    return dir;
  }

  // Resolve `sub` to { kind: 'dir'|'file', handle, parent, name }.
  // Returns null when nothing exists at the path.
  async function resolve(sub: string): Promise<Resolved | null> {
    if (sub === "/") return { kind: "dir", handle: root, parent: null, name: rootName };
    let parent;
    try {
      parent = await dirAt(dirnameOf(sub));
    } catch {
      return null;
    }
    const name = basenameOf(sub);
    try {
      const handle = await parent.getFileHandle(name);
      return { kind: "file", handle, parent, name };
    } catch {
      /* not a file — try directory */
    }
    try {
      const handle = await parent.getDirectoryHandle(name);
      return { kind: "dir", handle, parent, name };
    } catch {
      return null;
    }
  }

  async function fileRecord(handle: HostFileHandle, sub: string) {
    const mime = mimeForName(handle.name);
    const glyph = iconForMime(mime);
    const rec: VfsEntry & { name: string } = {
      id: idPrefix + sub,
      type: "file",
      name: handle.name,
      origName: handle.name,
      path: sub,
      mime,
      ...(glyph ? { icon: glyph } : {}),
    };
    // Size/mtime come from the File object — cheap metadata, bytes stay
    // lazy. A file that vanished host-side mid-listing still gets a row
    // (without size) rather than failing the whole listing.
    try {
      const f = await handle.getFile();
      rec.size = f.size;
      rec.modifiedAt = f.lastModified;
    } catch {
      /* keep metadata-less record */
    }
    return rec;
  }

  function dirRecord(name: string, sub: string) {
    return {
      id: idPrefix + sub,
      type: "folder",
      name: sub === "/" ? rootName : name,
      path: sub,
      ...(sub === "/" ? { icon } : {}),
    };
  }

  async function writeContent(dir: HostDirHandle, name: string, record: HostWriteRecord) {
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(contentBlob(record));
    } catch (err) {
      await writable.abort?.().catch(() => {});
      throw err;
    }
    await writable.close();
    return handle;
  }

  function subFor(id: string) {
    return typeof id === "string" && id.startsWith(idPrefix) ? id.slice(idPrefix.length) : null;
  }

  const fs = {
    name: "hostFS",
    // No isWritablePath / readOnly flag: a backend without either is
    // fully writable to the dispatcher (and listMounts reports it "rw"
    // instead of "partial"). The volume ROOT itself is guarded op-by-op
    // below (it can't be renamed/removed — it's the host folder), and
    // the shell treats ejectable mount roots as non-editable entries
    // (icon-menu.js).
    ownsId: (id: string) => typeof id === "string" && id.startsWith(idPrefix),

    async list(sub: string) {
      await ensure("read");
      const found = await resolve(sub);
      if (!found) throw new YoreError(`No such path: ${sub}`, "ENOENT");
      if (found.kind !== "dir") throw new YoreError(`Not a directory: ${sub}`, "ENOTDIR");
      const base = sub === "/" ? "" : sub;
      const rows = [];
      for await (const child of found.handle.values()) {
        const childSub = base + "/" + child.name;
        rows.push(
          child.kind === "directory"
            ? Promise.resolve(dirRecord(child.name, childSub))
            : fileRecord(child, childSub),
        );
      }
      const out = await Promise.all(rows);
      out.sort((a, b) => a.name.localeCompare(b.name));
      return out;
    },

    async stat(sub: string) {
      await ensure("read");
      const found = await resolve(sub);
      if (!found) return null;
      if (found.kind === "dir") return dirRecord(found.name, sub);
      return fileRecord(found.handle, sub);
    },

    async read(sub: string) {
      const rec = await fs.stat(sub);
      if (!rec) throw new YoreError(`No such path: ${sub}`, "ENOENT");
      return rec;
    },

    async readBlob(sub: string) {
      await ensure("read");
      const found = await resolve(sub);
      if (!found) throw new YoreError(`No such path: ${sub}`, "ENOENT");
      if (found.kind !== "file") throw new YoreError(`Is a directory: ${sub}`, "EISDIR");
      const file = await found.handle.getFile();
      // Re-type by extension when the browser didn't supply one — apps
      // sniff mime off the blob for open-with routing.
      return file.type ? file : file.slice(0, file.size, mimeForName(found.name));
    },

    async write(sub: string, record: HostWriteRecord) {
      await ensure("readwrite");
      if (sub === "/") throw new YoreError("Cannot write the volume root", "EISDIR");
      const dir = await dirAt(dirnameOf(sub));
      const name = hostFileName(basenameOf(sub), record);
      await writeContent(dir, name, record);
      const outSub = (dirnameOf(sub) === "/" ? "" : dirnameOf(sub)) + "/" + name;
      return fs.stat(outSub);
    },

    async mkdir(sub: string, _opts?: object) {
      await ensure("readwrite");
      if (sub === "/") return dirRecord(rootName, "/");
      await dirAt(sub, { create: true });
      return dirRecord(basenameOf(sub), sub);
    },

    // Content-bearing fields rewrite the file; cosmetic record fields
    // (icons, positions, originalPath) have nowhere to live on a host
    // filesystem and are dropped silently.
    async patch(sub: string, partial: HostWriteRecord) {
      await ensure("readwrite");
      const found = await resolve(sub);
      if (!found) throw new YoreError(`No such path: ${sub}`, "ENOENT");
      if (found.kind === "file" && ("body" in partial || "blob" in partial)) {
        await writeContent(found.parent, found.name, partial);
      }
      return fs.stat(sub);
    },

    async remove(sub: string) {
      await ensure("readwrite");
      if (sub === "/") throw new YoreError("Cannot remove the volume root", "EBUSY");
      const found = await resolve(sub);
      if (!found) throw new YoreError(`No such path: ${sub}`, "ENOENT");
      // parent is only null at "/", which the guard above rejects.
      await found.parent!.removeEntry(found.name, { recursive: true });
    },

    async move(srcSub: string, dstSub: string) {
      await ensure("readwrite");
      if (srcSub === "/") throw new YoreError("Cannot move the volume root", "EBUSY");
      const found = await resolve(srcSub);
      if (!found) throw new YoreError(`No such path: ${srcSub}`, "ENOENT");
      if (found.kind === "dir") {
        // FileSystemDirectoryHandle has no move(); renaming a host
        // folder would mean deep copy + delete. Out of scope.
        throw new YoreError("Host folders cannot be renamed or moved", "ENOTSUP");
      }
      if (typeof found.handle.move !== "function") {
        throw new YoreError("This browser cannot rename host files", "ENOTSUP");
      }
      const dstParent = await dirAt(dirnameOf(dstSub));
      await found.handle.move(dstParent, basenameOf(dstSub));
      return fs.stat(dstSub);
    },

    // ── Id-keyed ops — translate id → sub, delegate ──────────────────
    async statById(id: string) {
      const sub = subFor(id);
      return sub == null ? null : fs.stat(sub);
    },

    async readById(id: string) {
      const rec = await fs.statById(id);
      if (!rec) throw new YoreError(`No such id: ${id}`, "ENOENT");
      return rec;
    },

    async pathFor(id: string) {
      const sub = subFor(id);
      if (sub == null) return null;
      if (sub === "/") return "/";
      return (await resolve(sub)) ? sub : null;
    },

    async writeById(id: string, record: HostWriteRecord) {
      const sub = subFor(id);
      if (sub == null) throw new YoreError(`No such id: ${id}`, "ENOENT");
      return fs.write(sub, record);
    },

    async patchById(id: string, partial: HostWriteRecord) {
      const sub = subFor(id);
      if (sub == null) throw new YoreError(`No such id: ${id}`, "ENOENT");
      return fs.patch(sub, partial);
    },

    async removeById(id: string) {
      const sub = subFor(id);
      if (sub == null) return;
      await fs.remove(sub);
    },

    async renameById(
      id: string,
      { name, parentId }: { name?: string; parentId?: string | null } = {},
    ) {
      const sub = subFor(id);
      if (sub == null) throw new YoreError(`No such id: ${id}`, "ENOENT");
      const parentSub = parentId != null ? subFor(parentId) : dirnameOf(sub);
      if (parentSub == null) throw new YoreError(`No such id: ${parentId}`, "ENOENT");
      const nextName = name || basenameOf(sub);
      const dstSub = (parentSub === "/" ? "" : parentSub) + "/" + nextName;
      return fs.move(sub, dstSub);
    },
  };

  return fs;
}
import { YoreError } from "../../errors.ts";
