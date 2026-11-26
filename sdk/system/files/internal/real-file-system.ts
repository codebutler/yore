// The Files contract over the host's real files, for a standalone app.
//
// No mount table, no inode database, no version ledger: a path is a real
// absolute path, and every operation goes through the platform's
// RealFileOperations (sdk/platform/real-files.ts). What a Mac file cannot
// carry — versions, sessions, aliases, mounts, Yore-only folders — rejects
// with ENOTSUP.
//
// Ids are `real:<device>:<inode>`, so a document keeps its identity when
// Finder renames or moves it (pathFor asks the host where the inode is now).
// A save replaces the inode (atomic temp + rename), so the first id a path was
// given stays its id for the session: a save re-points that id at the new
// inode instead of minting another.
//
// Records: a directory is `{ type: "folder" }`, a file `{ type: "file", mime,
// size, modifiedAt }`. Writes store the bytes a Mac app expects: a note's
// body as UTF-8, an image's data URL or Blob as its bytes.
import { YoreError } from "../../../std/errors.ts";
import { filePanelHost } from "../../../platform/file-panels.ts";
import type { RealFileOperations, RealStat } from "../../../platform/real-files.ts";
import type { FolderName, MkdirOptions, WriteOptions } from "../../files.ts";
import type { FileEntry, FileRecord, WriteRecord } from "./entries.ts";
import type { FileSystemHost } from "./files-binding.ts";
import { vfsWatch, type WatchOptions } from "./file-watch.ts";
import { asBlob, type FileWriter, type OpenWriteOpts } from "./open-write.ts";
import { mimeForName } from "./mime.ts";
import { contentBlob } from "./record-content.ts";
import { checkAppDataId } from "./vfs-folders.ts";
import type { VfsEvent, VfsListener } from "./vfs-instance.ts";

export interface RealFileSystemOptions {
  readonly ops: RealFileOperations;
  /** The folder app data folders are in (`~/Library/Application Support/Yore`). */
  readonly appDataRoot: string;
}

function unsupported(what: string): YoreError<"ENOTSUP"> {
  return new YoreError(`${what} isn't available for real files`, "ENOTSUP");
}

function notFound(what: string): YoreError<"ENOENT"> {
  return new YoreError(`ENOENT: ${what}`, "ENOENT");
}

function normalize(path: string): string {
  const collapsed = path.replace(/\/{2,}/g, "/");
  return collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
}

function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function join(parent: string, name: string): string {
  return parent === "/" ? `/${name}` : `${parent}/${name}`;
}

function inodeKey(stat: Pick<RealStat, "device" | "inode">): string {
  return `${String(stat.device)}:${String(stat.inode)}`;
}

/** The bytes a record being written stands for. */
async function recordBytes(record: object): Promise<Uint8Array> {
  const r = record as { blob?: unknown; blobs?: unknown; body?: unknown; mime?: unknown };
  const mime = typeof r.mime === "string" ? r.mime : undefined;
  let blob: Blob;
  if (Array.isArray(r.blobs) && r.blobs.every((part) => part instanceof Blob))
    blob = new Blob(r.blobs);
  else if (r.blob instanceof Blob) blob = r.blob;
  else if (r.body instanceof Blob) blob = r.body;
  else if (r.body instanceof ArrayBuffer) return new Uint8Array(r.body.slice(0));
  else if (ArrayBuffer.isView(r.body))
    return new Uint8Array(r.body.buffer, r.body.byteOffset, r.body.byteLength).slice();
  else if (r.body == null || typeof r.body === "string")
    blob = contentBlob({ body: typeof r.body === "string" ? r.body : undefined, mime });
  else throw new TypeError("A file's `body` must be a string; pass binary data as `blob`");
  return new Uint8Array(await blob.arrayBuffer());
}

function hasContent(record: object): boolean {
  return "body" in record || "blob" in record || "blobs" in record;
}

export function createRealFileSystem(options: RealFileSystemOptions): FileSystemHost {
  const { ops, appDataRoot } = options;

  // ── Identity ─────────────────────────────────────────────────────────
  // canonical: inode → the id first given to the file now at that inode.
  // current: id → the inode it names now (absent: the one in the id).
  const canonical = new Map<string, string>();
  const current = new Map<string, { device: number; inode: number }>();
  // Where each id was last seen, for the change events the watcher derives.
  const lastPath = new Map<string, string>();

  function idFor(stat: RealStat): string {
    const key = inodeKey(stat);
    return canonical.get(key) ?? `real:${key}`;
  }

  function inodeOf(id: string): { device: number; inode: number } | null {
    const held = current.get(id);
    if (held) return held;
    const match = /^real:(\d+):(\d+)$/.exec(id);
    if (!match) return null;
    return { device: Number(match[1]), inode: Number(match[2]) };
  }

  /** The id `id` now names the inode `stat` describes. */
  function repoint(id: string, stat: RealStat): void {
    const old = inodeOf(id);
    if (old) canonical.delete(inodeKey(old));
    const key = inodeKey(stat);
    if (`real:${key}` === id) {
      current.delete(id);
      canonical.delete(key);
    } else {
      current.set(id, { device: stat.device, inode: stat.inode });
      canonical.set(key, id);
    }
  }

  async function pathOfId(id: string): Promise<string | null> {
    const inode = inodeOf(id);
    if (!inode) return null;
    const path = await ops.pathOfInode(inode.device, inode.inode);
    return path === null ? null : normalize(path);
  }

  async function requirePath(id: string): Promise<string> {
    const path = await pathOfId(id);
    if (path === null) throw notFound(`id ${id}`);
    return path;
  }

  async function entryFor(path: string, stat: RealStat): Promise<FileEntry> {
    const id = idFor(stat);
    lastPath.set(id, path);
    const name = basename(path);
    const writable = await ops.isWritable(path);
    if (stat.kind === "directory")
      return { id, type: "folder", name, path, parent: dirname(path), writable };
    return {
      id,
      type: "file",
      name,
      path,
      parent: dirname(path),
      mime: mimeForName(name),
      size: stat.size,
      modifiedAt: stat.modifiedAt,
      writable,
    };
  }

  // ── Change events ────────────────────────────────────────────────────
  const subscribers = new Set<{ prefix: string; fn: VfsListener }>();

  function notify(path: string, extra: VfsEvent = {}): void {
    for (const s of subscribers) {
      if (!path.startsWith(s.prefix)) continue;
      try {
        s.fn({ path, ...extra });
      } catch (error) {
        console.error("[real-files] subscriber:", error);
      }
    }
  }

  function notifyMove(from: string, to: string, id: string): void {
    lastPath.set(id, to);
    const event = { kind: "move", from, to, id, fromId: id, toId: id };
    notify(from, event);
    notify(to, event);
  }

  function watch(prefix: string, fn: VfsListener, watchOptions: WatchOptions = {}) {
    const entry = { prefix: normalize(prefix), fn };
    subscribers.add(entry);
    return vfsWatch(() => {
      subscribers.delete(entry);
    }, watchOptions.signal);
  }

  // ── Reads ────────────────────────────────────────────────────────────
  async function stat(path: string): Promise<FileEntry | null> {
    path = normalize(path);
    const info = await ops.stat(path);
    return info ? entryFor(path, info) : null;
  }

  async function read(path: string): Promise<FileEntry> {
    const entry = await stat(path);
    if (!entry) throw notFound(path);
    return entry;
  }

  async function list(path: string): Promise<FileEntry[]> {
    path = normalize(path);
    const items = await ops.list(path);
    const entries = await Promise.all(items.map((i) => entryFor(join(path, i.name), i.stat)));
    return entries.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  async function readBlob(path: string): Promise<Blob> {
    path = normalize(path);
    const bytes = await ops.read(path);
    return new Blob([bytes.slice()], { type: mimeForName(basename(path)) });
  }

  async function readText(path: string): Promise<string> {
    return (await readBlob(path)).text();
  }

  const urls = new Map<string, string>();
  function dropUrl(id: string | undefined): void {
    if (!id) return;
    const url = urls.get(id);
    if (url === undefined) return;
    urls.delete(id);
    URL.revokeObjectURL(url);
  }

  // ── Writes ───────────────────────────────────────────────────────────
  /** Writes `bytes` to `path`, keeping the id the file had (or `keep`). */
  async function writeBytes(path: string, bytes: Uint8Array, keep?: string): Promise<FileEntry> {
    const before = await ops.stat(path);
    if (before?.kind === "directory") throw new YoreError(`EISDIR: ${path}`, "EISDIR");
    const id = keep ?? (before ? idFor(before) : null);
    await ops.write(path, bytes);
    const after = await ops.stat(path);
    if (!after) throw notFound(path);
    if (id) repoint(id, after);
    const entry = await entryFor(path, after);
    dropUrl(entry.id);
    notify(path, { id: entry.id });
    return entry;
  }

  async function write(path: string, record: WriteRecord, _opts?: WriteOptions) {
    path = normalize(path);
    if (record.type === "folder") return mkdir(path);
    return writeBytes(path, await recordBytes(record));
  }

  async function writeById(id: string, record: FileRecord, _opts?: WriteOptions) {
    const path = await requirePath(id);
    if (record.type === "folder") throw new YoreError(`EISDIR: ${path}`, "EISDIR");
    return writeBytes(path, await recordBytes(record), id);
  }

  async function patchAt(path: string, partial: FileRecord, id?: string): Promise<FileEntry> {
    let entry = hasContent(partial)
      ? await writeBytes(path, await recordBytes(partial), id)
      : await read(path);
    if (typeof partial.name === "string" && partial.name !== entry.name) {
      const to = join(dirname(path), partial.name);
      entry = await move(path, to);
    }
    // Other fields (icon, desktop position, …) have nowhere to live on a
    // real file; they are left out, as a host directory's are.
    return entry;
  }

  async function patch(path: string, partial: FileRecord) {
    return patchAt(normalize(path), partial);
  }

  async function patchById(id: string, partial: FileRecord) {
    return patchAt(await requirePath(id), partial, id);
  }

  async function mkdir(path: string, _opts?: MkdirOptions): Promise<FileEntry> {
    path = normalize(path);
    const existed = await ops.stat(path);
    if (existed && existed.kind !== "directory")
      throw new YoreError(`EEXIST: ${path} is a file`, "EEXIST");
    if (!existed) await ops.mkdir(path, true);
    const entry = await read(path);
    if (!existed) notify(path, { id: entry.id });
    return entry;
  }

  async function writeText(path: string, text: string, _opts?: WriteOptions) {
    return writeBytes(normalize(path), new TextEncoder().encode(text));
  }

  async function writeBlob(path: string, bytes: Uint8Array, _opts?: WriteOptions) {
    return writeBytes(normalize(path), bytes);
  }

  async function openWrite(path: string, opts: OpenWriteOpts = {}): Promise<FileWriter> {
    path = normalize(path);
    const parent = dirname(path);
    if (!(await ops.stat(parent))) throw notFound(`parent not found: ${parent}`);
    let size = 0;
    if (opts.append) size = (await ops.stat(path))?.size ?? 0;
    else await writeBytes(path, new Uint8Array());
    let closed = false;
    const guard = () => {
      if (closed) throw new Error("EBADF: writer is closed");
    };
    const changed = async () => {
      const info = await ops.stat(path);
      if (info) notify(path, { id: idFor(info) });
    };
    return {
      path,
      get size() {
        return size;
      },
      async write(data) {
        guard();
        const bytes = new Uint8Array(await asBlob(data).arrayBuffer());
        if (bytes.byteLength === 0) return;
        await ops.append(path, bytes);
        size += bytes.byteLength;
        await changed();
      },
      async truncate(length) {
        guard();
        if (length < 0 || length > size) throw new RangeError("truncate size out of range");
        const bytes = await ops.read(path);
        await writeBytes(path, bytes.slice(0, length));
        size = length;
      },
      // Each write is already on disk: there is nothing buffered to flush.
      flush() {
        guard();
        return Promise.resolve();
      },
      close() {
        closed = true;
        return Promise.resolve();
      },
      abort() {
        closed = true;
        return Promise.resolve();
      },
    };
  }

  async function move(from: string, to: string): Promise<FileEntry> {
    from = normalize(from);
    to = normalize(to);
    const info = await ops.stat(from);
    if (!info) throw notFound(from);
    await ops.move(from, to);
    const entry = await read(to);
    if (entry.id) notifyMove(from, to, entry.id);
    return entry;
  }

  async function copyInto(from: string, to: string): Promise<void> {
    const info = await ops.stat(from);
    if (!info) throw notFound(from);
    if (info.kind === "directory") {
      await ops.mkdir(to, false);
      for (const item of await ops.list(from))
        await copyInto(join(from, item.name), join(to, item.name));
    } else await ops.copy(from, to);
  }

  async function copy(from: string, to: string): Promise<FileEntry> {
    from = normalize(from);
    to = normalize(to);
    if (await ops.stat(to)) throw new YoreError(`EEXIST: ${to}`, "EEXIST");
    await copyInto(from, to);
    const entry = await read(to);
    notify(to, { id: entry.id });
    return entry;
  }

  async function removeTree(path: string, info: RealStat): Promise<void> {
    if (info.kind === "directory")
      for (const item of await ops.list(path)) await removeTree(join(path, item.name), item.stat);
    await ops.remove(path);
  }

  async function remove(path: string): Promise<void> {
    path = normalize(path);
    const info = await ops.stat(path);
    if (!info) throw notFound(path);
    const id = idFor(info);
    await removeTree(path, info);
    dropUrl(id);
    lastPath.delete(id);
    notify(path, { kind: "remove", id });
  }

  async function removeById(id: string): Promise<void> {
    const path = await pathOfId(id);
    if (path !== null) await remove(path);
  }

  async function renameById(
    id: string,
    {
      name,
      parentId,
      overwrite,
    }: { name?: string; parentId?: string | null; overwrite?: boolean } = {},
  ): Promise<FileEntry> {
    const from = await requirePath(id);
    const parent = parentId ? await requirePath(parentId) : dirname(from);
    const to = join(parent, name ?? basename(from));
    if (to === from) return read(from);
    if (!overwrite && (await ops.stat(to))) throw new YoreError(`EEXIST: ${to}`, "EEXIST");
    return move(from, to);
  }

  async function uniqueName(parent: string, base: string): Promise<string> {
    parent = normalize(parent);
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const extension = dot > 0 ? base.slice(dot) : "";
    let candidate = base;
    for (let n = 2; await ops.stat(join(parent, candidate)); n++)
      candidate = `${stem} ${String(n)}${extension}`;
    return candidate;
  }

  async function moveToTrash(path: string): Promise<string> {
    path = normalize(path);
    const panels = filePanelHost();
    if (!panels) throw unsupported("Move to Trash without the host's file panels");
    const info = await ops.stat(path);
    if (!info) throw notFound(path);
    const id = idFor(info);
    const trashed = await panels.trash(path);
    dropUrl(id);
    lastPath.delete(id);
    notify(path, { kind: "remove", id });
    return trashed;
  }

  // ── Folders ──────────────────────────────────────────────────────────
  function folder(name: FolderName): string {
    const home = normalize(ops.homeDirectory());
    switch (name) {
      case "home":
        return home;
      case "documents":
        return `${home}/Documents`;
      case "desktop":
        return `${home}/Desktop`;
      case "music":
        return `${home}/Music`;
      case "movies":
        return `${home}/Movies`;
      case "pictures":
        return `${home}/Pictures`;
      case "games":
        return `${home}/Documents/Games`;
      case "trash":
        return `${home}/.Trash`;
      case "shared":
      case "site":
      case "sync":
        throw unsupported(`The ${name} folder`);
      default:
        throw new YoreError(`EINVAL: no folder named ${String(name)}`, "EINVAL");
    }
  }

  function appDataFolder(id: string): string {
    checkAppDataId(id);
    return `${appDataRoot}/${id}`;
  }

  // ── What a real file does not have ───────────────────────────────────
  const noVersions = () => Promise.reject(unsupported("Version history"));
  const noSessions = () => Promise.reject(unsupported("File sessions"));

  return {
    isUserReadOnly: () => false,
    exists: async (path: string) => (await ops.stat(normalize(path))) !== null,
    readText,
    readTexts: (paths: readonly string[]) =>
      Promise.all(paths.map((path) => readText(path).catch(() => null))),
    writeText,
    writeBlob,
    checkpointById: noVersions,
    checkpoint: noVersions,
    labelVersionById: noVersions,
    labelVersion: noVersions,
    listSessionsById: noSessions,
    listSessions: noSessions,
    beginSessionById: noSessions,
    beginSession: noSessions,
    list,
    stat,
    read,
    readBlob,
    openReadSource: readBlob,
    async readURL(path: string) {
      const entry = await read(path);
      const id = entry.id ?? normalize(path);
      const held = urls.get(id);
      if (held !== undefined) return held;
      const url = URL.createObjectURL(await readBlob(path));
      urls.set(id, url);
      return url;
    },
    readFork: () => Promise.resolve(null),
    // Permissions are the host's: a write that is refused rejects with its error.
    isWritablePath: () => true,
    isSharedPath: () => false,
    listMounts: () => [],
    unmount: () => {
      throw unsupported("Ejecting");
    },
    isEjectable: () => false,
    write,
    openWrite,
    storageQuotaShortfall: (bytesNeeded: number) => {
      if (!Number.isSafeInteger(bytesNeeded) || bytesNeeded < 0)
        return Promise.reject(
          new TypeError("Storage capacity check needs a nonnegative byte count"),
        );
      return Promise.resolve(
        bytesNeeded === 0
          ? null
          : "Storage capacity is unknown on this host. The download cannot start safely.",
      );
    },
    mkdir,
    patch,
    move,
    rename: move,
    remove,
    copy,
    mkAlias: () => Promise.reject(unsupported("Aliases")),
    // A real file is never a Yore alias: resolving one is the file itself.
    resolveAlias: (path: string) => stat(path),
    moveToTrash,
    restoreFromTrash: () => Promise.reject(unsupported("Restoring from the Trash")),
    emptyTrash: () => Promise.reject(unsupported("Emptying the Trash")),
    uniqueName,
    watch,
    invalidate: notify,
    async statById(id: string) {
      const path = await pathOfId(id);
      return path === null ? null : stat(path);
    },
    async readById(id: string) {
      return read(await requirePath(id));
    },
    writeById,
    patchById,
    removeById,
    renameById,
    pathFor: pathOfId,
    folder,
    appDataFolder,
    appDataRoot: () => appDataRoot,
    listVersions: noVersions,
    listVersionsById: noVersions,
    readVersionById: noVersions,
    restoreVersionById: noVersions,
    deleteVersionById: noVersions,
  };
}
