// Removable volumes over a filesystem that has no mount table of its own
// (the real files of a standalone app: real-file-system.ts).
//
// The same mount()/unmount()/isEjectable()/listMounts() contract the YoreOS
// VFS keeps (vfs-instance.ts), for any backend (`BackendFs`): a disc image's
// iso-fs today. A mount owns its subtree exclusively and is session-scoped:
// nothing is persisted, so a new session starts with none, as in YoreOS.
// Paths that no mount owns go to the filesystem underneath, unchanged; a
// folder that holds mounts but does not exist there (`/Discs` on a Mac) is
// synthesized, the way the VFS synthesizes its intermediate folders.
//
// Mounted volumes are read-only here: every mutation inside one fails with
// EROFS, and a file copied out of one is written to the filesystem
// underneath. (The VFS can write a writable backend's paths; no backend
// mounted on real files is writable yet, so none is dispatched to.)
import { YoreError } from "../../../std/errors.ts";
import { copySteps } from "../../../platform/copy-steps.ts";
import { createReadUrl } from "../../../platform/read-url.ts";
import type { FileEntry } from "./entries.ts";
import type { FileSystemHost } from "./files-binding.ts";
import { withVfsIcon } from "./icons.ts";
import type { BackendFs, Mount, Xattrs } from "./mount-table.ts";
import type { ListRequest } from "./vfs-instance.ts";

function normalize(path: string): string {
  const collapsed = path.replace(/\/{2,}/g, "/");
  return collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function erofs(op: string, path: string): YoreError<"EROFS"> {
  return new YoreError(`Cannot ${op} ${path} (read-only mount)`, "EROFS");
}

function under(path: string, root: string): boolean {
  return path === root || (root === "/" ? path.startsWith("/") : path.startsWith(`${root}/`));
}

/** `base` with a table of removable mounts over it. */
export function withRemovableMounts(base: FileSystemHost): FileSystemHost {
  const mounts: Mount[] = [];
  /** Object URLs minted for mounted files, by id: revoked when their volume
   *  is ejected (the volume's bytes may go with it). An address does not keep
   *  its Blob, and a large file's is a held file (real-file-blobs.ts). */
  const urls = new Map<string, { url: string; blob: Blob; mount: Mount }>();

  function owner(path: string): Mount | null {
    return mounts.find((m) => under(path, m.path)) ?? null;
  }

  function mountsUnder(path: string): Mount[] {
    return mounts.filter((m) => m.path !== path && under(m.path, path));
  }

  function subPath(m: Mount, path: string): string {
    const sub = path.slice(m.path.length);
    return sub === "" ? "/" : sub;
  }

  function mountXattrs(m: Mount, sub: string): Xattrs | null {
    return m.xattrs?.[sub] ?? m.fs.xattrsFor?.(sub) ?? null;
  }

  /** A backend record (mount-relative) as a full-path entry. */
  function reshape(m: Mount, record: object | null | undefined): FileEntry {
    if (!record) throw new Error("Filesystem backend returned an empty record");
    const r = record as FileEntry & { path: string };
    const sub = r.path;
    const overlay = r.type === "folder" ? mountXattrs(m, sub) : null;
    const fill = overlay
      ? Object.fromEntries(Object.entries(overlay).filter(([key]) => r[key] == null))
      : null;
    return withVfsIcon({
      ...r,
      ...fill,
      id: r.id ?? `listing:${m.path}${sub === "/" ? "" : sub}`,
      path: m.path + (sub === "/" ? "" : sub),
      parent: r.parent != null ? m.path + (r.parent === "/" ? "" : r.parent) : undefined,
      writable: false,
    });
  }

  /** The folder rows the mounts beneath `path` add to its listing. */
  function derivedFolders(path: string): FileEntry[] {
    const prefix = path === "/" ? "/" : `${path}/`;
    const rows = new Map<string, FileEntry>();
    for (const m of mountsUnder(path)) {
      const name = m.path.slice(prefix.length).split("/")[0];
      if (!name || rows.has(name)) continue;
      const full = prefix + name;
      rows.set(
        name,
        withVfsIcon({
          id: `listing:${full}`,
          type: "folder",
          name,
          path: full,
          writable: false,
          ...(full === m.path ? mountXattrs(m, "/") : null),
        }),
      );
    }
    return [...rows.values()];
  }

  function isNotFound(error: unknown): boolean {
    return (
      typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT"
    );
  }

  async function list(path: string, options?: ListRequest): Promise<FileEntry[]> {
    path = normalize(path);
    const m = owner(path);
    if (m) {
      const items = (await m.fs.list(subPath(m, path))).map((r) => reshape(m, r));
      return options?.hidden ? items : items.filter((item) => !item.hidden);
    }
    const derived = derivedFolders(path);
    if (!derived.length) return base.list(path, options);
    let own: FileEntry[] = [];
    try {
      own = await base.list(path, options);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    const names = new Set(own.map((e) => e.name));
    return [...own, ...derived.filter((d) => !names.has(d.name))];
  }

  async function stat(path: string): Promise<FileEntry | null> {
    path = normalize(path);
    const m = owner(path);
    if (m) {
      const record = await m.fs.stat(subPath(m, path));
      return record ? reshape(m, record) : null;
    }
    const entry = await base.stat(path);
    if (entry || !mountsUnder(path).length) return entry;
    return withVfsIcon({
      id: `listing:${path}`,
      type: "folder",
      name: basename(path),
      path,
      writable: false,
    });
  }

  async function read(path: string): Promise<FileEntry> {
    const m = owner(normalize(path));
    if (!m) return base.read(path);
    const sub = subPath(m, normalize(path));
    if (m.fs.read) return reshape(m, await m.fs.read(sub));
    const entry = await stat(path);
    if (!entry) throw new YoreError(`ENOENT: ${path}`, "ENOENT");
    return entry;
  }

  async function readBlob(path: string): Promise<Blob> {
    path = normalize(path);
    const m = owner(path);
    if (!m) return base.readBlob(path);
    if (!m.fs.readBlob) throw new YoreError(`Cannot read ${path}`, "ENOTSUP");
    return m.fs.readBlob(subPath(m, path));
  }

  /** `run()`, or EROFS when any of `paths` is inside a mount. */
  function readOnly<R>(op: string, paths: readonly string[], run: () => Promise<R>): Promise<R> {
    const inside = paths.find((path) => owner(normalize(path)) !== null);
    return inside === undefined ? run() : Promise.reject(erofs(op, inside));
  }

  /** The mount whose backend owns `id`, if any. */
  function idOwner(id: string): Mount | null {
    return mounts.find((m) => m.fs.ownsId?.(id) === true) ?? null;
  }

  /** `run()`, or EROFS when a mount's backend owns `id`. */
  function readOnlyId<R>(op: string, id: string, run: () => Promise<R>): Promise<R> {
    return idOwner(id) ? Promise.reject(erofs(op, id)) : run();
  }

  return {
    ...base,
    list,
    stat,
    read,
    readBlob,
    async openReadSource(path) {
      const m = owner(normalize(path));
      if (!m) return base.openReadSource(path);
      const sub = subPath(m, normalize(path));
      return m.fs.openReadSource ? m.fs.openReadSource(sub) : readBlob(path);
    },
    async readURL(path) {
      const m = owner(normalize(path));
      if (!m) return base.readURL(path);
      const entry = await read(path);
      const id = entry.id ?? normalize(path);
      const held = urls.get(id);
      if (held) return held.url;
      const blob = await readBlob(path);
      const made = createReadUrl(blob);
      if (made instanceof Promise) return (await made).url;
      urls.set(id, { url: made.url, blob, mount: m });
      return made.url;
    },
    async readFork(path, name) {
      const m = owner(normalize(path));
      if (!m) return base.readFork(path, name);
      return m.fs.readFork ? m.fs.readFork(subPath(m, normalize(path)), name) : null;
    },
    async readText(path) {
      return owner(normalize(path)) ? (await readBlob(path)).text() : base.readText(path);
    },
    async readTexts(paths) {
      return Promise.all(
        paths.map((path) =>
          owner(normalize(path))
            ? readBlob(path).then(
                (blob) => blob.text(),
                () => null,
              )
            : base.readTexts([path]).then((texts) => texts[0] ?? null),
        ),
      );
    },
    async exists(path) {
      return (await stat(path)) !== null;
    },
    async resolveAlias(path) {
      return owner(normalize(path)) ? stat(path) : base.resolveAlias(path);
    },
    isWritablePath(path) {
      return owner(normalize(path)) ? false : base.isWritablePath(path);
    },
    isUserReadOnly(path) {
      return owner(normalize(path)) ? true : base.isUserReadOnly(path);
    },
    async statById(id) {
      const m = idOwner(id);
      if (!m) return base.statById(id);
      const record = await m.fs.statById?.(id);
      return record ? reshape(m, record) : null;
    },
    async readById(id) {
      const m = idOwner(id);
      if (!m) return base.readById(id);
      const record = await m.fs.statById?.(id);
      if (!record) throw new YoreError(`ENOENT: ${id}`, "ENOENT");
      return reshape(m, record);
    },
    async pathFor(id) {
      const m = idOwner(id);
      if (!m) return base.pathFor(id);
      const sub = await m.fs.pathFor?.(id);
      return sub == null ? null : m.path + (sub === "/" ? "" : sub);
    },
    writeById: (id, ...rest) => readOnlyId("write", id, () => base.writeById(id, ...rest)),
    patchById: (id, ...rest) => readOnlyId("change", id, () => base.patchById(id, ...rest)),
    removeById: (id) => readOnlyId("remove", id, () => base.removeById(id)),
    renameById: (id, ...rest) => readOnlyId("rename", id, () => base.renameById(id, ...rest)),
    // (Where nothing is written there is nothing to look for.)
    sightOf: (path, isOld) =>
      readOnly("change", [path], async () => {
        if (!base.sightOf) throw new YoreError("ENOTSUP: sightOf", "ENOTSUP");
        return base.sightOf(path, isOld);
      }),
    write: (...args) => readOnly("write", [args[0]], () => base.write(...args)),
    writeText: (...args) => readOnly("write", [args[0]], () => base.writeText(...args)),
    writeBlob: (...args) => readOnly("write", [args[0]], () => base.writeBlob(...args)),
    openWrite: (...args) => readOnly("write", [args[0]], () => base.openWrite(...args)),
    mkdir: (...args) => readOnly("create", [args[0]], () => base.mkdir(...args)),
    patch: (...args) => readOnly("change", [args[0]], () => base.patch(...args)),
    remove: (path, item) => readOnly("remove", [path], () => base.remove(path, item)),
    moveToTrash: (path, was, item) =>
      readOnly("move to the Trash", [path], () => base.moveToTrash(path, was, item)),
    move: (from, to, ...rest) => readOnly("move", [from, to], () => base.move(from, to, ...rest)),
    rename: (from, to, ...rest) =>
      readOnly("rename", [from, to], () => base.rename(from, to, ...rest)),
    mkAlias: (...args) => readOnly("alias", [args[1]], () => base.mkAlias(...args)),
    checkpoint: (...args) => readOnly("checkpoint", [args[0]], () => base.checkpoint(...args)),
    labelVersion: (...args) => readOnly("label", [args[0]], () => base.labelVersion(...args)),
    beginSession: (...args) =>
      readOnly("open a session on", [args[0]], () => base.beginSession(...args)),
    async copy(from, to, options) {
      if (owner(normalize(to))) throw erofs("copy to", to);
      const m = owner(normalize(from));
      if (!m) return base.copy(from, to, options);
      const entry = await stat(from);
      if (!entry) throw new YoreError(`ENOENT: ${from}`, "ENOENT");
      if (entry.type === "folder")
        throw new YoreError(`Copying a folder out of ${m.path} isn't available`, "ENOTSUP");
      const steps = copySteps(options);
      steps.at(from.slice(from.lastIndexOf("/") + 1));
      const blob = await readBlob(from);
      steps.goOn();
      const mime = typeof entry.mime === "string" ? entry.mime : undefined;
      const copied = await base.write(to, { type: "file", mime, blob });
      steps.copied(blob.size);
      return copied;
    },
    async listVersions(path) {
      return owner(normalize(path)) ? [] : base.listVersions(path);
    },
    async listSessions(path) {
      return owner(normalize(path)) ? [] : base.listSessions(path);
    },
    listMounts() {
      return [
        ...base.listMounts(),
        ...mounts.map((m) => ({
          path: m.path,
          backend: m.fs.name ?? "(backend)",
          writable: "no" as const,
        })),
      ];
    },
    mount(
      path: string,
      fs: BackendFs,
      { xattrs, removable = true }: { xattrs?: Record<string, Xattrs>; removable?: boolean } = {},
    ) {
      path = normalize(path);
      if (path === "/" || owner(path) || mountsUnder(path).length)
        throw new YoreError(`Mount point busy: ${path}`, "EEXIST");
      mounts.push({ path, fs, xattrs, removable });
      base.invalidate(path, { kind: "mount" });
    },
    unmount(path) {
      path = normalize(path);
      const i = mounts.findIndex((m) => m.path === path && m.removable);
      if (i < 0) throw new YoreError(`Not an ejectable mount: ${path}`, "EINVAL");
      const [m] = mounts.splice(i, 1);
      for (const [id, held] of urls)
        if (held.mount === m) {
          URL.revokeObjectURL(held.url);
          urls.delete(id);
        }
      base.invalidate(path, { kind: "unmount" });
    },
    isEjectable(path) {
      if (typeof path !== "string") return false;
      const p = normalize(path);
      return mounts.some((m) => m.path === p && m.removable) || base.isEjectable(p);
    },
  };
}
