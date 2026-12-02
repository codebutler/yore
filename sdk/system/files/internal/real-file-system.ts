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
// given stays its id: a save re-points that id at the new inode instead of
// minting another, and records it in the private records
// (real-file-records.ts) so it is the document's id in the next session and
// in every other app too. A Yore attribute on the file repeats it where the
// volume keeps attributes; the records stay the authority (a copy carries
// the attribute too).
//
// Records: a directory is `{ type: "folder" }`, a file `{ type: "file", mime,
// size, modifiedAt }`, plus `body` (its text) when a stat or read finds it
// is text. Writes store the bytes a Mac app expects: a note's
// body as UTF-8 (verbatim, even when it begins with `data:`), an image's
// data URL or Blob as its bytes.
import { YoreError } from "../../../std/errors.ts";
import { filePanelHost } from "../../../platform/file-panels.ts";
import {
  REAL_WRITE_TEMP_PREFIX,
  type RealFileOperations,
  type RealStat,
} from "../../../platform/real-files.ts";
import type { FolderName, MkdirOptions, WriteOptions } from "../../files.ts";
import type { FileEntry, FileRecord, WriteRecord } from "./entries.ts";
import type { FileSystemHost } from "./files-binding.ts";
import { vfsWatch, type WatchOptions } from "./file-watch.ts";
import { asBlob, type FileWriter, type OpenWriteOpts } from "./open-write.ts";
import { mimeForName } from "./mime.ts";
import { contentBlob } from "./record-content.ts";
import { checkAppDataId } from "./vfs-folders.ts";
import type { VfsEvent, VfsListener } from "./vfs-instance.ts";
import {
  createMemoryRealFileRecords,
  type RealFileRecord,
  type RealFileRecords,
} from "./real-file-records.ts";

export interface RealFileSystemOptions {
  readonly ops: RealFileOperations;
  /** The folder app data folders are in (`~/Library/Application Support/Yore`). */
  readonly appDataRoot: string;
  /** Yore's private records of real files: persisted ids, and display fields
   *  on volumes without attributes. Without them, both last for the
   *  session. */
  readonly records?: RealFileRecords;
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

/** The Yore attribute holding a file's Yore-only fields (icon, desktop
 *  position, creator, …) as JSON, where the volume keeps attributes. */
const STORED_FIELDS = "attrs";
/** The Yore attribute repeating a file's persisted id. */
const IDENTITY = "id";
/** What an id Yore gives a real file looks like. */
const ID_FORMAT = /^real:\d+:\d+(?:~\d+)?$/;
/** An id that names the inode the file had when it was given. */
const INODE_ID = /^real:(\d+):(\d+)$/;
/**
 * The Yore-only fields a real file may carry, each checked by type. An
 * attribute can arrive with a file from anywhere (an archive, a copy from
 * another machine), so only display fields are read from one: nothing that
 * chooses an app, an alias target or bytes. (The `id` attribute is read only
 * to corroborate what Yore's own records say; see `claimedByAttribute`.)
 */
const STORED_FIELD_TYPES: Record<string, (value: unknown) => boolean> = {
  icon: (value) => typeof value === "string" && /^px-[a-z0-9-]+$/.test(value),
  x: (value) => typeof value === "number" && Number.isFinite(value),
  y: (value) => typeof value === "number" && Number.isFinite(value),
};

function allowedFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(([key, value]) => STORED_FIELD_TYPES[key]?.(value) === true),
  );
}

function parseFields(bytes: Uint8Array): Record<string, unknown> {
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  return value && typeof value === "object" && !Array.isArray(value)
    ? allowedFields(value as Record<string, unknown>)
    : {};
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
}

function inodeKey(stat: Pick<RealStat, "device" | "inode">): string {
  return `${String(stat.device)}:${String(stat.inode)}`;
}

/** The bytes a record being written to `path` stands for. */
async function recordBytes(record: object, path: string): Promise<Uint8Array> {
  const r = record as {
    blob?: unknown;
    blobs?: unknown;
    body?: unknown;
    mime?: unknown;
    type?: unknown;
  };
  const mime = typeof r.mime === "string" ? r.mime : undefined;
  const type = typeof r.type === "string" ? r.type : undefined;
  let blob: Blob;
  if (Array.isArray(r.blobs) && r.blobs.every((part) => part instanceof Blob))
    blob = new Blob(r.blobs);
  else if (r.blob instanceof Blob) blob = r.blob;
  else if (r.body instanceof Blob) blob = r.body;
  else if (r.body instanceof ArrayBuffer) return new Uint8Array(r.body.slice(0));
  else if (ArrayBuffer.isView(r.body))
    return new Uint8Array(r.body.buffer, r.body.byteOffset, r.body.byteLength).slice();
  else if (r.body == null || typeof r.body === "string")
    blob = contentBlob({
      body: typeof r.body === "string" ? r.body : undefined,
      mime,
      type,
      name: basename(path),
    });
  else throw new TypeError("A file's `body` must be a string; pass binary data as `blob`");
  return new Uint8Array(await blob.arrayBuffer());
}

/** The largest file a stat or read hands back as `body` text. */
const TEXT_BODY_MAX = 4 * 1024 * 1024;

function isTextMime(mime: string): boolean {
  return (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "image/svg+xml"
  );
}

function hasContent(record: object): boolean {
  return "body" in record || "blob" in record || "blobs" in record;
}

/** `records`, with every failure warned about once and answered as if they
 *  held nothing. */
function bestEffort(records: RealFileRecords): RealFileRecords {
  let warned = false;
  function guard<T>(run: () => T, fallback: T): T {
    try {
      return run();
    } catch (error) {
      if (!warned) {
        warned = true;
        console.warn("[real-files] records unavailable; ids last for this session:", error);
      }
      return fallback;
    }
  }
  return {
    at: (device, inode) => guard(() => records.at(device, inode), null),
    atPath: (path) => guard(() => records.atPath(path), []),
    byId: (id) => guard(() => records.byId(id), null),
    put: (record) => {
      guard(() => {
        records.put(record);
      }, undefined);
    },
    remove: (device, inode) => {
      guard(() => {
        records.remove(device, inode);
      }, undefined);
    },
    movePaths: (from, to) => {
      guard(() => {
        records.movePaths(from, to);
      }, undefined);
    },
    close: () => {
      guard(() => {
        records.close();
      }, undefined);
    },
  };
}

export function createRealFileSystem(options: RealFileSystemOptions): FileSystemHost {
  const { ops, appDataRoot } = options;
  const store = options.records ?? createMemoryRealFileRecords();
  // Identity is best effort: records that cannot be read or written (a busy,
  // full or damaged store) leave ids to last for the session, as they did
  // before there were records, and never fail a save or a read. Only storing
  // display fields reports a failure (`store`), so nothing is said to be
  // stored that was not.
  const records = bestEffort(store);
  const attributes = ops.attributes ?? null;
  /** Devices whose volume refused an attribute (ENOTSUP): their files' Yore
   *  fields live in the records. */
  const noAttributes = new Set<number>();
  const useAttributes = (device: number) => attributes !== null && !noAttributes.has(device);

  // ── Identity ─────────────────────────────────────────────────────────
  // canonical: inode → the id of the file now at that inode, once this
  // session has had to decide it (absent: the inode's own `real:` id).
  // current: id → the inode it names now (absent: the one in the id). Both
  // are this session's; a persisted id is adopted into them from the records
  // the first time its file is looked at.
  const canonical = new Map<string, string>();
  const current = new Map<string, { device: number; inode: number }>();
  // Ids of files this backend removed: they name nothing any more, even if
  // the host gives their inode number to a new file.
  const gone = new Set<string>();
  // Path → the inode found there holding no persisted id, so looking at it
  // again asks nothing. Dropped when the path changes.
  const unclaimed = new Map<string, string>();
  // Where each id was last known to be and what it held (modified time and
  // size), for the change events the disk watcher derives. Set by this
  // backend's own mutations and by the watcher; a plain stat only records an
  // id it has not seen, so reading a file never hides a change the watcher
  // has yet to report.
  const seen = new Map<string, { path: string; signature: string; folder: boolean }>();
  const signatureOf = (stat: RealStat) => `${String(stat.modifiedAt)}:${String(stat.size)}`;

  function track(id: string, path: string, stat: RealStat): void {
    const known = seen.get(id);
    seen.set(id, { path, signature: signatureOf(stat), folder: stat.kind === "directory" });
    if (!known || dirname(known.path) !== dirname(path)) syncDiskWatches();
  }

  // ── Order ────────────────────────────────────────────────────────────
  // Every mutation of a path and every watcher classification of it run one
  // after another, keyed by path (and an id-keyed operation first by its
  // id, so the path it resolves is current). A save re-points its id at the
  // new inode before anything else looks at that path: a second save, a
  // path write, or the host's report of the save's own rename.
  const tails = new Map<string, Promise<void>>();

  function inOrder<T>(keys: readonly string[], run: () => Promise<T>): Promise<T> {
    const unique = [...new Set(keys)];
    const result = Promise.all(unique.map((key) => tails.get(key) ?? Promise.resolve())).then(run);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    for (const key of unique) tails.set(key, settled);
    void settled.then(() => {
      for (const key of unique) if (tails.get(key) === settled) tails.delete(key);
    });
    return result;
  }

  /** Runs `run` on the id's current path, in order on the id and the path
   *  (and `alsoAt(path)`, when the operation reaches a second path). */
  function atIdPath<T>(
    id: string,
    run: (path: string) => Promise<T>,
    alsoAt: (path: string) => Promise<string | null> = () => Promise.resolve(null),
  ): Promise<T> {
    return inOrder([`id:${id}`], async () => {
      const path = await requirePath(id);
      const other = await alsoAt(path);
      return inOrder(other === null ? [path] : [path, other], () => run(path));
    });
  }

  // ── Records ──────────────────────────────────────────────────────────
  /** Whether `record` describes the file `stat` describes: the same inode,
   *  born at the same time where both say. A remount changes a volume's
   *  device number; the birth time then confirms it is the same file. */
  function describes(record: RealFileRecord, stat: RealStat): boolean {
    if (record.inode !== stat.inode) return false;
    const born = stat.createdAt ?? null;
    if (record.createdAt !== null && born !== null) return record.createdAt === born;
    return record.device === stat.device;
  }

  /** The record of the file `stat` describes at `path`. */
  function recordOf(path: string, stat: RealStat): RealFileRecord | null {
    const held = records.at(stat.device, stat.inode);
    if (held) return describes(held, stat) ? held : null;
    // A remounted volume: the device number moved; the path and birth did not.
    return records.atPath(path).find((r) => r.device !== stat.device && describes(r, stat)) ?? null;
  }

  function recordFor(
    path: string,
    stat: RealStat,
    id: string | null,
    fields: Readonly<Record<string, unknown>> | null,
  ): RealFileRecord {
    const createdAt = stat.createdAt ?? null;
    return { device: stat.device, inode: stat.inode, createdAt, path, id, fields };
  }

  /** Where the file a record describes is now, or null when it is gone. */
  async function holderOf(
    record: RealFileRecord,
  ): Promise<{ path: string; stat: RealStat } | null> {
    const found = await ops.pathOfInode(record.device, record.inode);
    if (found !== null) {
      const path = normalize(found);
      const stat = await ops.stat(path);
      if (stat && describes(record, stat)) return { path, stat };
    }
    // A remount moved the device number: look where it was.
    const stat = await ops.stat(record.path);
    if (stat && stat.device !== record.device && describes(record, stat))
      return { path: record.path, stat };
    return null;
  }

  /** The id the records give the file `stat` describes, if it holds one. */
  function persistedId(path: string, stat: RealStat): string | null {
    return recordOf(path, stat)?.id ?? null;
  }

  /** The Yore-only fields stored for the file at `path`: in its Yore
   *  attribute where the volume keeps them, else in its record. None when it
   *  has none or they cannot be read. */
  async function storedFields(path: string, stat: RealStat): Promise<Record<string, unknown>> {
    if (attributes && useAttributes(stat.device)) {
      try {
        const bytes = await attributes.get(path, STORED_FIELDS);
        if (bytes) return parseFields(bytes);
      } catch (error) {
        if (errorCode(error) !== "ENOTSUP") return {};
        noAttributes.add(stat.device);
      }
    }
    return allowedFields({ ...recordOf(path, stat)?.fields });
  }

  /** Stores `partial`'s Yore-only fields for the file at `path`, merged with
   *  those it has (null or undefined removes one): in its Yore attribute
   *  where the volume keeps them, else in its record. Any other failure is
   *  the caller's error; nothing is reported stored that was not. */
  async function storeFields(path: string, stat: RealStat, partial: FileRecord): Promise<void> {
    const fields = Object.entries(partial).filter(
      ([key, value]) =>
        key in STORED_FIELD_TYPES &&
        (value === null || value === undefined || STORED_FIELD_TYPES[key]?.(value) === true),
    );
    if (!fields.length) return;
    const next = new Map(Object.entries(await storedFields(path, stat)));
    for (const [key, value] of fields)
      if (value === null || value === undefined) next.delete(key);
      else next.set(key, value);
    const record = recordOf(path, stat);
    if (attributes && useAttributes(stat.device)) {
      try {
        if (next.size)
          await attributes.set(
            path,
            STORED_FIELDS,
            new TextEncoder().encode(JSON.stringify(Object.fromEntries(next))),
          );
        else await attributes.remove(path, STORED_FIELDS);
        if (record?.fields) records.put({ ...record, fields: null });
        return;
      } catch (error) {
        if (errorCode(error) !== "ENOTSUP") throw error;
        noAttributes.add(stat.device);
      }
    }
    store.put(
      recordFor(path, stat, record?.id ?? null, next.size ? Object.fromEntries(next) : null),
    );
  }

  /** Records that the file at `path` is the document `id`, before a save
   *  replaces its inode: if the save is cut short, the next session finds the
   *  replacement where the document was. Returns the record. */
  async function persistIdentity(path: string, stat: RealStat, id: string) {
    const record = recordOf(path, stat);
    if (record?.id === id && record.path === path) return record;
    const next = recordFor(path, stat, id, record?.fields ?? null);
    records.put(next);
    // The file repeats it, so a save by another app that keeps attributes
    // keeps it too. The records hold it either way: a refusal is no failure.
    if (attributes && useAttributes(stat.device))
      await attributes.set(path, IDENTITY, new TextEncoder().encode(id)).catch((error: unknown) => {
        if (errorCode(error) === "ENOTSUP") noAttributes.add(stat.device);
      });
    return next;
  }

  /** The file at `path` (`stat`) is gone: its record and session ids go. */
  function forget(path: string, stat: RealStat): void {
    const record = recordOf(path, stat);
    if (record) records.remove(record.device, record.inode);
    const key = inodeKey(stat);
    const id = canonical.get(key);
    if (id !== undefined) {
      canonical.delete(key);
      current.delete(id);
    }
    unclaimed.delete(path);
  }

  function idFor(stat: RealStat): string {
    const key = inodeKey(stat);
    const held = canonical.get(key);
    if (held !== undefined) return held;
    const own = `real:${key}`;
    const holds = (id: string) => {
      if (gone.has(id)) return false;
      const holder = records.byId(id);
      return !holder || (holder.device === stat.device && describes(holder, stat));
    };
    if (holds(own)) return own;
    // A document kept this inode's id when a save moved it to a new inode, or
    // the file this backend removed had it: this file is a later one given
    // the same inode number.
    for (let n = 1; ; n++) {
      const salted = `${own}~${String(n)}`;
      if (!holds(salted)) continue;
      repoint(salted, stat);
      return salted;
    }
  }

  /** The id `id` now names the inode `stat` describes. */
  function repoint(id: string, stat: RealStat): void {
    const old = current.get(id) ?? inodeOfId(id);
    if (old && canonical.get(inodeKey(old)) === id) canonical.delete(inodeKey(old));
    const key = inodeKey(stat);
    gone.delete(id);
    // Kept even when the id is the inode's own: a document back at its first
    // inode number (a host that gives numbers out again) is still the
    // document, whatever the records say about where it was.
    current.set(id, { device: stat.device, inode: stat.inode });
    canonical.set(key, id);
  }

  function inodeOfId(id: string): { device: number; inode: number } | null {
    const match = INODE_ID.exec(id);
    if (!match) return null;
    return { device: Number(match[1]), inode: Number(match[2]) };
  }

  /** Gives the file at `path` the persisted id it holds, if any: its
   *  record's, or — when the document it replaced, or was copied from, is
   *  gone — the id of the document it took the place of. Reads only. */
  async function adopt(path: string, stat: RealStat): Promise<void> {
    const key = inodeKey(stat);
    if (canonical.has(key) || unclaimed.get(path) === key) return;
    const record = recordOf(path, stat);
    if (record) {
      if (record.id !== null) repoint(record.id, stat);
      else unclaimed.set(path, key);
      return;
    }
    if (stat.kind === "file") {
      const id = (await replacedAt(path, stat)) ?? (await claimedByAttribute(path, stat));
      if (id !== null) {
        repoint(id, stat);
        return;
      }
    }
    unclaimed.set(path, key);
  }

  /** A persisted id whose file was last at `path` and is gone: this file
   *  replaced it there (another app's atomic save, or a save of this
   *  backend's cut short before its record moved). */
  async function replacedAt(path: string, stat: RealStat): Promise<string | null> {
    for (const record of records.atPath(path)) {
      if (record.id === null || describes(record, stat)) continue;
      if (await holderOf(record)) continue; // it moved away and lives on
      return record.id;
    }
    return null;
  }

  /** The persisted id the file's Yore attribute names, when the file may
   *  hold it: the records know the id, and the file holding it is gone with
   *  nothing else at its last path. Otherwise the file is a copy (Finder and
   *  `cp` carry attributes) or the attribute came from elsewhere. */
  async function claimedByAttribute(path: string, stat: RealStat): Promise<string | null> {
    if (!attributes || !useAttributes(stat.device)) return null;
    let value: Uint8Array | null;
    try {
      value = await attributes.get(path, IDENTITY);
    } catch (error) {
      if (errorCode(error) === "ENOTSUP") noAttributes.add(stat.device);
      return null;
    }
    const id = value ? new TextDecoder().decode(value) : "";
    if (!ID_FORMAT.test(id)) return null;
    const record = records.byId(id);
    if (!record || (await holderOf(record))) return null;
    if (record.path !== path && (await ops.stat(record.path))) return null;
    return id;
  }

  /** Where the file an id names is, by its inode: the inode this session saw
   *  it at, the one its record names, or the one in the id itself. Null when
   *  that file is gone. */
  async function pathOfId(id: string): Promise<string | null> {
    if (gone.has(id)) return null;
    const held = current.get(id);
    if (held) {
      const path = await ops.pathOfInode(held.device, held.inode);
      if (path !== null) return normalize(path);
    }
    const record = records.byId(id);
    if (record) {
      const found = await holderOf(record);
      if (!found) return null;
      repoint(id, found.stat);
      return found.path;
    }
    if (held) return null;
    const inode = inodeOfId(id);
    if (!inode) return null;
    const found = await ops.pathOfInode(inode.device, inode.inode);
    if (found === null) return null;
    const path = normalize(found);
    // The inode is another document's now.
    const stat = await ops.stat(path);
    if (!stat) return null;
    const claimed = canonical.get(inodeKey(stat)) ?? persistedId(path, stat);
    return claimed === null || claimed === id ? path : null;
  }

  /** Where the id's file is: where its inode is, or — when that inode has no
   *  path because another app saved the file atomically (a new inode renamed
   *  over it) — the file now at the path the id was last known at, which is
   *  adopted as the same document. That is what the watcher concludes when it
   *  hears the save; a save, read or stat must not wait for it (FSEvents
   *  latency), nor fail for good where the folder cannot be watched. In a
   *  new session the last path is the record's. (classify keeps asking
   *  `pathOfId`: a null answer is how it tells a replaced or removed file.) */
  async function resolvePath(id: string): Promise<string | null> {
    const path = await pathOfId(id);
    if (path !== null) return path;
    if (gone.has(id)) return null;
    const last = seen.get(id);
    const places = new Set<string>();
    if (last && !last.folder) places.add(last.path);
    const recorded = records.byId(id)?.path;
    if (recorded !== undefined) places.add(recorded);
    for (const place of places) {
      const info = await ops.stat(place);
      if (!info || info.kind === "directory") continue;
      const claimed = persistedId(place, info);
      if (claimed !== null && claimed !== id) continue;
      const other = idFor(info);
      if (other !== id && seen.get(other)?.path === place) seen.delete(other);
      // The signature stays the one last seen: the watcher still reports the
      // outside change when it hears it.
      repoint(id, info);
      return place;
    }
    return null;
  }

  async function requirePath(id: string): Promise<string> {
    const path = await resolvePath(id);
    if (path === null) throw notFound(`id ${id}`);
    return path;
  }

  async function entryFor(path: string, stat: RealStat): Promise<FileEntry> {
    await adopt(path, stat);
    const id = idFor(stat);
    if (!seen.has(id)) track(id, path, stat);
    const name = basename(path);
    const writable = await ops.isWritable(path);
    const stored = await storedFields(path, stat);
    if (stat.kind === "directory")
      return { ...stored, id, type: "folder", name, path, parent: dirname(path), writable };
    return {
      ...stored,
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

  function notifyMove(from: string, to: string, id: string, stat: RealStat): void {
    track(id, to, stat);
    vacate(from);
    const event = { kind: "move", from, to, id, fromId: id, toId: id };
    notify(from, event);
    notify(to, event);
  }

  function watch(prefix: string, fn: VfsListener, watchOptions: WatchOptions = {}) {
    const entry = { prefix: normalize(prefix), fn };
    subscribers.add(entry);
    syncDiskWatches();
    return vfsWatch(() => {
      subscribers.delete(entry);
      syncDiskWatches();
    }, watchOptions.signal);
  }

  // ── The disk watcher ─────────────────────────────────────────────────
  // One ops.watch per watched folder, shared by every listener on it and
  // stopped with the last. A listener on a folder watches that folder's
  // whole tree. A listener on the root (`followById` listens on "/") never
  // watches a tree: it watches, flat, the folders of the files this backend
  // has handed out (a stat, list, read or write), and hears about those
  // files — a document saved directly in the home watches the home's own
  // items, not everything under it. A move out of a watched folder is heard
  // as the file leaving it, and `/.vol` says where it went. No folder is
  // watched twice: a folder inside a tree already watched is covered.
  const diskWatches = new Map<string, { recursive: boolean; stop: () => void }>();

  /** Wanted folder → whether its whole tree is wanted. */
  function wantedDiskWatches(): Map<string, boolean> {
    const wanted = new Map<string, boolean>();
    let root = false;
    for (const s of subscribers) {
      if (s.prefix === "/") root = true;
      else wanted.set(s.prefix, true);
    }
    // Only files: a folder merely looked at (a stat of ~/Documents) must
    // not make its parent — the whole home — a watched folder.
    if (root)
      for (const { path, folder } of seen.values()) {
        const dir = dirname(path);
        if (!folder && dir !== "/" && !wanted.has(dir)) wanted.set(dir, false);
      }
    const trees = [...wanted].filter(([, recursive]) => recursive).map(([dir]) => dir);
    const inTree = (dir: string) => trees.some((tree) => dir.startsWith(`${tree}/`));
    for (const [dir, recursive] of wanted)
      if (inTree(dir) || (!recursive && trees.includes(dir))) wanted.delete(dir);
    return wanted;
  }

  function syncDiskWatches(): void {
    const wanted = wantedDiskWatches();
    for (const [dir, held] of diskWatches)
      if (wanted.get(dir) !== held.recursive) {
        diskWatches.delete(dir);
        held.stop();
      }
    for (const [dir, recursive] of wanted) {
      if (diskWatches.has(dir)) continue;
      try {
        const stop = ops.watch(
          dir,
          (path) => {
            // A report of the watched folder itself (some hosts send one, with
            // no name, beside the children's) says nothing the children's
            // reports do not.
            if (normalize(path) !== dir) diskChanged(normalize(path));
          },
          { recursive },
        );
        diskWatches.set(dir, { recursive, stop });
      } catch (error) {
        // A folder that does not exist (yet) has nothing to report. One the
        // host will not let us watch (EPERM, EACCES: a protected folder
        // inside it) goes unwatched: its outside changes are not heard.
        const code = (error as { code?: unknown }).code;
        if (code === "EPERM" || code === "EACCES")
          console.warn(`[real-files] cannot watch ${dir}:`, error);
        else if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      }
    }
  }

  // Paths this backend just emptied (removed, moved away, trashed): the host
  // reports them too, and that echo is not news.
  const vacated = new Map<string, number>();
  const VACATED_MS = 2000;
  function vacate(path: string): void {
    const now = Date.now();
    for (const [old, until] of vacated) if (until <= now) vacated.delete(old);
    vacated.set(path, now + VACATED_MS);
  }

  // Paths the host reported, classified one at a time, in order.
  const reported = new Set<string>();
  let classifying: Promise<void> = Promise.resolve();

  function diskChanged(path: string): void {
    if (basename(path).startsWith(REAL_WRITE_TEMP_PREFIX)) return;
    if (reported.has(path)) return;
    reported.add(path);
    classifying = classifying
      .then(() => {
        reported.delete(path);
        return inOrder([path], () => classify(path));
      })
      .catch((error: unknown) => {
        console.error("[real-files] watch:", error);
      });
  }

  /** What a change the host reported at `path` means for the ids handed out. */
  async function classify(path: string): Promise<void> {
    const info = await ops.stat(path);
    const here = [...seen].filter(([, known]) => known.path === path).map(([id]) => id);
    if (!info) {
      // Every echo within the window is quiet: the host may report the path
      // once per change made to it.
      const echo = (vacated.get(path) ?? 0) > Date.now();
      if (!echo) vacated.delete(path);
      if (here.length === 0 && !echo) notify(path, { kind: "remove" });
      for (const id of here) {
        const now = await pathOfId(id);
        if (now === null) {
          // Its inode may be given to a new file, which is not this one.
          const held = current.get(id);
          if (held && canonical.get(inodeKey(held)) === id) canonical.delete(inodeKey(held));
          current.delete(id);
          seen.delete(id);
          dropUrl(id);
          notify(path, { kind: "remove", id });
        } else if (now !== path) {
          const moved = await ops.stat(now);
          if (moved) notifyMove(path, now, id, moved);
        }
      }
      return;
    }
    unclaimed.delete(path);
    await adopt(path, info);
    let id = idFor(info);
    const known = seen.get(id);
    if (known && known.path !== path) {
      notifyMove(known.path, path, id, info);
      return;
    }
    if (!known) {
      // A new inode where a file this backend knows was: another app saved
      // it atomically. If that file's inode has no path any more, this is
      // the same document, and keeps its id.
      for (const other of here) {
        if ((await pathOfId(other)) !== null) continue;
        repoint(other, info);
        id = other;
        break;
      }
    }
    const before = seen.get(id);
    if (!before) {
      // A file this backend never handed out: news for a folder's
      // listeners, but not something to track. Tracking every stranger a
      // watched tree reports would grow `seen` — and the folders watched for
      // it — with every file another app touches.
      notify(path, { id });
      return;
    }
    // A known folder's modified time moves with its children, which report
    // themselves.
    if (before.signature === signatureOf(info) || info.kind === "directory") return;
    seen.set(id, { path, signature: signatureOf(info), folder: false });
    dropUrl(id);
    notify(path, { id });
  }

  // ── Reads ────────────────────────────────────────────────────────────
  /** The entry at `path`, without its content. */
  async function entryAt(path: string): Promise<FileEntry | null> {
    path = normalize(path);
    const info = await ops.stat(path);
    return info ? entryFor(path, info) : null;
  }

  /** The entry with its text as `body`, the shape the VFS gives a text
   *  record (Page, Slide and Calendar read their documents back that way).
   *  A file is text when its name says so, or — a document saved under a
   *  bare name, as the document windows and Calendar do — when its name says
   *  nothing (no or an unknown extension) and its bytes are UTF-8 with no
   *  NUL. A listing never reads files: only a stat or read of one does. */
  async function withBody(entry: FileEntry | null): Promise<FileEntry | null> {
    if (!entry || entry.type !== "file" || typeof entry.path !== "string") return entry;
    const mime = typeof entry.mime === "string" ? entry.mime : "";
    const named = isTextMime(mime);
    if (!named && mime !== "application/octet-stream") return entry;
    if (typeof entry.size === "number" && entry.size > TEXT_BODY_MAX) return entry;
    const bytes = await ops.read(entry.path);
    if (!named && bytes.includes(0)) return entry;
    try {
      return { ...entry, body: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
    } catch {
      return entry;
    }
  }

  async function stat(path: string): Promise<FileEntry | null> {
    return withBody(await entryAt(path));
  }

  async function read(path: string): Promise<FileEntry> {
    const entry = await stat(path);
    if (!entry) throw notFound(path);
    return entry;
  }

  /** `read` without the content, for a mutation's result. */
  async function readEntry(path: string): Promise<FileEntry> {
    const entry = await entryAt(path);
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
    if (before) await adopt(path, before);
    const id = keep ?? (before ? idFor(before) : null);
    // The document keeps its id across the replacement, in this session and
    // the next: recorded first, then moved to the new inode.
    const record = before && id !== null ? await persistIdentity(path, before, id) : null;
    await ops.write(path, bytes);
    const after = await ops.stat(path);
    if (!after) throw notFound(path);
    unclaimed.delete(path);
    if (id) repoint(id, after);
    if (record && !describes(record, after))
      records.put(recordFor(path, after, record.id, record.fields));
    track(idFor(after), path, after);
    const entry = await entryFor(path, after);
    dropUrl(entry.id);
    notify(path, { id: entry.id });
    return entry;
  }

  async function write(path: string, record: WriteRecord, _opts?: WriteOptions) {
    path = normalize(path);
    if (record.type === "folder") return mkdir(path);
    return writeBytes(path, await recordBytes(record, path));
  }

  async function writeById(id: string, record: FileRecord, _opts?: WriteOptions) {
    return atIdPath(id, async (path) => {
      if (record.type === "folder") throw new YoreError(`EISDIR: ${path}`, "EISDIR");
      return writeBytes(path, await recordBytes(record, path), id);
    });
  }

  async function patchAt(path: string, partial: FileRecord, id?: string): Promise<FileEntry> {
    let entry = hasContent(partial)
      ? await writeBytes(path, await recordBytes(partial, path), id)
      : await readEntry(path);
    if (typeof partial.name === "string" && partial.name !== entry.name) {
      const to = join(dirname(path), partial.name);
      entry = await move(path, to);
    }
    // Other fields (icon, desktop position, …) live in a Yore attribute
    // where the volume keeps them; elsewhere they are left out.
    const at = entry.path ?? path;
    const info = await ops.stat(at);
    if (!info) throw notFound(at);
    await storeFields(at, info, partial);
    return { ...entry, ...(await storedFields(at, info)) };
  }

  /** Where a patch renames its file to, if it does. */
  function patchTarget(path: string, partial: FileRecord): string | null {
    return typeof partial.name === "string" ? join(dirname(path), partial.name) : null;
  }

  async function patch(path: string, partial: FileRecord) {
    path = normalize(path);
    const to = patchTarget(path, partial);
    return inOrder(to === null ? [path] : [path, to], () => patchAt(path, partial));
  }

  async function patchById(id: string, partial: FileRecord) {
    return atIdPath(
      id,
      (path) => patchAt(path, partial, id),
      (path) => Promise.resolve(patchTarget(path, partial)),
    );
  }

  async function mkdir(path: string, _opts?: MkdirOptions): Promise<FileEntry> {
    path = normalize(path);
    const existed = await ops.stat(path);
    if (existed && existed.kind !== "directory")
      throw new YoreError(`EEXIST: ${path} is a file`, "EEXIST");
    if (!existed) await ops.mkdir(path, true);
    const info = await ops.stat(path);
    if (!info) throw notFound(path);
    const entry = await entryFor(path, info);
    if (!existed) {
      track(idFor(info), path, info);
      notify(path, { id: entry.id });
    }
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
    else await inOrder([path], () => writeBytes(path, new Uint8Array()));
    let closed = false;
    const guard = () => {
      if (closed) throw new Error("EBADF: writer is closed");
    };
    const changed = async () => {
      const info = await ops.stat(path);
      if (!info) return;
      track(idFor(info), path, info);
      notify(path, { id: idFor(info) });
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
        await inOrder([path], async () => {
          await ops.append(path, bytes);
          size += bytes.byteLength;
          await changed();
        });
      },
      async truncate(length) {
        guard();
        if (length < 0 || length > size) throw new RangeError("truncate size out of range");
        await inOrder([path], async () => {
          const bytes = await ops.read(path);
          await writeBytes(path, bytes.slice(0, length));
          size = length;
        });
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
    await adopt(from, info);
    const replaced = await ops.stat(to);
    await ops.move(from, to);
    // What the move replaced is gone (a case-only rename replaces nothing).
    if (replaced && !(replaced.device === info.device && replaced.inode === info.inode))
      forget(to, replaced);
    records.movePaths(from, to);
    unclaimed.delete(from);
    unclaimed.delete(to);
    const moved = await ops.stat(to);
    if (!moved) throw notFound(to);
    notifyMove(from, to, idFor(moved), moved);
    return entryFor(to, moved);
  }

  async function copyInto(from: string, to: string): Promise<void> {
    const info = await ops.stat(from);
    if (!info) throw notFound(from);
    if (info.kind === "directory") {
      await ops.mkdir(to, false);
      for (const item of await ops.list(from))
        await copyInto(join(from, item.name), join(to, item.name));
    } else await ops.copy(from, to);
    const copied = await ops.stat(to);
    if (!copied) throw notFound(to);
    // A copy is a new file: never the original's id (whatever the host
    // copied), but its Yore-only fields.
    if (attributes) await attributes.remove(to, IDENTITY).catch(() => undefined);
    const fields = await storedFields(from, info);
    if (Object.keys(fields).length) await storeFields(to, copied, fields as FileRecord);
  }

  async function copy(from: string, to: string): Promise<FileEntry> {
    from = normalize(from);
    to = normalize(to);
    if (await ops.stat(to)) throw new YoreError(`EEXIST: ${to}`, "EEXIST");
    await copyInto(from, to);
    const copied = await ops.stat(to);
    if (!copied) throw notFound(to);
    track(idFor(copied), to, copied);
    const entry = await entryFor(to, copied);
    notify(to, { id: entry.id });
    return entry;
  }

  async function removeTree(path: string, info: RealStat): Promise<void> {
    if (info.kind === "directory")
      for (const item of await ops.list(path)) await removeTree(join(path, item.name), item.stat);
    await ops.remove(path);
    forget(path, info);
  }

  async function remove(path: string): Promise<void> {
    path = normalize(path);
    const info = await ops.stat(path);
    if (!info) throw notFound(path);
    await adopt(path, info);
    const id = idFor(info);
    await removeTree(path, info);
    gone.add(id);
    dropUrl(id);
    seen.delete(id);
    vacate(path);
    notify(path, { kind: "remove", id });
  }

  async function removeById(id: string): Promise<void> {
    if ((await resolvePath(id)) === null) return;
    await atIdPath(id, (path) => remove(path));
  }

  async function renameById(
    id: string,
    {
      name,
      parentId,
      overwrite,
    }: { name?: string; parentId?: string | null; overwrite?: boolean } = {},
  ): Promise<FileEntry> {
    let to = "";
    return atIdPath(
      id,
      async (from) => {
        if (to === from) return readEntry(from);
        if (!overwrite && (await ops.stat(to))) throw new YoreError(`EEXIST: ${to}`, "EEXIST");
        return move(from, to);
      },
      async (from) => {
        const parent = parentId ? await requirePath(parentId) : dirname(from);
        to = join(parent, name ?? basename(from));
        return to;
      },
    );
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
    await adopt(path, info);
    const id = idFor(info);
    const trashed = await panels.trash(path);
    // It keeps its inode (and so its id) in the Trash.
    records.movePaths(path, normalize(trashed));
    unclaimed.delete(path);
    dropUrl(id);
    seen.delete(id);
    vacate(path);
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
    writeText: (path: string, text: string) =>
      inOrder([normalize(path)], () => writeText(path, text)),
    writeBlob: (path: string, bytes: Uint8Array) =>
      inOrder([normalize(path)], () => writeBlob(path, bytes)),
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
      const entry = await readEntry(path);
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
    write: (path: string, record: WriteRecord) =>
      inOrder([normalize(path)], () => write(path, record)),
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
    mkdir: (path: string) => inOrder([normalize(path)], () => mkdir(path)),
    patch,
    move: (from: string, to: string) =>
      inOrder([normalize(from), normalize(to)], () => move(from, to)),
    rename: (from: string, to: string) =>
      inOrder([normalize(from), normalize(to)], () => move(from, to)),
    remove: (path: string) => inOrder([normalize(path)], () => remove(path)),
    copy: (from: string, to: string) =>
      inOrder([normalize(from), normalize(to)], () => copy(from, to)),
    mkAlias: () => Promise.reject(unsupported("Aliases")),
    // A real file is never a Yore alias: resolving one is the file itself.
    resolveAlias: (path: string) => stat(path),
    moveToTrash: (path: string) => inOrder([normalize(path)], () => moveToTrash(path)),
    restoreFromTrash: () => Promise.reject(unsupported("Restoring from the Trash")),
    emptyTrash: () => Promise.reject(unsupported("Emptying the Trash")),
    uniqueName,
    watch,
    invalidate: notify,
    async statById(id: string) {
      const path = await resolvePath(id);
      return path === null ? null : stat(path);
    },
    async readById(id: string) {
      return read(await requirePath(id));
    },
    writeById,
    patchById,
    removeById,
    renameById,
    pathFor: resolvePath,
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
