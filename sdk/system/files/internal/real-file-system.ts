// The Files contract over the host's real files, for a standalone app.
//
// No inode database: a path is a real absolute path, and every operation goes
// through the platform's RealFileOperations (sdk/platform/real-files.ts). What
// a real file cannot carry — Yore-only folders — rejects with ENOTSUP, as its
// versions and sessions do where the host keeps none (real-file-versions.ts).
// This file only says what happened to each file; which versions that makes is
// the history's own affair, after the save. Removable
// volumes (an installed disc at /Discs/<Volume>) mount over it through
// removable-mounts.ts, the VFS's mount()/unmount() contract.
//
// Ids are `real:<device>:<inode>:<birth>`, so a document keeps its identity
// when Finder renames or moves it (pathFor asks the host where the inode is
// now), and a later file given the same inode number is never taken for it.
// (A volume that reports no birth times gets `real:<device>:<inode>-<session>`
// instead: nothing there can tell the two apart once the session ends.)
// A save replaces the inode (atomic temp + rename), so the first id a path
// was given stays its id: a save re-points that id at the new inode instead
// of minting another, and records it in the private records
// (real-file-records.ts) so it is the document's id in the next session and
// in every other app too, wherever the file is certainly the same one.
//
// Records: a directory is `{ type: "folder" }`, a file `{ type: "file", mime,
// size, modifiedAt }`, plus `body` (its text) when a stat or read finds it
// is text. Writes store the bytes a Mac app expects: a note's
// body as UTF-8 (verbatim, even when it begins with `data:`), an image's
// data URL or Blob as its bytes.
import { YoreError } from "../../../std/errors.ts";
import { isInTrash } from "./trash-path.ts";
import type { CopyWatch } from "../../../platform/copy-steps.ts";
import { filePanelHost } from "../../../platform/file-panels.ts";
import {
  REAL_WRITE_TEMP_PREFIX,
  type IsContent,
  type RealFileHold,
  type RealFileOperations,
  type RealMoving,
  type RealName,
  type RealFileSource,
  type RealStat,
} from "../../../platform/real-files.ts";
import { createLateAnswers } from "../../../platform/late-answers.ts";
import { createReadUrl } from "../../../platform/read-url.ts";
import { createBlobAddress } from "../../../platform/blob-files.ts";
import type { FileContentUrl } from "../../../platform/file-content.ts";
import type {
  CheckpointOptions,
  FolderName,
  ItemOptions,
  MkdirOptions,
  MoveOptions,
  RenameOptions,
  SessionOptions,
  RestoreOptions,
  WriteOptions,
} from "../../files.ts";
import type { FileEntry, FileRecord, WriteRecord } from "./entries.ts";
import { forDesktop } from "../../program/internal/calling.ts";
import type { Program } from "../../program/internal/program.ts";
import { mayHaveThumbnail, type ThumbnailAsk } from "./file-thumbnail.ts";
import type { FileSystemHost } from "./files-binding.ts";
import { createDiskWatches } from "./disk-watches.ts";
import { hears, vfsWatch, type WatchOptions } from "./file-watch.ts";
import { asBlob, checkOffset, type FileWriter, type OpenWriteOpts } from "./open-write.ts";
import { SERVICE_RECORDS } from "./closed-records.ts";
import {
  anotherItem,
  isSeen,
  keepYoreFiles,
  ledTo,
  type CopiesHeld,
  type KeptPlaces,
  type SeenItem,
} from "./kept-files.ts";
import { mimeForName } from "./mime.ts";
import { hasOnlySeen, notAsSeen, type Sight } from "./sight.ts";
import { driveHost, onDriveLeaving } from "../../../platform/drives.ts";
import { fileServersHost } from "../../../platform/file-servers.ts";
import { withRemovableMounts } from "./removable-mounts.ts";
import { contentBlob } from "./record-content.ts";
import type { VersionRow, WriteCtx } from "./file-records.ts";
import { createFileSession, type FileSession } from "./file-session.ts";
import {
  backupsOf,
  beforeHistoryCloses,
  NOT_KEPT,
  offerVersionedFiles,
  realFileHistory,
  type FileMoment,
  type FileVersionContent,
  type FolderLists,
  type VersionedFiles,
  type Whereabouts,
} from "./real-file-versions.ts";
import { answerOf, asideKey, besideName, type SaveAnswer } from "./answered-save.ts";
import { createWindowSessions } from "./window-sessions.ts";
import type { FolderKind } from "./files-binding.ts";
import { checkAppDataId } from "./vfs-folders.ts";
import type { ListRequest, VfsEvent, VfsListener } from "./vfs-instance.ts";
import {
  createMemoryRealFileRecords,
  type RealFileReceipt,
  type RealFileRecord,
  type RealFileRecords,
} from "./real-file-records.ts";
import { checkByteCount, SHORTFALL_UNCHECKED, storageShortfall } from "./storage-shortfall.ts";

export interface RealFileSystemOptions {
  readonly ops: RealFileOperations;
  /** The folder app data folders are in (`~/Library/Application Support/Yore`).
   *  Yore's own databases beside them are closed (kept-files.ts). */
  readonly appDataRoot: string;
  /** What else this host has that a program may not reach, or is asked about:
   *  said by each, so that none is forgotten. */
  readonly closed: Pick<KeptPlaces, "yore" | "asked" | "open">;
  /** Yore's private records of real files: persisted ids, and display fields
   *  on volumes without attributes. Without them, both last for the
   *  session. */
  readonly records?: RealFileRecords;
  /** Where the host keeps the user's named folders, where that is not the
   *  usual name in the home folder (Linux's `user-dirs.dirs`). */
  readonly folders?: Partial<Readonly<Record<FolderName, string>>>;
  /** Putting back and emptying what is in the Trash, where the host can
   *  (macOS leaves both to Finder). */
  readonly trash?: RealTrash;
  /** The program or web address the file at `path` stands for, where the host
   *  has files that do (Linux's `.desktop` files): it opens that, and wears its
   *  icon. */
  readonly launcher?: (path: string) => RealLauncher | null;
  /** The file such a host keeps a web address in, from its name. */
  readonly shortcut?: (
    name: string,
    url: string,
    icon: string | null,
  ) => { readonly name: string; readonly text: string };
  /** The folder the neighbors' shared folders are mounted at, while it is. */
  readonly neighbors?: () => string | null;
  /** The small picture a neighbor makes of the file mounted at `path` there, or
   *  null for none. Without it the neighbors' files have none. */
  readonly neighborPicture?: (path: string, ask: ThumbnailAsk) => Promise<Blob | null>;
  /** Folders with Yore's own things, beside the app data, that no emulated
   *  program is shown: the settings, the services' records. */
  readonly yoreFolders?: readonly string[];
  /** Whether a folder is the top of a disc, or too wide to be one program's. */
  readonly folderKind?: (path: string) => FolderKind | null;
  /** Whether a real path is on another computer, whoever mounted it here. */
  readonly isShared?: (path: string) => boolean;
}

export type RealLauncher = {
  readonly label: string;
  readonly icon?: string;
} & ({ readonly appId: string } | { readonly url: string });

/** A host's Trash, beside `FilePanelHost.trash`, which moves items to it. */
export interface RealTrash {
  /** Moves a trashed item back, by way of `moving`; resolves with where it
   *  is. */
  restore(trashed: string, moving: RealMoving): Promise<string>;
  empty(): Promise<void>;
  /** Where the item at this real path in the Trash folder was; null when that
   *  is not known. Without it the Trash is open to every program. */
  readonly cameFrom?: (trashed: string) => Promise<string | null>;
  /** The trashed items that are not in the Trash folder: each is in the trash
   *  of the volume it was on. */
  elsewhere?(): Promise<readonly string[]>;
  /** The folders those are in, or would be: something may be put there. */
  places?(): Promise<readonly string[]>;
  /** The item at this path in the Trash was deleted. */
  forget?(trashed: string): Promise<void>;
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
/** An id that names the inode the file had when it was given, and its birth
 *  time in microseconds where the host reports one — or, where it reports
 *  none, the session that gave it (nothing else can tell the file from a
 *  later one given the same number). */
const INODE_ID = /^real:(\d+):(\d+)(?::(\d+)|-([a-z0-9]+))?$/;
/**
 * The Yore-only fields a real file may carry, each checked by type. An
 * attribute can arrive with a file from anywhere (an archive, a copy from
 * another machine), so only display fields are read from one: nothing that
 * chooses an app, an alias target, bytes or identity.
 */
const GLYPH = /^px-[a-z0-9-]+$/;
const STORED_FIELD_TYPES: Record<string, (value: unknown) => boolean> = {
  // A FileIcon (`{ base, inside? }`, glyph names); a bare glyph name is the
  // form earlier versions stored.
  icon: (value) => {
    if (typeof value === "string") return GLYPH.test(value);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const { base, inside, ...rest } = value as Record<string, unknown>;
    return (
      Object.keys(rest).length === 0 &&
      typeof base === "string" &&
      GLYPH.test(base) &&
      (inside === undefined || (typeof inside === "string" && GLYPH.test(inside)))
    );
  },
  x: (value) => typeof value === "number" && Number.isFinite(value),
  y: (value) => typeof value === "number" && Number.isFinite(value),
  // Its place along Quick Launch.
  ordinal: (value) => typeof value === "number" && Number.isFinite(value),
};

/** The item itself where `stat` was reached by a link: the link. What Yore
 *  keeps about a link is the link's, not its target's. */
function own(stat: RealStat): RealStat {
  if (!stat.link) return stat;
  const { device, inode, createdAt } = stat.link;
  const base = { kind: "file" as const, size: 0, modifiedAt: 0, device, inode };
  return createdAt === undefined ? base : { ...base, createdAt };
}

/**
 * Fields that vouch for a file's content: an installed disc's receipt (its
 * package version and checksum, packages/internal/install.ts). They are kept
 * only in Yore's records (real-file-records.ts) — an attribute could arrive
 * on a downloaded file and vouch for bytes nobody checked — with the file's
 * size and modified time when they were given, and they count only while
 * the file still has both.
 */
const RECEIPT_FIELD_TYPES: Record<string, (value: unknown) => boolean> = {
  pkgVersion: (value) =>
    (typeof value === "number" && Number.isSafeInteger(value)) ||
    (typeof value === "string" && value.length > 0 && value.length <= 128),
  sha256: (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value),
  kind: (value) => typeof value === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value),
  adoptAttempt: (value) => typeof value === "string" && value.length > 0 && value.length <= 128,
};

/** `record`'s receipt fields. */
function receiptPart(record: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(([key, value]) => RECEIPT_FIELD_TYPES[key]?.(value) === true),
  );
}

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

/** A birth time to the microsecond, as ids carry it. */
function micros(createdAt: number): number {
  return Math.round(createdAt * 1000);
}

/** Whether two birth times are known and the same moment. */
function sameMoment(a: number | null | undefined, b: number | null | undefined): boolean {
  return a !== null && a !== undefined && b !== null && b !== undefined && micros(a) === micros(b);
}

/** A file's inode, and its birth time to the microsecond where the host
 *  reports one: what tells it from a later file given the same number. */
function inodeKey(stat: Pick<RealStat, "device" | "inode" | "createdAt">): string {
  const born = stat.createdAt === undefined ? "" : `:${String(micros(stat.createdAt))}`;
  return `${String(stat.device)}:${String(stat.inode)}${born}`;
}

/** The id of the link that `stat` was reached by, whose entry has the id of what
 *  it leads to; null when it was reached by none. */
const linkIdOf = (stat: RealStat): string | null =>
  stat.link ? `link:${inodeKey(own(stat))}` : null;

/** Whether `stat` was reached by a link that leads somewhere: its path is the
 *  link's, and what it says is of an item that is elsewhere. */
const isElsewhere = (stat: RealStat): boolean => stat.link !== undefined && !stat.link.broken;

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

/** The largest file a stat hands back with its `body` text: a stat is asked
 *  of many a file whose content nobody wants. */
const STAT_BODY_MAX = 4 * 1024 * 1024;
/** From this size on a file is read as its bytes are asked for, where the
 *  host can (`openBlob`), and not into memory: a disc, a machine's disk. */
const LARGE_FILE = 64 * 1024 * 1024;
/** The same of a read, which asks for the content: a deck or a page with its
 *  pictures inside is many megabytes, and must open again. */
const READ_BODY_MAX = 256 * 1024 * 1024;
/** The time a program that saves takes at most from making the new file to
 *  giving it the old one's name. */
const REPLACED_WITHIN_MS = 10_000;
/** How long the name of an open document may be another file's, or none's,
 *  before that is more than a program's way of saving. */
const SETTLES_MS = 1000;
/** How long late answers are gathered before they are told of. */
const LATE_MS = 200;
/** How long nothing in a folder that is to be deleted may answer, at first (a
 *  disk may have to start) and after that. */
const REMOVE_WAITS = { first: 10_000, quiet: 2000 };

function isTextMime(mime: string): boolean {
  return (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "image/svg+xml"
  );
}

/** A file's text, or null when it is none: its name says what it is, or its
 *  bytes do (UTF-8 with no NUL). */
function textOf(mime: string, bytes: Uint8Array): string | null {
  if (!isTextMime(mime) && (mime !== "application/octet-stream" || bytes.includes(0))) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function hasContent(record: object): boolean {
  return "body" in record || "blob" in record || "blobs" in record;
}

/** `run`'s answer, or `fallback` when it throws (reported through `failed`).
 *  (Top level: ScriptC compiles no generic function nested in another.) */
function guarded<T>(failed: (error: unknown) => void, run: () => T, fallback: T): T {
  try {
    return run();
  } catch (error) {
    failed(error);
    return fallback;
  }
}

/** `records`, with every failure warned about once and answered as if they
 *  held nothing. */
function bestEffort(records: RealFileRecords): RealFileRecords {
  let warned = false;
  const failed = (error: unknown) => {
    if (warned) return;
    warned = true;
    console.warn("[real-files] records unavailable; ids last for this session:", error);
  };
  return {
    at: (device, inode) => guarded(failed, () => records.at(device, inode), null),
    atPath: (path) => guarded(failed, () => records.atPath(path), []),
    byId: (id) => guarded(failed, () => records.byId(id), null),
    put: (record) => {
      guarded(
        failed,
        () => {
          records.put(record);
        },
        undefined,
      );
    },
    remove: (device, inode) => {
      guarded(
        failed,
        () => {
          records.remove(device, inode);
        },
        undefined,
      );
    },
    movePaths: (from, to) => {
      guarded(
        failed,
        () => {
          records.movePaths(from, to);
        },
        undefined,
      );
    },
    unfinished: () => guarded(failed, () => records.unfinished(), []),
    setUnfinished: (path, isThere) => {
      guarded(
        failed,
        () => {
          records.setUnfinished(path, isThere);
        },
        undefined,
      );
    },
    close: () => {
      guarded(
        failed,
        () => {
          records.close();
        },
        undefined,
      );
    },
  };
}

/** An item of a folder that is listed: one in it, or in the Trash. */
interface Item extends Pick<RealName, "kind" | "target"> {
  readonly at: string;
}
/** What an item that was asked about is. No entry: it is gone, or leads
 *  nowhere. */
type Look = { readonly entry: FileEntry | null } | { readonly failed: unknown };

/** The order a backend's operations keep (see "Order" in it). */
interface PathOrder {
  readonly tails: Map<string, Promise<void>>;
  readonly requirePath: (id: string) => Promise<string>;
}

/** Runs `run` after every earlier operation on any of `keys`, and before any
 *  later one. (Top level: ScriptC compiles no generic function nested in
 *  another.) */
function inOrder<T>(order: PathOrder, keys: readonly string[], run: () => Promise<T>): Promise<T> {
  const { tails } = order;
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

/** How often the way to an item is looked for while another program puts other
 *  items in it. */
const TURNS = 20;

/** Whether an operation found another item at its path than the one it is for,
 *  and did nothing. */
const foundAnother = (error: unknown): boolean =>
  error instanceof YoreError && error.code === "EBUSY";

/** Whether there is nothing at the path any more, or no way there. */
const isGone = (error: unknown): boolean =>
  ["ENOENT", "ENOTDIR", "ELOOP"].includes(String(errorCode(error)));

/** Lets a failure be that says that the item is not at its path any more. */
const unlessGone = (error: unknown): void => {
  if (!foundAnother(error) && !isGone(error)) throw error;
};

/** Runs `run` anew, from where it looks for its item, as often as it finds
 *  another there. */
async function onItsItem<T>(run: () => Promise<T>): Promise<T> {
  for (let turn = 1; ; turn++)
    try {
      return await run();
    } catch (error) {
      if (!foundAnother(error) || turn === TURNS) throw error;
    }
}

/** Runs `run` on the id's current path, in order on the id and the path
 *  (and `alsoAt(path)`, when the operation reaches a second path). It is run
 *  anew when the path leads elsewhere by the time it is used, unless it `did`
 *  something already. */
function atIdPath<T>(
  order: PathOrder,
  id: string,
  run: (path: string, did: () => void) => Promise<T>,
  alsoAt: (path: string) => Promise<string | null> = () => Promise.resolve(null),
): Promise<T> {
  return inOrder(order, [`id:${id}`], async () => {
    const done = new Set<string>();
    const did = () => void done.add(id);
    for (let turn = 1; ; turn++) {
      const path = await order.requirePath(id);
      const other = await alsoAt(path);
      try {
        return await inOrder(order, other === null ? [path] : [path, other], () => run(path, did));
      } catch (error) {
        // (The way there may go between two looks at it, too.)
        const lost = isGone(error);
        if (done.size || !(foundAnother(error) || lost)) throw error;
        if (turn < TURNS) continue;
        throw lost ? error : new YoreError(`${path} is in another folder's place`, MOVED);
      }
    }
  });
}

/** A document's folder is not where it was, and another has its name. */
const MOVED = "EMOVED";

export function createRealFileSystem(options: RealFileSystemOptions): FileSystemHost {
  return withRemovableMounts(realFiles(options));
}

function realFiles(options: RealFileSystemOptions): FileSystemHost {
  const { appDataRoot } = options;
  const trashFolder = options.folders?.trash;
  const guard = keepYoreFiles(options.ops, {
    ...options.closed,
    appDataRoot,
    trash: trashFolder,
    cameFrom: options.trash?.cameFrom,
    open: [...(trashFolder === undefined ? [] : [trashFolder]), ...(options.closed.open ?? [])],
    records: SERVICE_RECORDS.map((id) => join(appDataRoot, id)),
    isShared: options.isShared,
  });
  const { ops } = guard;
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
  /** This session's mark on the ids of files whose volume reports no birth
   *  times: such an id names its file only for this session. */
  const sessionTag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  // ── Identity ─────────────────────────────────────────────────────────
  // canonical: inode → the id of the file now at that inode, once this
  // session has had to decide it (absent: the inode's own `real:` id).
  // current: id → the inode it names now (absent: the one in the id). Both
  // are this session's; a persisted id is adopted into them from the records
  // the first time its file is looked at.
  const canonical = new Map<string, string>();
  const current = new Map<string, Pick<RealStat, "device" | "inode" | "createdAt">>();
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
  // has yet to report. `byLink`: only a link to it is known, and `path` is that
  // link's. What becomes of the link does not happen to the item.
  const seen = new Map<
    string,
    { path: string; signature: string; folder: boolean; byLink: boolean }
  >();
  const signatureOf = (stat: RealStat) => `${String(stat.modifiedAt)}:${String(stat.size)}`;

  function track(id: string, path: string, stat: RealStat): void {
    const known = seen.get(id);
    const byLink = isElsewhere(stat);
    // Another way to what is known already.
    if (byLink && known) path = known.path;
    seen.set(id, {
      path,
      signature: signatureOf(stat),
      folder: stat.kind === "directory",
      byLink: byLink && (known?.byLink ?? true),
    });
    const dir = dirname(path);
    if ((!known || dirname(known.path) !== dir) && !diskWatches.covers(dir)) diskWatches.sync();
  }

  /** The item `id`, known by a link to it, is at `path`. (What it held stays as
   *  it was seen: a change since then is still told.) */
  function located(id: string, path: string): void {
    const known = seen.get(id);
    if (!known) return;
    seen.set(id, { ...known, path, byLink: false });
    if (!diskWatches.covers(dirname(path))) diskWatches.sync();
  }

  // ── Order ────────────────────────────────────────────────────────────
  // Every mutation of a path and every watcher classification of it run one
  // after another, keyed by path (and an id-keyed operation first by its
  // id, so the path it resolves is current). A save re-points its id at the
  // new inode before anything else looks at that path: a second save, a
  // path write, or the host's report of the save's own rename.
  const tails = new Map<string, Promise<void>>();
  const order: PathOrder = { tails, requirePath: (id) => requirePath(id) };

  // ── Records ──────────────────────────────────────────────────────────
  // An id is only given back to a file that is certainly the one it was
  // given to. Across sessions that means the same inode, born at the same
  // time. A document deleted while no Yore app ran, and a new file at its
  // path or with its inode number, are different files; an atomic save made
  // by another app in the meantime cannot be told apart from that, so it
  // leaves the old id naming nothing and the file gets an id of its own.
  // Where a volume reports no birth times nothing is certain once the
  // session that saw a file ends, so a saved id is not found again there.
  // Within a session the inode and the watcher decide, as they always have.

  /** Whether `record` is likely the file `stat` describes: the same inode,
   *  born at the same time where both say, else on the same device. Enough
   *  for display fields; never for identity. */
  function likely(record: RealFileRecord, stat: RealStat): boolean {
    if (record.inode !== stat.inode) return false;
    const born = stat.createdAt ?? null;
    if (record.createdAt !== null && born !== null) return record.createdAt === born;
    return record.device === stat.device;
  }

  /** Whether `record` is certainly the file `stat` describes: the same inode,
   *  born at the same time (a remount changes only the device number). */
  function certainly(record: RealFileRecord, stat: RealStat): boolean {
    return record.inode === stat.inode && sameMoment(record.createdAt, stat.createdAt);
  }

  // ── Held files (volumes without birth times) ─────────────────────────
  // With no birth time an inode number proves nothing once its file may
  // have been deleted: the host gives the number to the next file, which
  // can even have the same size and modified time (a restore, a coarse
  // clock). A file this backend holds open keeps its number — no other file
  // can have it — and says whether it is still linked. So a file's id is
  // held from the moment it is first handed out by a stat, a read, a save or
  // a by-id call, up to HOLD_LIMIT files, the least recently used let go
  // first. An id names its file only while it is held, and an id once
  // handed out is never held again later: one let go, or handed out by a
  // listing (which holds nothing, so enumerating a folder opens no file and
  // lets go of none), names nothing by id; the file, stat'ed again, gets a
  // new id that is held.
  //
  // Where only a held file's path can be found (`ops.pathNeedsHold`), files
  // with birth times are held the same way, but only to be found: their ids
  // are still settled by their birth, and one let go keeps its id.
  const HOLD_LIMIT = 128;
  const kept = new Map<string, RealFileHold>();
  // The files this backend held when they lost their last name, and when.
  const ended = new Map<string, number>();
  // Ids of files on volumes without birth times this session has handed out.
  const bound = new Set<string>();
  // Opens one file at a time: never more than HOLD_LIMIT + 1 held at once.
  let opening: Promise<unknown> = Promise.resolve();

  /** Whether a file is held once its id is handed out. */
  const isHeldKind = (stat: RealStat): boolean =>
    ops.hold !== undefined &&
    stat.kind === "file" &&
    (stat.createdAt === undefined || ops.pathNeedsHold === true);

  /** Holds `id`'s file (on a volume without birth times, or where only a
   *  held file can be found). Only for an id
   *  being handed out now, or a file this backend just wrote: anything else
   *  could be a later file given the same number. */
  function holdId(id: string, path: string, stat: RealStat): Promise<void> {
    const run = opening.then(async () => {
      if (!ops.hold || !isHeldKind(stat) || gone.has(id)) return;
      if (heldAt(id, stat)) return;
      letGo(id);
      if (stat.createdAt === undefined) bound.add(id);
      const hold = await ops.hold(path).catch(() => null);
      if (!hold) return;
      // Replaced between the stat and the open: not the file the id was given.
      const opened = hold.stat();
      if (!opened || opened.device !== stat.device || opened.inode !== stat.inode) {
        hold.close();
        return;
      }
      keepHeld(id, stat, hold);
    });
    opening = run.catch(() => undefined);
    return run;
  }

  /** `hold` holds `id`'s file. */
  function keepHeld(id: string, stat: RealStat, hold: RealFileHold): void {
    letGo(id);
    if (stat.createdAt === undefined) bound.add(id);
    kept.set(id, hold);
    resting.delete(id);
    for (const [oldest] of kept) {
      if (kept.size <= HOLD_LIMIT) break;
      release(oldest);
    }
  }

  /** `id`'s file is held no more. That proves nothing then: the id names
   *  nothing from now on, but for a file whose birth time still does. */
  function release(id: string): void {
    if (bound.has(id)) retire(id);
    else letGo(id);
  }

  // The files let go of so that their drive can be ejected, as they were then,
  // the last HOLD_LIMIT of them. Each keeps its id: until it is held again (its
  // drive may stay) a file that looks the same is that file. Not once the drive
  // is gone: the next may have one with the same number.
  const resting = new Map<string, { readonly path: string; readonly stat: RealStat }>();

  /** Whether `id` rests, and the file `stat` describes is its file. */
  function restsAt(id: string, stat: RealStat): boolean {
    const was = resting.get(id)?.stat;
    return (
      was !== undefined &&
      inodeKey(was) === inodeKey(stat) &&
      (stat.createdAt !== undefined || signatureOf(was) === signatureOf(stat))
    );
  }

  function rest(id: string): void {
    const stat = kept.get(id)?.stat() ?? null;
    const path = seen.get(id)?.path;
    if (!stat || stat.links === 0 || path === undefined) {
      release(id);
      return;
    }
    letGo(id);
    resting.delete(id);
    resting.set(id, { path, stat });
    for (const [oldest] of resting) {
      if (resting.size <= HOLD_LIMIT) break;
      resting.delete(oldest);
    }
  }

  // A file that is held only to be found again keeps its drive from being
  // ejected. One that a window has open stays: the drive is in use.
  const letDriveGo = async (folder: string): Promise<void> => {
    await opening;
    const device = async (path: string) => (await ops.stat(path).catch(() => null))?.device;
    // A folder that is there without its drive (it went already, and has a
    // line in /etc/fstab) is on the disk below, whose files stay.
    const [drive, below] = await Promise.all([device(folder), device(dirname(folder))]);
    for (const id of new Set([...kept.keys(), ...urls.keys()])) {
      const isThere =
        (seen.get(id)?.path.startsWith(`${folder}/`) ?? false) ||
        (drive !== undefined && drive !== below && kept.get(id)?.stat()?.device === drive);
      if (!isThere || windowSessions.isOpen(id)) continue;
      dropUrl(id);
      if (kept.has(id)) rest(id);
    }
  };
  const restingIn = (folder: string) =>
    [...resting].filter(([, { path }]) => path.startsWith(`${folder}/`));
  onDriveLeaving({
    letGo: letDriveGo,
    async takeBack(folder) {
      for (const [id, { path }] of restingIn(folder)) {
        const stat = await ops.stat(path).catch(() => null);
        if (stat && restsAt(id, stat)) await holdId(id, path, stat);
      }
    },
    forget(folder) {
      for (const [id] of restingIn(folder)) {
        resting.delete(id);
        release(id);
      }
      return Promise.resolve();
    },
  });

  function letGo(id: string): void {
    kept.get(id)?.close();
    kept.delete(id);
  }

  /** Whether `id`'s file is held, still linked, and is the file `stat`
   *  describes. (A use counts as recent: it is let go last.) */
  function heldAt(id: string, stat: RealStat): boolean {
    const hold = kept.get(id);
    const now = hold?.stat() ?? null;
    if (!hold || !now || now.links === 0 || now.device !== stat.device || now.inode !== stat.inode)
      return false;
    kept.delete(id);
    kept.set(id, hold);
    return true;
  }

  /** Whether the file at `id`'s inode is certainly the file `id` was given
   *  to. Birth times settle it in the inode key. With none, only a held file
   *  does, or one that rests. Folders are never replaced by a save. */
  function stillHolds(id: string, stat: RealStat): boolean {
    if (stat.createdAt !== undefined || stat.kind === "directory") return true;
    return heldAt(id, stat) || restsAt(id, stat);
  }

  /** Whether the file `stat` describes is certainly not `id`'s: on a volume
   *  without birth times, the file `id` holds, or held until its drive was to be
   *  ejected, was deleted or is another. */
  function disproved(id: string, stat: RealStat): boolean {
    if (stat.createdAt !== undefined || stat.kind !== "file") return false;
    return (kept.has(id) && !heldAt(id, stat)) || (resting.has(id) && !restsAt(id, stat));
  }

  /** When the file `id` lost its last name, if this backend held it then. (Not
   *  when it holds what another program of Yore's has replaced since.) */
  function endOf(id: string): number | null {
    const last = kept.get(id)?.stat();
    if (last?.links !== 0) return ended.get(id) ?? null;
    const known = records.byId(id) ?? inodeOfId(id);
    if (!known) return last.changedAt;
    // (Moved to another disk it may have the same number there.)
    const born = known.createdAt ?? null;
    const same =
      known.inode === last.inode &&
      (born === null || last.createdAt === undefined
        ? known.device === last.device
        : sameMoment(born, last.createdAt));
    return same ? last.changedAt : null;
  }

  /** `id` names nothing any more. */
  function retire(id: string): void {
    gone.add(id);
    const end = endOf(id);
    if (end !== null) ended.set(id, end);
    letGo(id);
    resting.delete(id);
    const held = current.get(id);
    if (held && canonical.get(inodeKey(held)) === id) canonical.delete(inodeKey(held));
    current.delete(id);
    dropUrl(id);
  }

  /** The record of the file at `path`, for its display fields. */
  function recordOf(path: string, stat: RealStat): RealFileRecord | null {
    const held = records.at(stat.device, stat.inode);
    if (held) return likely(held, stat) ? held : null;
    // A remounted volume: the device number moved; the path and birth did not.
    return records.atPath(path).find((r) => r.device !== stat.device && certainly(r, stat)) ?? null;
  }

  /** The record whose id the file at `path` certainly holds. */
  function identityOf(path: string, stat: RealStat): RealFileRecord | null {
    const held = records.at(stat.device, stat.inode);
    if (held) return held.id !== null && certainly(held, stat) ? held : null;
    return (
      records
        .atPath(path)
        .find((r) => r.id !== null && r.device !== stat.device && certainly(r, stat)) ?? null
    );
  }

  function recordFor(
    path: string,
    stat: RealStat,
    id: string | null,
    fields: Readonly<Record<string, unknown>> | null,
    receipt: RealFileReceipt | null,
  ): RealFileRecord {
    const createdAt = stat.createdAt ?? null;
    return { device: stat.device, inode: stat.inode, createdAt, path, id, fields, receipt };
  }

  /** The receipt fields of the file at `path`: none unless its record is
   *  certainly this file and it still has the size and modified time it had
   *  when they were given. */
  function receiptFields(path: string, stat: RealStat): Record<string, unknown> {
    if (stat.kind !== "file" || stat.createdAt === undefined) return {};
    const record = recordOf(path, stat);
    const receipt = record?.receipt;
    if (!record || !receipt || !certainly(record, stat)) return {};
    if (receipt.size !== stat.size || receipt.modifiedAt !== stat.modifiedAt) return {};
    return receiptPart(receipt.fields);
  }

  /** Gives the file at `path` the receipt fields `partial` carries, merged
   *  with those it still has, for its content as it is now. Not on a volume
   *  without birth times: no later session could be sure of the file. */
  function storeReceipt(path: string, stat: RealStat, partial: object): void {
    const given = receiptPart(partial);
    if (!Object.keys(given).length || stat.createdAt === undefined) return;
    const record = recordOf(path, stat);
    const fields = { ...receiptFields(path, stat), ...given };
    records.put(
      recordFor(path, stat, record?.id ?? null, record?.fields ?? null, {
        size: stat.size,
        modifiedAt: stat.modifiedAt,
        fields,
      }),
    );
  }

  /** `entry` after storing the receipt fields `record` carries. */
  function withReceipt(path: string, record: object, { entry, stat }: Written): FileEntry {
    if (!Object.keys(receiptPart(record)).length) return entry;
    storeReceipt(path, stat, record);
    return { ...entry, ...receiptFields(path, stat) };
  }

  /** Where the file a record certainly describes is now, or null. */
  async function holderOf(
    record: RealFileRecord,
  ): Promise<{ path: string; stat: RealStat } | null> {
    if (record.createdAt === null) return null;
    const found = await ops.pathOfInode(record.device, record.inode);
    if (found !== null) {
      const path = normalize(found);
      const stat = await ops.stat(path);
      if (stat && certainly(record, stat)) return { path, stat };
    }
    // A remount moved the device number: it is where it was.
    const stat = await ops.stat(record.path);
    if (stat && stat.device !== record.device && certainly(record, stat))
      return { path: record.path, stat };
    return null;
  }

  /** The Yore-only fields stored for the file at `path`: in its Yore
   *  attribute where the volume keeps them, else in its record. None when it
   *  has none or they cannot be read. `at`: another way to it. */
  async function storedFields(
    path: string,
    stat: RealStat,
    at = path,
  ): Promise<Record<string, unknown>> {
    // A link takes no attribute: asking for one asks its target.
    if (stat.link) return allowedFields({ ...recordOf(path, own(stat))?.fields });
    if (attributes && useAttributes(stat.device)) {
      try {
        const bytes = await attributes.get(at, STORED_FIELDS);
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
   *  the caller's error; nothing is reported stored that was not. False when
   *  `partial` holds none. `held`: the way to it while its place is held. */
  async function storeFields(
    path: string,
    stat: RealStat,
    partial: FileRecord,
    exact = false,
    held: (Pick<CopiesHeld, "setAttribute"> & { readonly at: string }) | null = null,
  ): Promise<boolean> {
    const fields = Object.entries(partial).filter(
      ([key, value]) =>
        key in STORED_FIELD_TYPES &&
        (value === null || value === undefined || STORED_FIELD_TYPES[key]?.(value) === true),
    );
    if (!fields.length) return false;
    const next = new Map(Object.entries(await storedFields(path, stat, held?.at)));
    for (const [key, value] of fields)
      if (value === null || value === undefined) next.delete(key);
      else next.set(key, value);
    const itself = own(stat);
    const record = recordOf(path, itself);
    if (attributes && !stat.link && useAttributes(stat.device)) {
      try {
        const text = JSON.stringify(Object.fromEntries(next));
        const value = new TextEncoder().encode(text);
        if (held) await held.setAttribute(held.at, STORED_FIELDS, value);
        else if (next.size) await attributes.set(path, STORED_FIELDS, value, { ...stat, exact });
        else await attributes.remove(path, STORED_FIELDS, { ...stat, exact });
        if (record?.fields) records.put({ ...record, fields: null });
        return true;
      } catch (error) {
        // (A copy has the permissions of its original, which may allow none.)
        const isShut = held && ["EACCES", "EPERM"].includes(String(errorCode(error)));
        if (errorCode(error) === "ENOTSUP") noAttributes.add(stat.device);
        else if (!isShut) throw error;
      }
    }
    store.put(
      recordFor(
        path,
        itself,
        record?.id ?? null,
        next.size ? Object.fromEntries(next) : null,
        record?.receipt ?? null,
      ),
    );
    return true;
  }

  /** Records that the file at `path` is the document `id` before a save
   *  replaces its inode; the save moves the record (and its display fields)
   *  to the replacement. A file with no birth time gets no id recorded: no
   *  later session could be sure of it. Returns the record, if any. */
  function persistIdentity(path: string, stat: RealStat, id: string): RealFileRecord | null {
    const record = recordOf(path, stat);
    if (stat.createdAt === undefined || (record?.id === id && record.path === path)) return record;
    const next = recordFor(path, stat, id, record?.fields ?? null, record?.receipt ?? null);
    records.put(next);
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
      letGo(id);
    }
    unclaimed.delete(path);
  }

  /** The id of the file at `path`: the one this session gave it, the one
   *  its record certainly gives it, or its inode's own. */
  function idFor(stat: RealStat, path: string): string {
    const key = inodeKey(stat);
    const held = canonical.get(key);
    if (held !== undefined) {
      if (!disproved(held, stat)) return held;
      retire(held);
    }
    if (unclaimed.get(path) !== key) {
      const persisted = identityOf(path, stat)?.id ?? null;
      if (persisted !== null) {
        repoint(persisted, stat);
        return persisted;
      }
      unclaimed.set(path, key);
    }
    const own = stat.createdAt === undefined ? `real:${key}-${sessionTag}` : `real:${key}`;
    if (disproved(own, stat)) retire(own);
    const holds = (id: string) => {
      if (gone.has(id)) return false;
      const holder = records.byId(id);
      return !holder || (holder.device === stat.device && certainly(holder, stat));
    };
    if (holds(own)) return own;
    // A document kept this inode's id when a save moved it to a new inode, or
    // the file this backend removed had it, or a record may name this file
    // and cannot be sure: this file gets an id of its own.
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
    gone.delete(id);
    ended.delete(id);
    resting.delete(id);
    // Kept even when the id is the inode's own: a document back at its first
    // inode number (a host that gives numbers out again) is still the
    // document, whatever the records say about where it was.
    current.set(id, { device: stat.device, inode: stat.inode, createdAt: stat.createdAt });
    canonical.set(inodeKey(stat), id);
  }

  /** The inode an id was made from, with its birth time where it says. */
  function inodeOfId(id: string): Pick<RealStat, "device" | "inode" | "createdAt"> | null {
    const match = INODE_ID.exec(id);
    if (!match) return null;
    const born = match[3];
    // Another session's id for a file with no birth time, or one with
    // neither: nothing says the file at that number now is the same one.
    if (born === undefined && match[4] !== sessionTag) return null;
    return {
      device: Number(match[1]),
      inode: Number(match[2]),
      ...(born === undefined ? {} : { createdAt: Number(born) / 1000 }),
    };
  }

  /** Where the file an id names is, by its inode: the inode this session saw
   *  it at, the one its record certainly names, or the one in the id itself
   *  (born when the id says). Null when that file is gone. */
  async function pathOfId(id: string): Promise<string | null> {
    if (gone.has(id)) return null;
    const held = current.get(id);
    // Its folder may get another name between the two looks.
    for (let turn = 1; held && turn <= TURNS; turn++) {
      const found = await ops.pathOfInode(held.device, held.inode);
      if (found === null) break;
      const path = normalize(found);
      const stat = await ops.stat(path);
      // A number given out again is another file, where birth times say so.
      if (stat && inodeKey(stat) === inodeKey(held) && stillHolds(id, stat)) return path;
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
    // An id with no birth time is sure of its file only while this session
    // knows the file.
    if (inode.createdAt === undefined && !seen.has(id)) return null;
    const found = await ops.pathOfInode(inode.device, inode.inode);
    if (found === null) return null;
    const path = normalize(found);
    const stat = await ops.stat(path);
    if (!stat || inodeKey(stat) !== inodeKey(inode) || !stillHolds(id, stat)) return null;
    // The inode is another document's now.
    const claimed = canonical.get(inodeKey(stat)) ?? recordOf(path, stat)?.id ?? null;
    return claimed === null || claimed === id ? path : null;
  }

  /** Where the id's file is: where its inode is, or — on a host that cannot
   *  say where an inode is (no `/.vol` for the volume) — where it was last
   *  seen, if the file there is still that inode, born then. A file another
   *  app put at its path (an atomic save, or a delete and a recreate) is
   *  never taken for it: nothing the host reports tells those apart from an
   *  unrelated file, not even a matching birth time (a restore keeps one,
   *  `utimes` sets one, a coarse clock repeats one). The id then names
   *  nothing, and the file, opened again by its path, has a new id. (Of one
   *  that a window has open the user is asked instead: `documentPath`.)
   *  (classify keeps asking `pathOfId`: a null answer is how it tells a
   *  replaced or removed file.) */
  async function resolvePath(id: string): Promise<string | null> {
    const path = await pathOfId(id);
    if (path !== null || gone.has(id)) return path;
    const record = records.byId(id);
    const last = seen.get(id)?.path ?? record?.path;
    if (last === undefined) return null;
    const info = await ops.stat(last);
    if (!info) return null;
    if (record) {
      if (!certainly(record, info)) return null;
      repoint(id, info);
      return last;
    }
    const target = current.get(id) ?? inodeOfId(id);
    if (!target || inodeKey(info) !== inodeKey(target) || !stillHolds(id, info)) return null;
    if (target.createdAt === undefined && !seen.has(id) && !current.has(id)) return null;
    return last;
  }

  /** The same for whoever goes on with the document: one that a window has open
   *  is the file that another program has put in its place since. */
  async function documentPath(id: string): Promise<string | null> {
    const found = await resolvePath(id);
    if (!windowSessions.isOpen(id)) return found;
    const last = seen.get(id)?.path ?? records.byId(id)?.path;
    const isElsewhere = (at: string | null) =>
      at !== null && last !== undefined && !backupsOf(last).includes(at);
    if (last === undefined || isElsewhere(found)) return found;
    // (Between two saves of this backend's own, which replace the file too.)
    return inOrder(order, [last], async () => {
      const at = await resolvePath(id);
      if (isElsewhere(at)) return at;
      const stat = await ops.stat(last);
      return stat && (await succeed(id, last, stat)) ? last : at;
    });
  }

  /** The files that other programs put in the place of open documents, as they
   *  were then. One may look as the document did (as large, and changed at the
   *  same time): whoever read it has its number, see `FileBase`. */
  const successors = new Map<string, { readonly generation: number; readonly signature: string }>();
  let generations = 0;

  /** The number of the file that `stat` describes, if it is still such a one. */
  function generationOf(id: string, stat: RealStat): number | undefined {
    const it = successors.get(id);
    return it?.signature === signatureOf(stat) ? it.generation : undefined;
  }

  /** The names open documents have, and the places these led to when a window
   *  opened them or they got that name. */
  const openedBy = new Map<string, { readonly path: string; readonly place: string }>();

  /** Whether `path` leads to the place it led to when `id` was opened by it. A
   *  link put there since, or in place of a folder on the way, leads to a file
   *  that nobody opened. */
  async function leadsAsBefore(id: string, path: string, stat: RealStat): Promise<boolean> {
    const before = openedBy.get(id);
    if (before?.path !== path) return false;
    if (stat.link?.broken || (await ops.placeOf(path)) !== before.place) return false;
    // (It may have led somewhere else as it was looked at.)
    return isAt(before.place, stat);
  }

  /** Whether the file that `stat` describes is itself at `place`. */
  async function isAt(place: string, stat: RealStat): Promise<boolean> {
    const there = await ops.stat(place);
    return there !== null && !there.link && inodeKey(there) === inodeKey(stat);
  }

  /** The document `id`, which `stat` describes, has the name `path`. Where that
   *  does not lead to it any more, what was known of it stays. */
  async function noteName(id: string, path: string, stat: RealStat): Promise<boolean> {
    try {
      const place = await ops.placeOf(path);
      if (!(await isAt(place, stat))) return false;
      openedBy.set(id, { path, place });
      return true;
    } catch (error) {
      console.warn("[real-files] not known where it leads:", path, error);
      return false;
    }
  }

  async function noteOpened(id: string): Promise<void> {
    const path = await resolvePath(id);
    if (path === null) return;
    const its = current.get(id) ?? inodeOfId(id);
    for (const name of new Set([seen.get(id)?.path ?? path, path])) {
      const stat = await ops.stat(name).catch(() => null);
      if (!stat || !its || inodeKey(stat) !== inodeKey(its) || !stillHolds(id, stat)) continue;
      if (await noteName(id, name, stat)) return;
    }
  }

  /** The last window that had `id` open is gone. */
  function noteClosed(id: string): void {
    if (windowSessions.isOpen(id)) return;
    openedBy.delete(id);
    successors.delete(id);
  }

  /** The document `id`, open in a window, is the file `stat` describes from now
   *  on: another program put that in its place at `path`, as most do that save.
   *  Whether that is so: a file that is another document's goes on being that
   *  one's. (Asked for between two changes at `path`.) */
  async function succeed(id: string, path: string, stat: RealStat): Promise<boolean> {
    // (A file with another name too is written through, as a link is.)
    if (stat.kind !== "file" || !isLast(stat)) return false;
    if (!(await leadsAsBefore(id, path, stat))) return false;
    const other = idFor(stat, path);
    if (other === id) return true;
    if (windowSessions.isOpen(other)) return false;
    const isKnown = seen.has(id);
    const was = current.get(id) ?? inodeOfId(id);
    const record = records.byId(id) ?? (was && records.at(was.device, was.inode));
    const fields = recordOf(path, stat)?.fields ?? record?.fields ?? null;
    retire(other);
    seen.delete(other);
    dropUrl(id);
    letGo(id);
    repoint(id, stat);
    await holdId(id, path, stat);
    if (record) records.remove(record.device, record.inode);
    // (Another program of Yore's finds there which document it is.)
    records.put(recordFor(path, stat, stat.createdAt === undefined ? null : id, fields, null));
    unclaimed.delete(path);
    unsettled.delete(id);
    rebased.delete(id);
    successors.set(id, { generation: ++generations, signature: signatureOf(stat) });
    history()?.replaced(id);
    // (Its watchers are told, also where it looks the same.)
    if (isKnown) seen.set(id, { path, signature: "", folder: false, byLink: isElsewhere(stat) });
    else track(id, path, stat);
    return true;
  }

  async function requirePath(id: string): Promise<string> {
    const path = await documentPath(id);
    if (path === null) throw notFound(`id ${id}`);
    return path;
  }

  /** The document `id`, at the path that `resolvePath` just found: another
   *  item may be there by now, and is refused. */
  async function documentAt(id: string, path: string): Promise<RealStat> {
    const stat = await ops.stat(path);
    const its = current.get(id) ?? inodeOfId(id);
    if (!stat || !its || inodeKey(stat) !== inodeKey(its) || !stillHolds(id, stat))
      throw anotherItem(path);
    return stat;
  }

  async function entryFor(path: string, stat: RealStat, hold = true): Promise<FileEntry> {
    let id = idFor(stat, path);
    if (isHeldKind(stat) && !heldAt(id, stat)) {
      if (hold) {
        // Handed out before and not held now: it may name another file by
        // now, so this one gets an id of its own, held from here.
        if (bound.has(id) && !restsAt(id, stat)) {
          retire(id);
          id = idFor(stat, path);
        }
        await holdId(id, path, stat);
      } else if (stat.createdAt === undefined) bound.add(id);
    }
    const known = seen.get(id);
    if (!known) track(id, path, stat);
    else if (known.byLink && !isElsewhere(stat)) located(id, path);
    const name = basename(path);
    const { link } = stat;
    // (Whether what a broken link leads to is writable cannot be asked.)
    const writable = !link?.broken && (await ops.isWritable(path));
    const stored = {
      ...(await storedFields(path, stat)),
      ...receiptFields(path, stat),
      // Not `target`, which is a Yore alias's or a shortcut's and is sent on:
      // where a link leads is this computer's own.
      ...(link
        ? {
            linkTarget: link.target,
            linkId: linkIdOf(stat),
            linkWritable: await ops.isWritable(dirname(path)),
          }
        : {}),
    };
    if (stat.kind === "directory")
      return { ...stored, id, type: "folder", name, path, parent: dirname(path), writable };
    const launcher = options.launcher?.(link?.target ?? path);
    if (launcher)
      return {
        // An icon given to this one is worn before the program's.
        ...(launcher.icon ? { icon: { base: launcher.icon } } : {}),
        ...stored,
        id,
        ...("url" in launcher
          ? { type: "shortcut", target: launcher.url }
          : { type: "app", launchable: true, appId: launcher.appId }),
        name,
        path,
        parent: dirname(path),
        // A link with a name of its own goes by it.
        label: link && name !== basename(link.target) ? name : launcher.label,
        size: stat.size,
        modifiedAt: stat.modifiedAt,
        writable,
      };
    const generation = generationOf(id, stat);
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
      ...(generation === undefined ? {} : { generation }),
      writable,
    };
  }

  // ── Change events ────────────────────────────────────────────────────
  const subscribers = new Set<{
    readonly prefix: string;
    readonly fn: VfsListener;
    readonly itemsOnly: boolean;
    /** Another computer's folder, which may stop answering: the disk is not
     *  asked to watch it, and only what is done here is heard. */
    readonly isShared: boolean;
  }>();

  /** Those whose late answer is still to be told of. */
  const answered = new Set<string>();
  /** The items of listed folders. */
  const looked = createLateAnswers<Look>({
    isSame: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    // Several answer one after another: a view lists once for them.
    tell(path) {
      const isFirst = !answered.size;
      answered.add(path);
      if (!isFirst) return;
      setTimeout(() => {
        const paths = [...answered];
        answered.clear();
        for (const each of paths) announce(each);
      }, LATE_MS);
    },
  });
  function notify(path: string, extra: VfsEvent = {}): void {
    looked.forget((key) => key === path || key.startsWith(`${path}/`));
    announce(path, extra);
  }

  function announce(path: string, extra: VfsEvent = {}): void {
    for (const s of subscribers) {
      if (!hears(s, path)) continue;
      try {
        s.fn({ path, ...extra });
      } catch (error) {
        console.error("[real-files] subscriber:", error);
      }
    }
  }

  async function notifyMove(from: string, to: string, id: string, stat: RealStat): Promise<void> {
    track(id, to, stat);
    vacate(from);
    const event = { kind: "move", from, to, id, fromId: id, toId: id };
    notify(from, event);
    notify(to, event);
    if (windowSessions.isOpen(id)) await noteName(id, to, stat);
  }

  function watch(prefix: string, fn: VfsListener, watchOptions: WatchOptions = {}) {
    prefix = normalize(prefix);
    const itemsOnly = watchOptions.itemsOnly ?? false;
    const isShared = itemsOnly && (options.isShared?.(prefix) ?? false);
    const entry = { prefix, fn, itemsOnly, isShared };
    subscribers.add(entry);
    diskWatches.sync();
    if (showsTrash(entry)) findTrashPlaces();
    return vfsWatch(() => {
      subscribers.delete(entry);
      diskWatches.sync();
    }, watchOptions.signal);
  }

  // ── The disk watcher ─────────────────────────────────────────────────
  // One ops.watch per watched folder, shared by every listener on it and
  // stopped with the last. A listener on a folder watches that folder's
  // whole tree, or only its items (`itemsOnly`). A listener on the root (`followById` listens on "/") never
  // watches a tree: it watches, flat, the folders of the files this backend
  // has handed out (a stat, list, read or write), and hears about those
  // files — a document saved directly in the home watches the home's own
  // items, not everything under it. A move out of a watched folder is heard
  // as the file leaving it, and `/.vol` says where it went. No folder is
  // watched twice: a folder inside a tree already watched is covered.
  // A folder that is not there, or was made again: disk-watches.ts.
  const diskWatches = createDiskWatches({
    ops,
    wanted: wantedDiskWatches,
    onChange(path, dir) {
      diskChanged(normalize(path));
      if (trashPlaces.includes(dir)) trashChanged(path);
    },
    onLost(dir, recursive) {
      void lookAgain(dir, recursive).catch((error: unknown) => {
        console.error("[real-files] watch:", error);
      });
      if (trashPlaces.includes(dir)) trashChanged(dir);
      for (const s of subscribers)
        if (`${dir}/`.startsWith(s.prefix) || s.prefix.startsWith(`${dir}/`))
          s.fn({ path: s.prefix, kind: "lost" });
    },
  });

  /** Wanted folder → whether its whole tree is wanted. */
  function wantedDiskWatches(): Map<string, boolean> {
    const wanted = new Map<string, boolean>();
    const flat = (dir: string) => {
      if (!wanted.has(dir)) wanted.set(dir, false);
    };
    let root = false;
    for (const s of subscribers) {
      if (!s.itemsOnly && s.prefix === "/") root = true;
      else if (!s.itemsOnly) wanted.set(s.prefix, true);
      // (What comes to the top of the disk is volumes, and they are told of.)
      else if (!s.isShared && s.prefix !== "/") flat(s.prefix);
      if (showsTrash(s)) trashPlaces.forEach(flat);
    }
    // Only files: a folder merely looked at (a stat of ~/Documents) must
    // not make its parent — the whole home — a watched folder.
    if (root)
      for (const { path, folder } of seen.values()) {
        const dir = dirname(path);
        if (!folder && dir !== "/") flat(dir);
      }
    return wanted;
  }

  // The Trash folder shows what is in the trash of every other volume too.
  let trashPlaces: readonly string[] = [];
  const showsTrash = (s: { readonly prefix: string }): boolean =>
    options.trash !== undefined && s.prefix === folder("trash");

  /** Looks where those are now, for whoever shows the Trash. */
  function findTrashPlaces(): void {
    if (!options.trash?.places || ![...subscribers].some(showsTrash)) return;
    void options.trash.places().then(
      (places) => {
        // (Another computer may not answer.)
        trashPlaces = places.map(normalize).filter((place) => !options.isShared?.(place));
        diskWatches.sync();
      },
      (error: unknown) => {
        console.warn("[real-files] the trash of other volumes is not watched:", error);
      },
    );
  }

  /** Looks at the files that were handed out in `dir`: what became of them was
   *  not told. Where the folder is gone, or is another volume's now, they may be
   *  back: only those that are somewhere else are news. */
  async function lookAgain(dir: string, recursive: boolean): Promise<void> {
    const there = await ops.stat(dir).catch(() => null);
    const known = [...seen].filter(([, { path }]) =>
      recursive ? path.startsWith(`${dir}/`) : dirname(path) === dir,
    );
    for (const [id, { path }] of known) {
      const device = (current.get(id) ?? inodeOfId(id))?.device;
      if (there && there.device === device) {
        diskChanged(path);
        continue;
      }
      const now = await pathOfId(id).catch(() => null);
      if (now !== null && now !== path) diskChanged(path);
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

  // Folders on their way to another volume (and where they go), with what the
  // host reported in them meanwhile. A document there is gone from its old
  // place a moment before it is known at the new one: that is not its end.
  const crossing = new Map<string, Set<string>>();

  /** Runs `move`, and hears what was reported in `from` and `to` after it. */
  async function whileCrossing<T>(from: string, to: string, move: () => Promise<T>): Promise<T> {
    const meanwhile = new Set<string>();
    crossing.set(from, meanwhile);
    crossing.set(to, meanwhile);
    try {
      return await move();
    } finally {
      crossing.delete(from);
      crossing.delete(to);
      for (const path of meanwhile) diskChanged(path);
    }
  }

  function diskChanged(path: string): void {
    // (Neither a file being written nor what is in a copy being made.)
    if (path.includes(`/${REAL_WRITE_TEMP_PREFIX}`)) return;
    if (reported.has(path)) return;
    reported.add(path);
    classifying = classifying
      .then(() => {
        reported.delete(path);
        for (const [folder, meanwhile] of crossing)
          if (path === folder || path.startsWith(`${folder}/`)) {
            meanwhile.add(path);
            return;
          }
        return inOrder(order, [path], () => classify(path));
      })
      .catch((error: unknown) => {
        console.error("[real-files] watch:", error);
      });
  }

  /** The open documents whose names are not theirs now, and whether that was so
   *  a moment ago too. */
  const unsettled = new Map<string, { isLate: boolean }>();

  /** Whether the document `id` has left `path` for good. One that a window has
   *  open is looked at again first: programs that save take the old file away,
   *  and give the new one its name after that. */
  function settled(id: string, path: string): boolean {
    if (unsettled.get(id)?.isLate || !windowSessions.isOpen(id)) {
      unsettled.delete(id);
      return true;
    }
    if (!unsettled.has(id)) {
      const look = { isLate: false };
      unsettled.set(id, look);
      setTimeout(() => {
        // (It is back, or went and came and is gone again.)
        if (unsettled.get(id) !== look) return;
        look.isLate = true;
        diskChanged(path);
      }, SETTLES_MS);
    }
    return false;
  }

  async function wentTo(id: string, from: string, to: string): Promise<void> {
    const moved = await ops.stat(to);
    if (!moved) return;
    await notifyMove(from, to, id, moved);
    history()?.moved(from, to);
  }

  /** Where the item `id` is that was at `path`, and whether none means that it
   *  is gone. A host that finds only what is held by its number finds no folder:
   *  one that another program gave a new name is looked for where it was, and of
   *  one that is not there nobody can say. */
  async function whereNow(
    id: string,
    path: string,
  ): Promise<{ readonly now: string | null; readonly isGone: boolean }> {
    const now = await pathOfId(id);
    const was = current.get(id) ?? inodeOfId(id);
    if (now !== null || !seen.get(id)?.folder || was?.createdAt === undefined)
      return { now, isGone: now === null };
    let near = dirname(path);
    const there = (at: string) => ops.stat(at).catch(() => null);
    let parent = await there(near);
    const isBeside = parent !== null;
    while (!parent && near !== "/") parent = await there((near = dirname(near)));
    if (
      parent &&
      !ops.pathNeedsHold &&
      (await ops.pathOfInode(parent.device, parent.inode)) !== null
    )
      return { now: null, isGone: true };
    const names = isBeside ? await guard.look.names(near).catch(() => []) : [];
    for (const { name, kind } of names) {
      if (kind !== "directory" && kind !== "unknown") continue;
      const at = join(near, name);
      const stat = await there(at);
      if (stat && !stat.link && inodeKey(stat) === inodeKey(was)) return { now: at, isGone: false };
    }
    return { now: null, isGone: false };
  }

  /** What a change the host reported at `path` means for the ids handed out. */
  async function classify(path: string): Promise<void> {
    const info = await ops.stat(path);
    const here: string[] = [];
    for (const [id, known] of seen) {
      if (known.path !== path) continue;
      // The link to it went, and nothing became of the item.
      if (!info && known.byLink) seen.delete(id);
      else here.push(id);
    }
    // (What a link led to is gone with it, and the link is there.)
    const isBroken = info?.link?.broken === "gone";
    if (!info || isBroken) {
      // Every echo within the window is quiet: the host may report the path
      // once per change made to it.
      const echo = (vacated.get(path) ?? 0) > Date.now();
      if (!echo) vacated.delete(path);
      if (isBroken) notify(path);
      else if (here.length === 0 && !echo) notify(path, { kind: "remove" });
      for (const id of here) {
        const was = seen.get(id)?.byLink ? (info?.link?.target ?? path) : path;
        const { now, isGone } = await whereNow(id, was);
        if ((now === null || backupsOf(path).includes(now)) && !settled(id, path)) continue;
        if (now === null) {
          // Its inode may be given to a new file, which is not this one.
          if (isGone) retire(id);
          seen.delete(id);
          notify(path, { kind: "remove", id });
        } else if (now !== path) await wentTo(id, path, now);
      }
      return;
    }
    unclaimed.delete(path);
    let id = idFor(info, path);
    for (const other of here) {
      if (other === id || !windowSessions.isOpen(other)) continue;
      const now = await pathOfId(other);
      if (now === path) continue;
      if (now === null || backupsOf(path).includes(now)) {
        if (!(await succeed(other, path, info))) continue;
        id = other;
        break;
      }
      // (A program may put the old file somewhere else before it deletes it.)
      if (settled(other, path)) await wentTo(other, path, now);
    }
    const known = seen.get(id);
    if (known?.path === path) unsettled.delete(id);
    if (known && known.path !== path) {
      // Another way to it: it is where it was.
      if (isElsewhere(info)) {
        notify(path);
        return;
      }
      const link = known.byLink ? await ops.stat(known.path) : null;
      if (link && inodeKey(link) === inodeKey(info)) {
        located(id, path);
        if (known.signature === signatureOf(info) || info.kind === "directory") notify(path);
        else {
          track(id, path, info);
          dropUrl(id);
          notify(path, { id });
          history()?.changed(path);
        }
        return;
      }
      history()?.moved(known.path, path);
      await notifyMove(known.path, path, id, info);
      return;
    }
    if (!known && identityOf(path, info) === null) {
      // A new inode where a file this backend knows was, whose inode has no
      // path any more: another app saved it atomically, or deleted it and
      // made another. Neither can be told from an unrelated file, so the old
      // id names nothing now: a save by it fails. But it is not announced as
      // removed. Something is at its path, so an editor that has it open
      // keeps its window and its unsaved text (Export can still write that
      // text elsewhere) instead of closing on a document that is still
      // there. Only an empty path is a removal.
      for (const other of here) {
        if (other === id) continue;
        // The link leads to another now.
        if (seen.get(other)?.byLink) {
          seen.delete(other);
          continue;
        }
        const { now, isGone } = await whereNow(other, path);
        if (now === path) {
          id = other;
          break;
        }
        if (now !== null) continue;
        if (isGone) retire(other);
        seen.delete(other);
        // Its history is this file's, whichever of the two that was.
        history()?.changed(path);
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
    seen.set(id, { ...before, signature: signatureOf(info) });
    dropUrl(id);
    notify(path, { id });
    history()?.changed(path);
  }

  // ── Versions ─────────────────────────────────────────────────────────
  /** Where a file with versions is. One whose path the host cannot find by
   *  its inode is looked for where it was and in the Trash. */
  async function find(
    { id, path, device }: Parameters<VersionedFiles["find"]>[0],
    lists: FolderLists = new Map(),
  ): Promise<Whereabouts> {
    const there = (at: string) => ops.stat(at).catch(() => null);
    /** The items of `folder` that can be looked at. */
    const each = async (folder: string) => {
      const items = await Promise.all(
        (await guard.look.names(folder)).map(async ({ name }) => {
          const stat = await there(join(folder, name));
          return stat && { name, stat };
        }),
      );
      return items.filter((item) => item !== null);
    };
    const listed = (folder: string) => {
      let items = lists.get(folder);
      if (!items) lists.set(folder, (items = each(folder).catch(() => [])));
      return items;
    };
    const known = gone.has(id) ? null : (records.byId(id) ?? inodeOfId(id));
    const isIt = (stat: RealStat) =>
      known !== null &&
      !stat.link &&
      stat.inode === known.inode &&
      stat.device === device &&
      sameMoment(known.createdAt, stat.createdAt);
    const last = await there(path);
    if (last && isIt(last)) return { state: "here", path };
    const at = await resolvePath(id);
    if (at !== null) return { state: "here", path: at };
    let near = dirname(path);
    let info = await there(near);
    while (!info && near !== "/") info = await there((near = dirname(near)));
    if (info?.device !== device) return { state: "away" };
    if (endOf(id) !== null) return { state: "gone" };
    // Whether the host finds inodes on this volume at all.
    if (!ops.pathNeedsHold && (await ops.pathOfInode(info.device, info.inode)) !== null)
      return { state: "gone" };
    if (known)
      for (const place of new Set([dirname(path), folder("trash")]))
        for (const { name, stat } of await listed(place))
          if (isIt(stat)) return { state: "here", path: join(place, name) };
    return { state: "lost" };
  }

  const versioned: VersionedFiles = {
    ops: guard.look,
    idAt(path, stat) {
      // Another program of Yore's may have recorded whose it is since.
      unclaimed.delete(path);
      return idFor(stat, path);
    },
    pathOf: resolvePath,
    find,
    async mayBeWhereItWas({ id, path }) {
      const record = records.byId(id);
      const known = [record, current.get(id), inodeOfId(id)];
      for (const at of new Set([path, record?.path, seen.get(id)?.path])) {
        const stat = at === undefined ? null : await ops.stat(at);
        if (
          stat &&
          known.some(
            (one) =>
              one?.inode === stat.inode &&
              // (With no birth time it may be another. That is not certain.)
              (one.createdAt === undefined ||
                stat.createdAt === undefined ||
                sameMoment(one.createdAt, stat.createdAt)),
          )
        )
          return true;
      }
      return false;
    },
    isOpen: (id) => windowSessions.isOpen(id),
    replaced(id, stat) {
      const born = stat.createdAt;
      if (born === undefined) return false;
      // The new file was made beside the old one, a moment before that lost
      // its name; one made long before is another document, moved there.
      // (Linux's clock for files stands still for some milliseconds: made and
      // renamed within one is the same moment.)
      const end = endOf(id);
      if (end !== null) return born <= end && end - born < REPLACED_WITHIN_MS;
      // (Where a safe save gives the new file the old one's birth time.)
      const before = records.byId(id)?.createdAt ?? inodeOfId(id)?.createdAt;
      return before === born;
    },
    space: async () => (await ops.space?.(appDataRoot)) ?? null,
    between: (path, run) => inOrder(order, [path], run),
    changed(id) {
      const path = seen.get(id)?.path;
      if (path !== undefined) notify(path, { id, bookkeeping: true });
    },
  };
  offerVersionedFiles(versioned);
  const history = () => realFileHistory(versioned);
  const windowSessions = createWindowSessions();

  function historyHere() {
    const past = history();
    if (!past) throw unsupported("Version history");
    return past;
  }

  /** The history, for whoever asks for the versions of the file `id`: to
   *  make one, or to use those there are, of a file that is too large now
   *  too. */
  async function historyOf(id: string, use: "make" | "read" = "read") {
    const past = historyHere();
    const path = await requirePath(id);
    // An earlier version says no less than the file.
    await guard.open(path);
    const stat = await ops.stat(path);
    if (stat && (await past.keeps(path, stat))) return past;
    if (use === "read" && (await past.versions(id)).length) return past;
    throw unsupported("Version history of this file");
  }

  async function idOf(path: string): Promise<string> {
    const { id } = await readEntry(path);
    if (id === undefined) throw notFound(path);
    return id;
  }

  /** `run`, given the file `id` as it is between two saves. It only puts
   *  itself in line there, and the next save does not wait for its answer. */
  async function withMoment<T>(id: string, run: (file: FileMoment) => Promise<T>): Promise<T> {
    const past = await historyOf(id, "make");
    const asked = await atIdPath(order, id, async (path) => {
      const stat = await documentAt(id, path);
      persistIdentity(path, stat, id);
      return { answer: run(await past.moment(id, path, stat)) };
    });
    return asked.answer;
  }

  async function readVersionById(id: string, vid: number): Promise<VersionRow | null> {
    const version = await (await historyOf(id)).read(id, vid);
    if (!version) return null;
    const { row, name, mime, content } = version;
    const text = content instanceof Uint8Array ? textOf(mime, content) : null;
    const body =
      text !== null
        ? { body: text }
        : content instanceof Uint8Array
          ? { blob: new Blob([content.slice()], { type: mime }) }
          : { blob: await content.blob(mime) };
    return {
      ...row,
      recordId: id,
      snapshot: {
        id,
        parentId: null,
        type: "file",
        name,
        mime,
        size: row.size,
        modifiedAt: row.ts,
        ...body,
      },
    };
  }

  /** Runs `run` with the content of a version, which is there whatever becomes
   *  of the version meanwhile. */
  async function withContent<T>(
    { content }: FileVersionContent,
    run: (bytes: Uint8Array | RealFileSource) => Promise<T>,
  ): Promise<T> {
    if (content instanceof Uint8Array) return run(content);
    const held = await content.hold();
    try {
      return await run(held.source);
    } finally {
      held.close();
    }
  }

  async function restoreVersionById(id: string, vid: number, opts?: RestoreOptions) {
    const past = await historyOf(id);
    const version = await past.read(id, vid);
    if (!version) throw notFound(`version ${String(vid)} of id ${id}`);
    const context: WriteCtx = {
      ...windowSessions.context(opts),
      force: true,
      reason: "restore",
    };
    const restore = async (
      bytes: Uint8Array | RealFileSource,
      path: string,
      did: () => void,
    ): Promise<FileEntry> => {
      const stat = await documentAt(id, path);
      // What it holds now is replaced only once it can be had back.
      if (opts?.anyway !== true) {
        persistIdentity(path, stat, id);
        try {
          await past.secure(await past.moment(id, path, stat));
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error);
          throw new YoreError(`Couldn’t keep a version of this file: ${why}`, NOT_KEPT);
        }
      }
      return writeBytes(path, bytes, { id, did, context, versioned: true });
    };
    return withContent(version, (bytes) =>
      atIdPath(order, id, (path, did) => restore(bytes, path, did)),
    );
  }

  const beginSessionById = (id: string, opts?: SessionOptions): Promise<FileSession> =>
    beforeHistoryCloses(openSession(id, opts));

  async function openSession(id: string, opts?: SessionOptions): Promise<FileSession> {
    const win = opts?.window ?? null;
    const left = win && windowSessions.opens(id);
    const closed =
      left &&
      (() => {
        left();
        noteClosed(id);
      });
    let sid: string;
    try {
      if (win) await noteOpened(id);
      ({ sid } = await withMoment(id, (file) =>
        historyHere().begin(file, {
          app: opts?.app ?? win?.app() ?? "script",
          participants: opts?.participants,
        }),
      ));
    } catch (error) {
      // The window has a file open too that no versions are kept of.
      if (closed && errorCode(error) === "ENOTSUP") win.own(closed);
      else closed?.();
      throw error;
    }
    if (win) windowSessions.begin(win, id, sid);
    return createFileSession(sid, id, {
      checkpoint: (options) => checkpointById(id, options),
      addParticipants: (people) => historyHere().addParticipants(sid, people),
      end() {
        if (win) windowSessions.end(win, id, sid);
        return beforeHistoryCloses(endSession(id, sid).finally(() => closed?.()));
      },
    });
  }

  async function endSession(id: string, sid: string): Promise<void> {
    try {
      await withMoment(id, (file) => historyHere().end(id, sid, file));
    } catch (error) {
      // The file is gone (an empty draft goes with its window), or became one
      // no versions are kept of. The session ends all the same.
      const code = error instanceof Error && "code" in error ? error.code : null;
      if (code !== "ENOENT" && code !== "ENOTSUP") throw error;
      await historyHere().end(id, sid, null);
    }
  }

  function checkpointById(id: string, opts?: CheckpointOptions) {
    return beforeHistoryCloses(
      withMoment(id, (file) => historyHere().checkpoint(file, opts?.label ?? null)),
    );
  }

  async function labelVersionById(id: string, vid: number, label: string) {
    const row = await (await historyOf(id)).label(id, vid, label);
    if (!row) throw notFound(`version ${String(vid)} of id ${id}`);
    versioned.changed(id);
    return row;
  }

  async function deleteVersionById(id: string, vid: number): Promise<void> {
    await (await historyOf(id)).delete(id, vid);
    versioned.changed(id);
  }

  async function clearVersionsById(id: string): Promise<void> {
    // (Of a file that is gone too.)
    await historyHere().clear(id);
    versioned.changed(id);
  }

  /** Makes the file `id`, which is no more, again at `path`, of its newest
   *  version. Its other versions are the new file's. */
  async function restoreGoneFile(id: string, path: string): Promise<FileEntry> {
    path = normalize(path);
    const past = historyHere();
    const at = await resolvePath(id);
    if (at !== null) throw new YoreError(`The file is not gone: it is at ${at}`, "EEXIST");
    const [newest] = await past.versions(id);
    const version = newest && (await past.read(id, newest.vid));
    if (!version) throw notFound(`a version of id ${id}`);
    const make = async (bytes: Uint8Array | RealFileSource): Promise<FileEntry> => {
      if (await ops.stat(path)) throw new YoreError(`EEXIST: ${path}`, "EEXIST");
      const { entry, stat } = await writeFile(path, bytes, { versioned: false });
      if (!entry.id) throw notFound(path);
      persistIdentity(path, stat, entry.id);
      await past.give(id, { id: entry.id, path, device: stat.device }, stat);
      return entry;
    };
    return withContent(version, (bytes) => inOrder(order, [path], () => make(bytes)));
  }

  const listVersionsById = async (id: string) => (await historyOf(id)).versions(id);
  const listSessionsById = async (id: string) => (await historyOf(id)).sessions(id);

  // ── Reads ────────────────────────────────────────────────────────────
  /** The entry of the item `was`, with its text. A link that cannot be
   *  followed is given as the link it is, unless it is to be read. */
  async function textOfItem(
    path: string,
    was: RealStat & SeenItem,
    most: number,
    isRead: boolean,
  ): Promise<FileEntry> {
    const broken = was.link?.broken;
    if (isRead && broken === "gone") throw notFound(path);
    const entry = await entryFor(path, was);
    return broken && !isRead ? entry : withBody(entry, most, was);
  }

  const textById = (id: string, most: number, isRead: boolean): Promise<FileEntry> =>
    onItsItem(async () => {
      const path = await requirePath(id);
      const info = await documentAt(id, path);
      return textOfItem(path, { ...info, exact: true }, most, isRead);
    });

  /** The entry with its text as `body`, the shape the VFS gives a text
   *  record (Page, Slide and Calendar read their documents back that way).
   *  A file is text when its name says so, or — a document saved under a
   *  bare name, as the document windows and Calendar do — when its name says
   *  nothing (no or an unknown extension) and its bytes are UTF-8 with no
   *  NUL. A listing never reads files: only a stat or read of one does.
   *  A larger one than `most` comes without. */
  async function withBody(entry: FileEntry, most: number, was: SeenItem): Promise<FileEntry> {
    if (entry.type !== "file" || typeof entry.path !== "string") return entry;
    const mime = typeof entry.mime === "string" ? entry.mime : "";
    const named = isTextMime(mime);
    if (!named && mime !== "application/octet-stream") return entry;
    if (typeof entry.size === "number" && entry.size > most) return entry;
    let bytes: Uint8Array;
    try {
      bytes = await ops.read(entry.path, was);
    } catch (error) {
      // A device or a pipe has no text, and is there all the same.
      if (errorCode(error) === "ENOTSUP") return entry;
      throw error;
    }
    const body = textOf(mime, bytes);
    return body === null ? entry : { ...entry, body };
  }

  const stat = (path: string): Promise<FileEntry | null> =>
    onItsItem(async () => {
      const at = normalize(path);
      const info = await ops.stat(at);
      return info && textOfItem(at, info, STAT_BODY_MAX, false);
    });

  const read = (path: string): Promise<FileEntry> =>
    onItsItem(async () => {
      const at = normalize(path);
      const info = await ops.stat(at);
      if (!info) throw notFound(at);
      return textOfItem(at, info, READ_BODY_MAX, true);
    });

  /** `read` without the content, for a mutation's result. */
  async function readEntry(path: string): Promise<FileEntry> {
    path = normalize(path);
    const info = await ops.stat(path);
    if (!info) throw notFound(path);
    return entryFor(path, info);
  }

  /** The item at `at`, as far as the folder it is in and what was seen of it
   *  before say what it is. */
  function asKnown({ at, kind, target }: Item): FileEntry {
    const [id = `late:${at}`, was] = [...seen].find(([, one]) => one.path === at) ?? [];
    const name = basename(at);
    const isFolder = kind === "directory" || was?.folder === true;
    return {
      id,
      ...(isFolder ? { type: "folder" } : { type: "file", mime: mimeForName(name) }),
      ...(target === undefined ? {} : { linkTarget: target }),
      name,
      path: at,
      parent: dirname(at),
      writable: false,
    };
  }

  /** What is at `path` for a listing, which holds no file (see holdId). */
  async function lookAt(path: string): Promise<Look> {
    try {
      const stat = await ops.stat(path);
      return { entry: stat && (await entryFor(path, stat, false)) };
    } catch (failed) {
      const isGone = ["ENOENT", "ENOTDIR", "ELOOP"].includes(String(errorCode(failed)));
      return isGone ? { entry: null } : { failed };
    }
  }

  async function list(path: string, { late = false }: ListRequest = {}): Promise<FileEntry[]> {
    path = normalize(path);
    const inTrash = options.trash && path === folder("trash");
    const names = await ops.names(path).catch((error: unknown) => {
      // Nothing was trashed yet.
      if (inTrash && (error as { code?: unknown } | null)?.code === "ENOENT") return [];
      throw error;
    });
    void removeUnfinished(path);
    const elsewhere = (inTrash && (await options.trash.elsewhere?.())) || [];
    const items: Item[] = [
      ...names.map(({ name, kind, target }) => ({ at: join(path, name), kind, target })),
      ...elsewhere.map((at) => ({ at, kind: "unknown" as const })),
    ];
    const questions = items.map(({ at }) => ({ key: at, ask: () => lookAt(at) }));
    const looks: readonly (Look | null)[] = late
      ? (await looked.ask(questions)).map((answer) => answer?.value ?? null)
      : await looked.wait(questions);
    return items
      .map((item, index) => {
        const look = looks[index] ?? null;
        if (look && "entry" in look) return look.entry;
        if (late) return { ...asKnown(item), isLate: true };
        // That it is a folder is certain, and who lists it hears the rest.
        // Of anything else the disk did not say what it is (a link that cannot
        // be followed is a link, see `RealLink.broken`). It is not left out, or
        // given for a file: that would be taken for deleted, or for what a link
        // leads to.
        if (item.kind === "directory") return asKnown(item);
        const cause = look?.failed;
        const said = errorCode(cause);
        const code = typeof said === "string" ? said : "EIO";
        throw new YoreError(`${code}: ${item.at} cannot be looked at`, code, { cause });
      })
      .filter((entry) => entry !== null)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  async function readBlob(path: string): Promise<Blob> {
    path = normalize(path);
    const type = mimeForName(basename(path));
    if (ops.openBlob && ((await ops.stat(path))?.size ?? 0) >= LARGE_FILE)
      return ops.openBlob(path, type);
    const bytes = await ops.read(path);
    return new Blob([bytes.slice()], { type });
  }

  /** A reader of parts of the file, which holds none of it. */
  async function openReadSource(path: string) {
    path = normalize(path);
    const info = await ops.stat(path);
    if (!info) throw notFound(path);
    return {
      size: info.size,
      blobReadsLater: ops.openBlob !== undefined && info.size >= LARGE_FILE,
      read: (offset: number, length: number) => ops.readAt(path, offset, length),
      close: () => Promise.resolve(),
    };
  }

  const serverFolders = () =>
    (fileServersHost()?.read() ?? []).flatMap(({ path }) => (path === null ? [] : [path]));

  /** Where the file at `path` is when it is a neighbor's or a file server's, or
   *  a link on the way leads to one: reading it sends it over the network. So
   *  may one that cannot be followed: a neighbor may not answer. */
  async function farPlace(path: string): Promise<{ path: string; isNeighbors: boolean } | null> {
    const shared = options.neighbors?.();
    const folders = [...(shared ? [shared] : []), ...serverFolders()];
    if (!folders.length) return null;
    const placeOf = (at: string) => {
      const folder = folders.find((each) => at === each || at.startsWith(`${each}/`));
      return folder === undefined ? null : { path: at, isNeighbors: folder === shared };
    };
    // By name first: following a neighbor's path would ask the neighbor.
    const named = placeOf(path);
    if (named) return named;
    try {
      const real = await ops.realPath?.(path);
      return real ? placeOf(real) : null;
    } catch {
      return { path, isNeighbors: false };
    }
  }

  async function readText(path: string): Promise<string> {
    return (await readBlob(path)).text();
  }

  /** The addresses given out, by file. An address does not keep its Blob,
   *  and a large file's is a held file (real-file-blobs.ts). */
  const urls = new Map<string, { readonly blob: Blob; readonly made: FileContentUrl }>();
  function dropUrl(id: string | undefined): void {
    if (!id) return;
    const held = urls.get(id);
    if (!held) return;
    urls.delete(id);
    held.made.release();
  }

  // ── Writes ───────────────────────────────────────────────────────────
  /** The document `id` is the file at `path` now, a new inode since `before`
   *  (a save made it, or a move to another volume): its id goes with it, and
   *  what its record keeps, but for what vouched for its bytes. */
  async function carry(
    id: string,
    record: RealFileRecord | null,
    before: RealStat | null,
    path: string,
    after: RealStat,
    hold: RealFileHold | null = null,
  ): Promise<void> {
    letGo(id);
    repoint(id, after);
    if (hold) keepHeld(id, after, hold);
    else await holdId(id, path, after);
    if (!record || !before || inodeKey(after) === inodeKey(before)) return;
    records.remove(record.device, record.inode);
    const keep = after.createdAt === undefined ? null : record.id;
    records.put(recordFor(path, after, keep, record.fields, null));
  }

  interface WriteHow {
    /** The document it is: what the file had for an id, when absent. */
    readonly id?: string | undefined;
    /** Called once the file is another than it was. */
    readonly did?: (() => void) | undefined;
    /** Who writes. */
    readonly context?: WriteCtx | undefined;
    /** Whether what it replaces may be kept as a version. */
    readonly versioned: boolean;
    /** It is written only over what was seen there before (see `Sight`). */
    readonly asSeen?: Seen | undefined;
  }

  /** What was at a path, and the folder it was in. */
  interface Seen {
    readonly item: RealStat | null;
    readonly folder: RealStat;
    /** Whether a file holds what the item held. */
    readonly isOld?: IsContent | undefined;
  }

  /** How a program writes `record`. */
  function howOf(record: object, opts?: WriteOptions, id?: string, did?: () => void): WriteHow {
    const { versioning, creator } = record as { versioning?: unknown; creator?: unknown };
    const context = windowSessions.context(opts);
    return {
      id,
      did,
      context:
        !context?.source && typeof creator === "string" && creator
          ? { ...context, source: creator }
          : context,
      versioned: versioning !== false && !context?.rewords,
    };
  }

  /** What a write made: the file, as it was when that was done. */
  interface Written {
    readonly entry: FileEntry;
    readonly stat: RealStat;
  }

  /** Writes `bytes` to `path`, keeping the id the file had (or `how`'s). Only
   *  over the file that was seen there: the document, for one that has an id. */
  function writeFile(
    path: string,
    bytes: Uint8Array | RealFileSource,
    how: WriteHow,
  ): Promise<Written> {
    const now = () => writeNow(path, bytes, how);
    // A document's path is looked for anew by who asked for it.
    return how.id === undefined ? onItsItem(now) : now();
  }

  /** `stat`, of a file that was written through the link that `seen` was reached
   *  by, which leads there now. */
  function through(seen: RealStat | null, stat: RealStat): RealStat {
    if (!seen?.link) return stat;
    const { broken: _broken, ...link } = seen.link;
    return { ...stat, link };
  }

  async function writeNow(
    path: string,
    bytes: Uint8Array | RealFileSource,
    how: WriteHow,
  ): Promise<Written> {
    const { asSeen } = how;
    // A broken link is written through: what it leads to is a new file. (Not
    // where the link was what was seen, see `Sight.write`.)
    const found = asSeen
      ? asSeen.item
      : how.id === undefined
        ? await ops.stat(path)
        : await documentAt(how.id, path);
    const before = asSeen ? found : ledTo(found);
    if (before?.kind === "directory") throw new YoreError(`EISDIR: ${path}`, "EISDIR");
    const id = how.id ?? (before ? idFor(before, path) : null);
    // The document keeps its id across the replacement, in this session and
    // the next: recorded first, then moved to the new inode.
    const record = before && id !== null ? persistIdentity(path, before, id) : null;
    const past = how.versioned ? history() : null;
    const replaced =
      past && before && id !== null ? await past.moment(id, path, before).catch(() => null) : null;
    let made;
    try {
      made = await ops.write(path, bytes, {
        was: before && { ...before, exact: how.id !== undefined },
        unchanged: asSeen !== undefined,
        isOld: asSeen?.isOld,
        // (A new file has only the folder to go by, where a link to nothing leads.)
        into:
          asSeen?.folder ??
          (before ? undefined : ((await ops.stat(dirname(await ops.placeOf(path)))) ?? undefined)),
        holds: isHeldKind,
      });
    } catch (error) {
      replaced?.content?.close();
      throw error;
    }
    how.did?.();
    const { hold } = made;
    const after = through(found, made.stat);
    unclaimed.delete(path);
    const written = id ?? idFor(after, path);
    // (A window that has not seen what this replaces still has not.)
    const generation = before && id !== null ? generationOf(id, before) : undefined;
    if (id !== null && generation !== undefined)
      successors.set(id, { generation, signature: signatureOf(after) });
    if (id) await carry(id, record, before, path, after, hold);
    else if (hold) keepHeld(written, after, hold);
    if (past && (await past.keeps(path, after)))
      past.saved({ id: written, path, before: replaced, after, bytes, context: how.context });
    else replaced?.content?.close();
    track(written, path, after);
    const entry = await entryFor(path, after);
    dropUrl(entry.id);
    notify(path, { id: entry.id });
    return { entry, stat: after };
  }

  const writeBytes = async (
    path: string,
    bytes: Uint8Array | RealFileSource,
    how: WriteHow,
  ): Promise<FileEntry> => (await writeFile(path, bytes, how)).entry;

  async function write(path: string, record: WriteRecord, opts?: WriteOptions) {
    path = normalize(path);
    if (record.type === "folder") return mkdir(path);
    if (record.type === "shortcut") return writeShortcut(path, record);
    const bytes = await recordBytes(record, path);
    return withReceipt(path, record, await writeFile(path, bytes, howOf(record, opts)));
  }

  /** Writes the file this host keeps a web address in, named as it names one. */
  async function writeShortcut(path: string, record: WriteRecord): Promise<FileEntry> {
    const { target, icon } = record as { target?: unknown; icon?: unknown };
    if (!options.shortcut) throw unsupported("A web shortcut");
    if (typeof target !== "string" || !target)
      throw new YoreError(`EINVAL: ${path} has no address`, "EINVAL");
    const base = typeof icon === "object" && icon !== null && "base" in icon ? icon.base : icon;
    const file = options.shortcut(
      basename(path),
      target,
      typeof base === "string" && GLYPH.test(base) ? base : null,
    );
    return writeBytes(
      join(dirname(path), file.name),
      new TextEncoder().encode(file.text),
      howOf(record),
    );
  }

  /** A link to `target`, with the Yore-only fields `extra` carries. */
  async function mkAlias(path: string, target: string, extra?: object): Promise<FileEntry> {
    path = normalize(path);
    target = normalize(target);
    if (!ops.link) throw unsupported("Links");
    if (!target.startsWith("/") || !(await ops.stat(target))) throw notFound(target);
    await ops.link(path, target);
    const info = await ops.stat(path);
    if (!info) throw notFound(path);
    if (extra) await storeFields(path, info, { ...extra });
    notify(path);
    return entryFor(path, info);
  }

  /** What `path` is, or what it leads to when it is a link; null when that is
   *  nowhere. */
  async function resolveAlias(path: string): Promise<FileEntry | null> {
    path = normalize(path);
    const info = await ops.stat(path);
    if (info?.link?.broken === "gone") return null;
    const real = info?.link ? await ops.realPath?.(path).catch(() => null) : null;
    return stat(real ?? path);
  }

  /** By id, what a file was before a move to another volume, whose dates may
   *  be coarser, and what it is there. */
  const rebased = new Map<string, { readonly was: string; readonly now: string }>();

  /** The refusal of new content for a file that is not as its writer knew it. */
  async function contestedSince(
    { base, window: writer }: WriteOptions,
    path: string,
    id: string,
  ): Promise<YoreError | null> {
    if (base?.modifiedAt === undefined || base.size === undefined) return null;
    const now = await documentAt(id, path);
    const changed = new YoreError(`${path} was changed by another program`, "ECHANGED");
    const generation = generationOf(id, now);
    if (generation !== undefined && generation !== base.generation) return changed;
    const known = `${String(base.modifiedAt)}:${String(base.size)}`;
    const moved = rebased.get(id);
    if (signatureOf(now) === (moved?.was === known ? moved.now : known)) return null;
    // What the user did in another window is no other program's change: to a
    // window, for which it is kept. A program goes over nothing it has not seen.
    if (writer && (await history()?.isOwn(id, now, base.modifiedAt))) return null;
    return changed;
  }

  /** What comes before a save of the document `id`. It is refused over another
   *  program's change, once what the window was to write is kept; when the user
   *  has said to replace that, that is kept. An entry: the file stays as it is,
   *  and the save is done. */
  async function aheadOfSave(
    id: string,
    path: string,
    record: FileRecord,
    opts?: WriteOptions,
  ): Promise<FileEntry | null> {
    const answer = answerOf(opts);
    if (answer === "theirs" || answer === "open") {
      return keepMine(id, path, record, opts);
    }
    if (answer === undefined) {
      const contested = opts ? await contestedSince(opts, path, id) : null;
      if (!contested) return null;
      if (opts?.window) await keepMine(id, path, record, opts);
      throw contested;
    }
    for (let turn = 1; ; turn++) {
      const stat = await documentAt(id, path);
      await keepTheirs(id, path, stat);
      // (It may go on changing: what is kept is what is replaced.)
      if (signatureOf(await documentAt(id, path)) === signatureOf(stat)) return null;
      if (turn === TURNS)
        throw new YoreError(`${path} goes on being changed by another program`, "ECHANGED");
    }
  }

  /** The window's text is in the file: what was kept of it meanwhile goes. */
  async function mineSaved(id: string, opts?: WriteOptions): Promise<void> {
    if (answerOf(opts) !== "mine") return;
    const context = windowSessions.context(opts);
    const key = asideKey(id, context);
    const beside = key === null ? undefined : besides.get(key);
    if (key !== null) besides.delete(key);
    try {
      await history()?.asideSaved(id, context);
      const stat = beside && (await ops.stat(beside.path));
      if (beside && stat && signatureOf(stat) === beside.signature)
        await ops.remove(beside.path, stat);
    } catch (error) {
      console.warn("[files] the version kept meanwhile stays:", error);
    }
  }

  /** The files beside a document that hold a window's text while the user is
   *  asked whose version stays, where no versions of it are kept. */
  const besides = new Map<string, { readonly path: string; readonly signature: string }>();

  async function keepTheirs(id: string, path: string, stat: RealStat): Promise<void> {
    const past = history();
    try {
      if (past && (await past.keeps(path, stat))) {
        persistIdentity(path, stat, id);
        await past.secure(await past.moment(id, path, stat));
        return;
      }
    } catch (error) {
      console.warn("[files] no version was kept of", path, error);
    }
    await keepBeside(path, "theirs");
  }

  /** Leaves the document `id` as another program has it, and keeps the
   *  window's own version of it. */
  async function keepMine(
    id: string,
    path: string,
    record: FileRecord,
    opts?: WriteOptions,
  ): Promise<FileEntry> {
    const stat = await documentAt(id, path);
    const bytes = await recordBytes(record, path);
    const context = windowSessions.context(opts);
    const key = asideKey(id, context);
    const before = key === null ? undefined : besides.get(key);
    try {
      if (before) throw new YoreError("It has a file beside it", NOT_KEPT);
      const past = historyHere();
      persistIdentity(path, stat, id);
      await past.aside({ id, path, stat }, bytes, context);
    } catch (error) {
      if (!before) console.warn("[files] no version was kept for", path, error);
      const now = before && (await ops.stat(before.path));
      const kept =
        now && signatureOf(now) === before.signature
          ? await writeFile(before.path, bytes, UNVERSIONED)
          : await keepBeside(path, "mine", bytes);
      if (key !== null) {
        if (answerOf(opts) === "theirs") besides.delete(key);
        else
          besides.set(key, {
            path: kept.entry.path ?? path,
            signature: signatureOf(kept.stat),
          });
      }
    }
    return entryFor(path, stat);
  }

  /** A copy of the file at `path` beside it, or a file with `bytes` that is as
   *  private as that from the start. */
  async function keepBeside(path: string, kept: SaveAnswer): Promise<string>;
  async function keepBeside(path: string, kept: SaveAnswer, bytes: Uint8Array): Promise<Written>;
  async function keepBeside(path: string, kept: SaveAnswer, bytes?: Uint8Array) {
    const folder = dirname(path);
    const beside = join(folder, await uniqueName(folder, besideName(basename(path), kept)));
    // (Of what a link leads to, not of the link.)
    await copy(await ops.placeOf(path), beside, undefined, {});
    if (!bytes) return beside;
    try {
      return await writeFile(beside, bytes, UNVERSIONED);
    } catch (error) {
      await remove(beside).catch(() => undefined);
      throw error;
    }
  }

  async function writeById(id: string, record: FileRecord, opts?: WriteOptions) {
    return atIdPath(order, id, async (path, did) => {
      if (record.type === "folder") throw new YoreError(`EISDIR: ${path}`, "EISDIR");
      const left = await aheadOfSave(id, path, record, opts);
      if (left) return left;
      const bytes = await recordBytes(record, path);
      const saved = await writeFile(path, bytes, howOf(record, opts, id, did));
      await mineSaved(id, opts);
      return withReceipt(path, record, saved);
    });
  }

  async function patchAt(
    path: string,
    partial: FileRecord,
    opts?: WriteOptions,
    id?: string,
    did?: () => void,
  ): Promise<FileEntry> {
    let info = id === undefined ? await ops.stat(path) : await documentAt(id, path);
    let entry: FileEntry;
    if (hasContent(partial)) {
      const bytes = await recordBytes(partial, path);
      ({ entry, stat: info } = await writeFile(path, bytes, howOf(partial, opts, id, did)));
    } else if (info) entry = await entryFor(path, info);
    else throw notFound(path);
    if (typeof partial.name === "string" && partial.name !== entry.name) {
      const to = join(dirname(path), partial.name);
      entry = await move(path, to, {}, { itemId: id });
      did?.();
      info = await documentAt(id ?? entry.id ?? "", to);
    }
    // Other fields (icon, desktop position, …) live in a Yore attribute
    // where the volume keeps them; elsewhere they are left out.
    const at = entry.path ?? path;
    const stored = await storeFields(at, info, partial, id !== undefined);
    storeReceipt(at, info, partial);
    // No watcher of the disk hears of an attribute.
    if (stored) notify(at, { id: entry.id });
    return { ...entry, ...(await storedFields(at, info)), ...receiptFields(at, info) };
  }

  /** Where a patch renames its file to, if it does. */
  function patchTarget(path: string, partial: FileRecord): string | null {
    return typeof partial.name === "string" ? join(dirname(path), partial.name) : null;
  }

  async function patch(path: string, partial: FileRecord, opts?: WriteOptions) {
    path = normalize(path);
    const to = patchTarget(path, partial);
    return inOrder(order, to === null ? [path] : [path, to], () => patchAt(path, partial, opts));
  }

  async function patchById(id: string, partial: FileRecord, opts?: WriteOptions) {
    return atIdPath(
      order,
      id,
      async (path, did) => {
        const left = hasContent(partial) ? await aheadOfSave(id, path, partial, opts) : null;
        if (left) return left;
        const saved = await patchAt(path, partial, opts, id, did);
        await mineSaved(id, opts);
        return saved;
      },
      (path) => Promise.resolve(patchTarget(path, partial)),
    );
  }

  async function mkdir(path: string, opts?: MkdirOptions): Promise<FileEntry> {
    path = normalize(path);
    // (A link to a folder that is not there yet: that folder is made.)
    const existed = ledTo(await ops.stat(path));
    if (existed && existed.kind !== "directory")
      throw new YoreError(`EEXIST: ${path} is a file`, "EEXIST");
    if (!existed) await ops.mkdir(path, true);
    const info = await ops.stat(path);
    if (!info) throw notFound(path);
    // The folder's own icon (an app's data folder wears its app's glyph).
    if (!existed && opts?.icon) await storeFields(path, info, { icon: opts.icon });
    const entry = await entryFor(path, info);
    if (!existed) {
      track(idFor(info, path), path, info);
      notify(path, { id: entry.id });
    }
    return entry;
  }

  async function writeText(path: string, text: string, opts?: WriteOptions) {
    return writeBytes(normalize(path), new TextEncoder().encode(text), howOf({}, opts));
  }

  async function writeBlob(path: string, bytes: Uint8Array, opts?: WriteOptions) {
    return writeBytes(normalize(path), bytes, howOf({}, opts));
  }

  const UNVERSIONED: WriteHow = { versioned: false };

  async function openWrite(path: string, opts: OpenWriteOpts = {}): Promise<FileWriter> {
    path = normalize(path);
    const parent = dirname(path);
    const into = await ops.stat(dirname(await ops.placeOf(path)));
    if (!into) throw notFound(`parent not found: ${parent}`);
    let size = 0;
    // The id the file has while this writer writes it: each append changes
    // the file, and is this backend's own change, not news of another file.
    let writerId: string | null = null;
    // The file it writes: another that gets its name is not gone on with.
    let last: RealStat | null;
    if (opts.append) {
      last = ledTo(await ops.stat(path));
      size = last?.size ?? 0;
      if (last) {
        writerId = idFor(last, path);
        // (It keeps its number as long as it is held.)
        await holdId(writerId, path, last);
      }
    } else {
      const made = await inOrder(order, [path], () =>
        writeFile(path, new Uint8Array(), UNVERSIONED),
      );
      writerId = made.entry.id ?? null;
      last = made.stat;
    }
    let closed = false;
    const guard = () => {
      if (closed) throw new Error("EBADF: writer is closed");
    };
    /** (One that was not there may have been made meanwhile.) */
    const its = () => last ?? undefined;
    const changed = async (stat: RealStat) => {
      const info = through(last, stat);
      last = info;
      // Another computer's folder may take a part and say so to nobody. (Some
      // say no length, and have the last byte all the same.)
      if (info.size < size && !(await ops.readAt(path, size - 1, 1)).length)
        throw new YoreError(`EIO: not all of ${path} was taken`, "EIO");
      const id = writerId ?? idFor(info, path);
      writerId = id;
      track(id, path, info);
      notify(path, { id });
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
        await inOrder(order, [path], async () => {
          const now = await ops.append(path, bytes, last ? { was: last } : { into });
          size += bytes.byteLength;
          await changed(now);
        });
      },
      async truncate(length) {
        guard();
        if (length < 0 || length > size) throw new RangeError("truncate size out of range");
        await inOrder(order, [path], async () => {
          const now = await ops.truncate?.(path, length, its());
          const whole = ops.truncate ? null : await ops.read(path, its());
          size = length;
          if (whole) last = (await writeFile(path, whole.slice(0, length), UNVERSIONED)).stat;
          else if (now) await changed(now);
        });
      },
      async writeAt(offset, data) {
        guard();
        checkOffset(offset);
        const bytes = new Uint8Array(await asBlob(data).arrayBuffer());
        if (bytes.byteLength === 0) return;
        await inOrder(order, [path], async () => {
          // (One that is only gone on with is made by its first bytes.)
          if (!last) await changed(await ops.append(path, new Uint8Array(), { into }));
          const end = Math.max(size, offset + bytes.byteLength);
          if (ops.writeAt) {
            const now = await ops.writeAt(path, offset, bytes, its());
            size = end;
            await changed(now);
            return;
          }
          const whole = new Uint8Array(end);
          whole.set((await ops.read(path, its())).subarray(0, end));
          whole.set(bytes, offset);
          last = (await writeFile(path, whole, UNVERSIONED)).stat;
          size = end;
        });
      },
      // Each write is with the system already: there is nothing buffered here.
      flush() {
        guard();
        return Promise.resolve();
      },
      async sync() {
        guard();
        await inOrder(order, [path], async () => {
          if (last) await ops.sync?.(path, its());
        });
      },
      close() {
        // A file written a part at a time is no version until it is whole.
        if (!closed) history()?.changed(path, "unknown");
        closed = true;
        return Promise.resolve();
      },
      abort() {
        closed = true;
        return Promise.resolve();
      },
    };
  }

  /** The documents this session knows at `from` and in it, and what each is. */
  async function documentsIn(from: string): Promise<
    {
      readonly id: string;
      readonly path: string;
      readonly stat: RealStat;
      readonly record: RealFileRecord | null;
      readonly fields: Record<string, unknown>;
    }[]
  > {
    const found = [];
    for (const [id, { path }] of Array.from(seen)) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      const stat = await ops.stat(path).catch(() => null);
      if (!stat || stat.link || idFor(stat, path) !== id) continue;
      const record = persistIdentity(path, stat, id);
      found.push({ id, path, stat, record, fields: await storedFields(path, stat) });
    }
    return found;
  }

  /** The document that moves, and the folder it moves to, when they are known by
   *  their ids. */
  interface MovedIds {
    readonly itemId?: string | undefined;
    readonly parent?: string | null | undefined;
    /** Called once something is being moved. */
    readonly begun?: (() => void) | undefined;
    /** What moves, to another name in its folder, as it was seen there. */
    readonly asSeen?: Seen | undefined;
  }

  /** Never replaces another item unless `overwrite` says so (EEXIST). */
  function move(
    from: string,
    to: string,
    opts: MoveOptions & CopyWatch = {},
    ids: MovedIds = {},
  ): Promise<FileEntry> {
    from = normalize(from);
    to = normalize(to);
    const now = () => moveNow(from, to, opts, ids);
    return opts.acrossVolumes ? whileCrossing(from, to, now) : now();
  }

  async function moveNow(
    from: string,
    to: string,
    opts: MoveOptions & CopyWatch,
    { itemId, parent, begun, asSeen }: MovedIds,
  ): Promise<FileEntry> {
    const folder = dirname(to);
    const into = parent
      ? await documentAt(parent, folder)
      : (asSeen?.folder ?? ledTo(await ops.stat(folder)) ?? undefined);
    const info = asSeen
      ? asSeen.item
      : itemId === undefined
        ? await ops.stat(from)
        : await documentAt(itemId, from);
    if (!info) throw notFound(from);
    const id = idFor(info, from); // the id it holds, which the move reports
    if (opts.acrossVolumes && !info.link) track(id, from, info);
    const replaced = opts.overwrite ? await ops.stat(to) : null;
    const replacedId = replaced && forgottenId(to, replaced);
    const documents = opts.acrossVolumes ? await documentsIn(from) : [];
    const there = await ops.move(
      from,
      to,
      {
        overwrite: opts.overwrite === true,
        acrossVolumes: opts.acrossVolumes === true,
        signal: opts.signal,
        onProgress: opts.onProgress,
        stoppingMs: opts.stoppingMs,
        onLeft: leftIn(folder),
      },
      {
        was: { ...own(info), exact: itemId !== undefined },
        into: into && { ...into, exact: Boolean(parent) },
        unchanged: asSeen !== undefined,
        ...(opts.overwrite ? { replaces: replaced && own(replaced) } : {}),
        begun,
      },
    );
    // What the move replaced is gone (a case-only rename replaces nothing).
    const [before, now] = [replaced && own(replaced), own(info)];
    if (before && !(before.device === now.device && before.inode === now.inode)) {
      forget(to, before);
      if (replacedId) history()?.removed([replacedId]);
    }
    records.movePaths(from, to);
    unclaimed.delete(from);
    unclaimed.delete(to);
    const moved = there.stat;
    const changed: string[] = [];
    // On another volume they are new files, and the same documents.
    if (!moved.link && inodeKey(moved) !== inodeKey(info))
      for (const { id, path, stat, record, fields } of documents) {
        const at = to + path.slice(from.length);
        const copy = there.copies.get(path.slice(from.length));
        const after = path === from ? moved : copy?.made;
        if (!copy || !after) continue;
        // Another program may have been in it before it was copied.
        if (inodeKey(copy.was) !== inodeKey(stat)) {
          // It is another file, as after an atomic save where it was (`classify`).
          retire(id);
          seen.delete(id);
          changed.push(at);
          continue;
        }
        await carry(id, record, stat, at, after);
        history()?.carried(id, at, after);
        // (A window that knows it as it was then has not seen what is there.)
        if (signatureOf(copy.was) === signatureOf(stat))
          rebased.set(id, { was: signatureOf(stat), now: signatureOf(after) });
        else changed.push(at);
        const generation = generationOf(id, stat);
        if (generation !== undefined)
          successors.set(id, { generation, signature: signatureOf(after) });
        if (Object.keys(fields).length && !Object.keys(await storedFields(at, after)).length)
          // (Where the volume keeps attributes the copy has them already.)
          await storeFields(at, after, fields as FileRecord, true).catch(unlessGone);
        if (path !== from) await notifyMove(path, at, id, after);
      }
    if (moved.link) {
      // The document it leads to has not moved.
      const known = seen.get(id);
      if (known?.byLink && known.path === from) {
        seen.set(id, { ...known, path: to });
        diskWatches.sync();
      }
      vacate(from);
      notify(from, { kind: "remove" });
      notify(to);
    } else {
      const id = idFor(moved, to);
      const past = history();
      if (past) {
        const kept = await past.keeps(to, moved);
        past.moved(from, to, kept ? await past.moment(id, to, moved) : undefined);
      }
      await notifyMove(from, to, id, moved);
      for (const at of changed) {
        const now = at === to ? moved : there.copies.get(at.slice(to.length))?.made;
        if (!now) continue;
        const id = idFor(now, at);
        dropUrl(id);
        notify(at, { id });
        past?.changed(at);
      }
    }
    return entryFor(to, moved);
  }

  /** Gives the copies at `to` the originals' Yore-only fields, and what has the
   *  name of one by then none. While they are `held`: the folder they are in may
   *  have another name as soon as they are not. The copy is made: one that
   *  takes no fields is no failure of it, nor of the others. */
  async function copyFields(from: string, to: string, held: CopiesHeld): Promise<void> {
    for (const [way, { made: copy }] of held.copies) {
      const [source, at] = [held.from + way, held.to + way];
      try {
        const [info, copied] = [await ops.stat(source), await ops.stat(at)];
        if (!info || !copied || inodeKey(own(copied)) !== inodeKey(copy)) continue;
        const fields = await storedFields(from + way, info, source);
        // (Where both volumes keep attributes the copy has them already.)
        if (
          Object.keys(fields).length &&
          !Object.keys(await storedFields(to + way, copied, at)).length
        )
          await storeFields(to + way, copied, fields as FileRecord, true, { ...held, at });
      } catch (error) {
        if (!foundAnother(error) && !isGone(error))
          console.warn(`[real-files] ${to + way} has no icon or place of its original:`, error);
      }
    }
  }

  async function copy(
    from: string,
    to: string,
    itemId: string | undefined,
    watch: CopyWatch,
  ): Promise<FileEntry> {
    from = normalize(from);
    to = normalize(to);
    const into = ledTo(await ops.stat(dirname(to))) ?? undefined;
    if (await ops.stat(to)) throw new YoreError(`EEXIST: ${to}`, "EEXIST");
    const info = itemId === undefined ? await ops.stat(from) : await documentAt(itemId, from);
    if (!info) throw notFound(from);
    const { stat: copied } = await ops.copy(
      from,
      to,
      {
        was: { ...own(info), exact: itemId !== undefined },
        into,
        copied: (held) => copyFields(from, to, held),
      },
      { ...watch, onLeft: leftIn(dirname(to)) },
    );
    // What a link leads to has not changed: a change that another program made
    // to that a moment ago is still to be told.
    const id = idFor(copied, to);
    if (!isElsewhere(copied) || !seen.has(id)) track(id, to, copied);
    const entry = await entryFor(to, copied);
    notify(to, isElsewhere(copied) ? {} : { id: entry.id });
    return entry;
  }

  /** Whether an item is no more when its name is deleted: a file with
   *  another (a hard link) goes on under that. */
  const isLast = (stat: RealStat) => (stat.links ?? 1) === 1;

  /** The id of the file at `path` when its history goes with it: with its
   *  last name, and not with a link to it. */
  const forgottenId = (path: string, stat: RealStat): string | null =>
    stat.kind === "file" && !stat.link && isLast(stat) ? idFor(stat, path) : null;

  /** The ids of the files at and in `path`, by where each is. (Of what may
   *  not be read, none.) */
  async function* filesFrom(path: string, stat: RealStat): AsyncGenerator<[string, string]> {
    const id = forgottenId(path, stat);
    if (id !== null) yield [path, id];
    if (stat.kind !== "directory" || stat.link) return;
    for (const item of await ops.list(path).catch(() => []))
      yield* filesFrom(join(path, item.name), item.stat);
  }

  /** Says each file it deleted to `deleted`. */
  async function removeTree(
    path: string,
    info: RealStat,
    deleted: (id: string) => void = () => {},
    looks = { left: 10 * TURNS },
    exact = false,
  ): Promise<void> {
    // A link goes by itself; what it leads to is not in this folder.
    const was = { ...own(info), exact };
    if (info.link) {
      await ops.remove(path, was);
      forget(path, was);
      return;
    }
    const id = forgottenId(path, info);
    if (info.kind === "directory") await removeFolder(path, was, deleted, looks);
    else await ops.remove(path, was);
    if (isLast(info)) forget(path, info);
    if (id !== null) deleted(id);
  }

  /** The items of folders that are to be deleted. */
  const standing = createLateAnswers<true>(REMOVE_WAITS);

  /** Rejects when an item in the folder at `path` doesn't answer, before anything
   *  waits for it with no end. (Once a deletion has begun nobody can give it up:
   *  it may go on whenever the place is back.) */
  async function mustAnswer(path: string): Promise<void> {
    const items = (await ops.names(path)).map(({ name }) => join(path, name));
    standing.forget((at) => at.startsWith(`${path}/`));
    const said = () => true as const;
    const answers = await standing.ask(
      items.map((at) => ({ key: at, ask: () => ops.stat(at).then(said, said) })),
    );
    const late = items.find((_, index) => !answers[index]);
    if (late !== undefined) throw new YoreError(`ETIMEDOUT: ${late} does not answer`, "ETIMEDOUT");
  }

  /** The same of a folder, which other programs may still save in: what is in it
   *  is looked at again until nothing is. */
  async function removeFolder(
    path: string,
    was: SeenItem,
    deleted: (id: string) => void,
    looks: { left: number },
  ): Promise<void> {
    for (;;) {
      try {
        await mustAnswer(path);
        for (const item of await ops.list(path, was))
          await removeTree(join(path, item.name), item.stat, deleted, looks);
        await ops.remove(path, was);
        return;
      } catch (error) {
        const changed =
          foundAnother(error) || ["ENOENT", "ENOTEMPTY"].includes(String(errorCode(error)));
        if (!changed) throw error;
        // Another program was first.
        if ((await ops.stat(path)) === null) return;
        if (looks.left-- <= 0)
          throw foundAnother(error)
            ? new YoreError(`${path} is in another folder's place`, MOVED)
            : error;
      }
    }
  }

  /** Remembers what a copy into `folder` left there, until it is gone. */
  const leftIn = (folder: string) => (name: string, stays: boolean) => {
    records.setUnfinished(join(folder, name), stays);
  };

  /** What copies left behind that is being removed now. */
  const removing = new Set<string>();

  /** Removes what copies had to leave in `folder`, which answers now: the folders
   *  that Yore made for them, by the names it wrote down. */
  async function removeUnfinished(folder: string): Promise<void> {
    for (const path of records.unfinished()) {
      if (dirname(path) !== folder || removing.has(path)) continue;
      removing.add(path);
      try {
        const info = await ops.stat(path);
        // It may be on a volume that is not mounted there now.
        if (!info) continue;
        const isOurs =
          info.kind === "directory" &&
          !info.link &&
          basename(path).startsWith(REAL_WRITE_TEMP_PREFIX) &&
          // (Yore puts one item in it.)
          (await ops.names(path)).length <= 1;
        if (isOurs) await removeTree(path, info);
        records.setUnfinished(path, false);
      } catch (error) {
        // At the next look, then.
        console.warn(`[real-files] ${path} could not be removed yet:`, error);
      } finally {
        removing.delete(path);
      }
    }
  }

  /** `itemId`: the item it has to be, a link by its own id or by that of what
   *  it leads to. */
  async function remove(path: string, itemId?: string): Promise<void> {
    path = normalize(path);
    let info = await ops.stat(path);
    if (itemId !== undefined && !(info && linkIdOf(info) === itemId))
      info = await documentAt(itemId, path);
    if (!info) throw notFound(path);
    await guard.whole(path);
    if (info.link) {
      await removeTree(path, info, undefined, undefined, itemId !== undefined);
      vacate(path);
      notify(path, { kind: "remove" });
      await leftTrash(path);
      return;
    }
    const id = idFor(info, path);
    const deleted: string[] = [];
    try {
      await removeTree(path, info, (file) => deleted.push(file), undefined, itemId !== undefined);
    } finally {
      // (What a folder held when it could not be deleted whole, too.)
      if (deleted.length) history()?.removed(deleted);
    }
    if (isLast(info)) retire(id);
    seen.delete(id);
    vacate(path);
    notify(path, { kind: "remove", id });
    await leftTrash(path);
  }

  /** An item was deleted: one that was in the Trash has a record there. */
  async function leftTrash(path: string): Promise<void> {
    if (!options.trash || !isInTrash(path, folder("trash"))) return;
    await options.trash.forget?.(path).catch((error: unknown) => {
      console.warn("[real-files] the Trash keeps its record of", path, error);
    });
    trashChanged(path);
  }

  /** Whoever shows the Trash folder shows what is in a volume's trash too. */
  function trashChanged(path: string): void {
    const trash = folder("trash");
    if (!path.startsWith(`${trash}/`)) notify(trash);
  }

  async function removeById(id: string): Promise<void> {
    if ((await resolvePath(id)) === null) return;
    await atIdPath(order, id, (path) => remove(path, id));
  }

  async function renameById(
    id: string,
    { name, parentId, overwrite, acrossVolumes }: RenameOptions = {},
  ): Promise<FileEntry> {
    let to = "";
    return atIdPath(
      order,
      id,
      async (from, did) => {
        if (to === from) return entryFor(from, await documentAt(id, from));
        return move(
          from,
          to,
          { overwrite: overwrite === true, acrossVolumes: acrossVolumes === true },
          // (A copy to another volume is not begun again and again.)
          { itemId: id, parent: parentId, begun: acrossVolumes ? did : undefined },
        );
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

  /** Whether what a host's Trash took, which is at `trashed`, is `was`, as far as
   *  can be told: a server may give an item another number with its new place,
   *  and a program may not be let at the Trash. */
  async function isInTrashAs(was: RealStat, trashed: string): Promise<boolean> {
    const now = await ops.stat(trashed).catch(() => null);
    if (!now) return true;
    if (now.link) return was.link !== undefined;
    if (isSeen(own(now), own(was), true)) return true;
    return (
      !was.link &&
      now.kind === "directory" &&
      was.kind === "directory" &&
      now.modifiedAt === was.modifiedAt
    );
  }

  /** Gives what was not meant for the Trash its place at `path` back, unless
   *  something has that by now. (The desktop does it, whoever asked: a program
   *  that may not open the Trash's hidden folder is not asked about it, and
   *  nothing stays there for that.) */
  async function takeBack(trashed: string, path: string): Promise<void> {
    await forDesktop(async () => {
      const [there, here] = await Promise.all([trashed, path].map((at) => ops.stat(at)));
      // It never went: a link leads to the Trash, and the item was there before.
      // To restore it would take it out of there.
      if (there && here && inodeKey(there) === inodeKey(here)) return;
      await (options.trash ? restoreFromTrash(trashed) : move(trashed, path));
    }).catch((error: unknown) => {
      console.warn(`[real-files] another item at ${path} is in the Trash:`, error);
    });
  }

  /** `itemId`: the item it has to be. `asSeen`: what was seen there. */
  async function moveToTrash(
    path: string,
    was = path,
    itemId?: string,
    asSeen?: Seen,
  ): Promise<string> {
    path = normalize(path);
    was = normalize(was);
    const panels = filePanelHost();
    if (!panels) throw unsupported("Move to Trash without the host's file panels");
    if (was !== path) {
      // The host's Trash goes by where the item is and what it is called there.
      const named = join(dirname(was), await uniqueName(dirname(was), basename(was)));
      await move(path, named, {}, { itemId });
      try {
        return await moveToTrash(named, named, itemId);
      } catch (error) {
        // Not in the Trash: it is where it was. (What has the name by now may be
        // another's, and keeps it.)
        if (!foundAnother(error) && (await ops.stat(named))) await move(named, path);
        throw error;
      }
    }
    const info = asSeen
      ? asSeen.item
      : itemId === undefined
        ? await ops.stat(path)
        : await documentAt(itemId, path);
    if (!info) throw notFound(path);
    const id = idFor(info, path);
    const trashed = await guard.taking(
      path,
      (at, place) => (at === place ? panels.trash(place) : panels.trash(place, at)),
      { ...own(info), exact: itemId !== undefined },
      asSeen !== undefined,
    );
    // The system's own call may take a path, and with it what has the name by
    // then. (Who saw the item before looks for more than that.)
    if (!asSeen && !(await isInTrashAs(info, normalize(trashed)))) {
      await takeBack(normalize(trashed), path);
      throw anotherItem(path);
    }
    // Nothing went: a link leads to the Trash, and the item is there already.
    const still = await ops.stat(path);
    if (still && inodeKey(still) === inodeKey(info)) return trashed;
    // It keeps its inode (and so its id) in the Trash.
    records.movePaths(path, normalize(trashed));
    if (options.trash) trashChanged(normalize(trashed));
    if (info.link) {
      vacate(path);
      notify(path, { kind: "remove" });
      return trashed;
    }
    history()?.moved(path, normalize(trashed));
    unclaimed.delete(path);
    dropUrl(id);
    seen.delete(id);
    vacate(path);
    notify(path, { kind: "remove", id });
    return trashed;
  }

  async function restoreFromTrash(path: string): Promise<string> {
    if (!options.trash) throw unsupported("Restoring from the Trash");
    const info = await ops.stat(path);
    if (!info) throw notFound(path);
    const id = idFor(info, path);
    const there: { stat?: RealStat | null } = {};
    const moving = guard.moving(own(info), (stat) => {
      there.stat = stat;
    });
    const restored = normalize(
      await options.trash.restore(path, moving).catch((error: unknown) => {
        throw foundAnother(error)
          ? new YoreError(`${path} stays in the Trash: its folder was just replaced`, MOVED)
          : error;
      }),
    );
    records.movePaths(path, restored);
    if (info.link) {
      // What it leads to was not in the Trash.
      vacate(path);
      notify(path, { kind: "remove" });
      notify(restored);
    } else {
      history()?.moved(path, restored);
      await notifyMove(path, restored, id, there.stat ?? info);
    }
    trashChanged(path);
    return restored;
  }

  // ── What was seen before ─────────────────────────────────────────────
  async function sightOf(path: string, isOld?: IsContent): Promise<Sight> {
    path = normalize(path);
    const around = await ops.stat(dirname(path));
    // (That it cannot be looked into does not say that nothing is there.)
    if (around?.link?.broken === "closed")
      throw new YoreError(`EACCES: ${dirname(path)} cannot be looked into`, "EACCES");
    const folder = ledTo(around);
    return sighted(path, folder, folder && (await ops.stat(path)), isOld);
  }

  function sighted(
    path: string,
    folder: RealStat | null,
    item: RealStat | null,
    isOld?: IsContent,
  ): Sight {
    // A time in whole seconds may be FAT's, and two saves in one of its steps look
    // alike. (Any other is as good as a number of its own.)
    const isRough = item?.kind === "file" && !item.link && Number.isInteger(item.modifiedAt / 1000);
    /** Runs `change` for what was seen. */
    const forSeen = <T>(change: (seen: Seen) => Promise<T>, other = path): Promise<T> =>
      inOrder(order, [path, other], async () => {
        if (!folder) throw notFound(`parent not found: ${dirname(path)}`);
        return change({ item, folder, isOld });
      });
    const isAt = async (at: string): Promise<boolean> => {
      const now = item && (await ops.stat(at).catch(() => null));
      // (By its size and its time, too, where the system gives it another number.)
      if (now === null || !isSeen(own(now), item && own(item), true, true)) return false;
      if (!isRough || !isOld) return true;
      return readBlob(at).then(isOld, () => false);
    };
    return {
      item: item && {
        type: item.kind === "directory" ? "folder" : "file",
        size: item.size,
        modifiedAt: item.modifiedAt,
        isLink: item.link !== undefined,
      },
      hasFolder: folder?.kind === "directory",
      isAt,
      write: (blob) =>
        forSeen(async (seen) => {
          if (seen.item?.link) throw new YoreError(`ELOOP: ${path} is a link`, "ELOOP");
          const record = { type: "file", mime: "application/octet-stream", blob } as const;
          const bytes = await recordBytes(record, path);
          withReceipt(
            path,
            record,
            await writeNow(path, bytes, { ...howOf(record), asSeen: seen }),
          );
        }),
      mkdir: () =>
        forSeen(async (seen) => {
          if (seen.item) throw notAsSeen(path);
          await ops.mkdir(path, false, seen.folder).catch((error: unknown) => {
            throw errorCode(error) === "EEXIST" ? notAsSeen(path) : error;
          });
          const info = await ops.stat(path);
          if (!info) throw notAsSeen(path);
          const id = idFor(info, path);
          track(id, path, info);
          notify(path, { id });
        }),
      rename: (name) => {
        const to = join(dirname(path), name);
        return forSeen(async (seen) => {
          await move(path, to, {}, { asSeen: seen });
          return { left: sighted(path, folder, null), there: sighted(to, folder, item, isOld) };
        }, to);
      },
      moveToTrash: (inside) =>
        forSeen(async (seen) => {
          const trashed = normalize(await moveToTrash(path, path, undefined, seen));
          // The Trash takes what has the name when it comes to that, and a
          // folder with what is in it by then.
          const isMeant =
            (await isAt(trashed)) &&
            (seen.item?.kind !== "directory" ||
              (await hasOnlySeen(trashed, inside, (at) => list(at)).catch(() => false)));
          if (isMeant) return;
          await takeBack(trashed, path);
          throw notAsSeen(path);
        }),
    };
  }

  // ── Folders ──────────────────────────────────────────────────────────
  function folder(name: FolderName): string {
    const named = options.folders?.[name];
    if (named !== undefined) return normalize(named);
    const home = normalize(ops.homeDirectory());
    switch (name) {
      case "home":
        return home;
      case "documents":
        return `${home}/Documents`;
      case "desktop":
        return `${home}/Desktop`;
      case "downloads":
        return `${home}/Downloads`;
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

  return {
    ...(ops.realPath ? { realPath: ops.realPath.bind(ops) } : {}),
    isUserReadOnly: () => false,
    exists: async (path: string) => (await ops.stat(normalize(path))) !== null,
    readText,
    readTexts: (paths: readonly string[]) =>
      Promise.all(paths.map((path) => readText(path).catch(() => null))),
    writeText: (path: string, text: string, opts?: WriteOptions) =>
      inOrder(order, [normalize(path)], () => writeText(path, text, opts)),
    writeBlob: (path: string, bytes: Uint8Array, opts?: WriteOptions) =>
      inOrder(order, [normalize(path)], () => writeBlob(path, bytes, opts)),
    checkpointById,
    checkpoint: async (path: string, opts?: CheckpointOptions) =>
      checkpointById(await idOf(path), opts),
    labelVersionById,
    labelVersion: async (path: string, vid: number, label: string) =>
      labelVersionById(await idOf(path), vid, label),
    listSessionsById,
    listSessions: async (path: string) => listSessionsById(await idOf(path)),
    beginSessionById,
    beginSession: async (path: string, opts?: SessionOptions) =>
      beginSessionById(await idOf(path), opts),
    list,
    stat,
    read,
    readBlob,
    spaceAt: async (path: string) => (await ops.space?.(normalize(path))) ?? null,
    sightOf,
    // A disk's number is given anew when it is plugged in, and some file
    // systems' at each start. It is left out only where the user's home is:
    // there is one of those, while two sticks may be copies of each other.
    async lastingId(path: string) {
      const stat = await ops.stat(normalize(path));
      if (!stat) return null;
      const home = await ops.stat(ops.homeDirectory()).catch(() => null);
      return `folder:${inodeKey({ ...stat, device: stat.device === home?.device ? 0 : stat.device })}`;
    },
    openReadSource,
    // A folder's icons are drawn without its files where those are a
    // neighbor's: their names say what they are.
    readHead: async (path: string) => ((await farPlace(normalize(path))) ? null : undefined),
    async thumbnail(path: string, ask: ThumbnailAsk) {
      const place = await farPlace(normalize(path));
      if (!place) return undefined;
      if (!place.isNeighbors || !options.neighborPicture || !mayHaveThumbnail(ask.type))
        return null;
      return options.neighborPicture(place.path, ask);
    },
    async readURL(path: string) {
      const entry = await readEntry(path);
      const id = entry.id ?? normalize(path);
      // Who asks may not be who it was made for. The file itself is judged: by
      // now the path may lead to another.
      if (urls.has(id)) await guard.open((await resolvePath(id)) ?? normalize(path));
      const held = urls.get(id);
      if (held) return held.made.url;
      const blob = await readBlob(path);
      const made = createReadUrl(blob, (content) => {
        const { address, ...held } = createBlobAddress(content);
        return { url: address, ...held };
      });
      if (made instanceof Promise) return (await made).url;
      urls.set(id, { blob, made });
      return made.url;
    },
    readFork: () => Promise.resolve(null),
    // Permissions are the host's: a write that is refused rejects with its error.
    isWritablePath: () => true,
    isSharedPath: () => false,
    listMounts: () => {
      const neighbors = options.neighbors?.();
      return [
        ...(driveHost()?.mounted() ?? []).map((drive) => ({
          path: drive.path,
          backend: "drive",
          writable: drive.readOnly ? ("no" as const) : ("yes" as const),
        })),
        ...serverFolders().map((path) => ({
          path,
          backend: "server",
          // What may be written there only the server knows.
          writable: "partial" as const,
        })),
        ...(neighbors
          ? [{ path: neighbors, backend: "neighbors", writable: "partial" as const }]
          : []),
      ];
    },
    unmount: (path: string) => {
      throw new YoreError(`Not an ejectable mount: ${path}`, "EINVAL");
    },
    isEjectable: (path) =>
      typeof path === "string" &&
      ((driveHost()?.mounted() ?? []).some((drive) => drive.path === normalize(path)) ||
        serverFolders().includes(normalize(path))),
    write: (path: string, record: WriteRecord, opts?: WriteOptions) =>
      inOrder(order, [normalize(path)], () => write(path, record, opts)),
    openWrite,
    // What programs download is in their data folders.
    async storageQuotaShortfall(bytesNeeded: number) {
      checkByteCount(bytesNeeded);
      if (bytesNeeded === 0) return null;
      try {
        return storageShortfall(bytesNeeded, (await ops.space?.(appDataRoot))?.free, "disk space");
      } catch (error) {
        console.error("[files] the free space could not be read:", error);
        return SHORTFALL_UNCHECKED;
      }
    },
    mkdir: (path: string, opts?: MkdirOptions) =>
      inOrder(order, [normalize(path)], () => mkdir(path, opts)),
    patch,
    move: (from: string, to: string, opts?: MoveOptions & CopyWatch) =>
      inOrder(order, [normalize(from), normalize(to)], () => move(from, to, opts)),
    rename: (from: string, to: string, opts?: MoveOptions) =>
      inOrder(order, [normalize(from), normalize(to)], () => move(from, to, opts)),
    remove: (path: string, { id }: ItemOptions = {}) =>
      inOrder(order, [normalize(path)], () => remove(path, id)),
    copy: (from: string, to: string, { id, ...watch }: ItemOptions & CopyWatch = {}) =>
      inOrder(order, [normalize(from), normalize(to)], () => copy(from, to, id, watch)),
    mkAlias: (path: string, target: string, extra?: object) =>
      inOrder(order, [normalize(path)], () => mkAlias(path, target, extra)),
    resolveAlias,
    moveToTrash: (path: string, was = path, { id }: ItemOptions = {}) =>
      inOrder(order, [normalize(path), normalize(was)], () => moveToTrash(path, was, id)),
    restoreFromTrash: (path: string) =>
      inOrder(order, [normalize(path)], () => restoreFromTrash(normalize(path))),
    async emptyTrash() {
      if (!options.trash) throw unsupported("Emptying the Trash");
      const past = history();
      const files = new Map<string, string>();
      const places = past ? [folder("trash"), ...((await options.trash.elsewhere?.()) ?? [])] : [];
      if (past)
        for (const path of places) {
          const stat = await ops.stat(path).catch(() => null);
          if (stat) for await (const [at, id] of filesFrom(path, stat)) files.set(at, id);
        }
      try {
        await options.trash.empty();
      } finally {
        // Usually nothing is left, and no file need be asked after.
        let left = false;
        for (const place of places)
          left ||= await ops
            .stat(place)
            .then(async (stat) => stat !== null && (await ops.names(place)).length > 0)
            .catch(() => true);
        const deleted: string[] = [];
        for (const [path, id] of files) {
          unclaimed.delete(path);
          if (!left || !(await ops.stat(path).catch(() => true))) deleted.push(id);
        }
        if (deleted.length) past?.removed(deleted);
      }
      notify(folder("trash"), { kind: "remove" });
    },
    uniqueName,
    watch,
    invalidate(path: string, extra: VfsEvent = {}) {
      notify(path, extra);
      if (!options.trash || (extra.kind !== "mount" && extra.kind !== "unmount")) return;
      // A volume brings what is in its trash, and takes it along.
      findTrashPlaces();
      notify(folder("trash"));
    },
    async statById(id: string) {
      if ((await documentPath(id)) === null) return null;
      return textById(id, STAT_BODY_MAX, false).catch((error: unknown) => {
        // It went since, or its folder never stays where it is.
        if (foundAnother(error) || errorCode(error) === "ENOENT") return null;
        throw error;
      });
    },
    readById: (id: string) => textById(id, READ_BODY_MAX, true),
    writeById,
    patchById,
    removeById,
    renameById,
    pathFor: resolvePath,
    folder,
    appDataFolder,
    appDataRoot: () => appDataRoot,
    yoreFolders: () => options.yoreFolders ?? [],
    ...(options.folderKind ? { folderKind: options.folderKind } : {}),
    ...(options.isShared ? { isShared: options.isShared } : {}),
    mayOpen: (path: string) => guard.open(normalize(path)),
    mayGive: (path: string) => guard.give(normalize(path)),
    picked: (program: Program, paths: readonly string[]) => guard.picked(program, paths),
    listVersions: async (path: string) => listVersionsById(await idOf(path)),
    listVersionsById,
    readVersionById,
    restoreVersionById,
    deleteVersionById,
    clearVersionsById,
    clearAllVersions: async () => historyHere().clear(),
    restoreGoneFile,
    historyUsage: async () => (await history()?.usage()) ?? null,
    // A disk has nothing that is in no folder.
    leftovers: () => Promise.resolve(null),
    trashLeftovers: () => Promise.resolve(null),
    deleteLeftovers: () => Promise.resolve(),
  };
}
