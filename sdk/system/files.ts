// VFS facade + mount table. One mount table here; one dispatcher;
// every op flows through this module.
//
// Mount entry shape:
//   { path, fs }
//
// Backend mounts own their subtree exclusively: the most-specific mount
// whose path is a prefix of (or equals) the queried path is the one the
// dispatcher dispatches to.
//
// Read-only safety: backends that aren't writable advertise it via
// `isWritablePath()` (full-mount or per-path); the dispatcher throws
// EROFS on mutations that resolve to a read-only path.

/**
 * Reads and writes files on the desktop's filesystem, the same one Filer shows.
 *
 * Paths are absolute and start with `/`. Ask for a folder by what it is for
 * (`folder("documents")`, `appDataFolder("myapp")`) rather than writing its
 * path. You can read anywhere, but you can only change files under the home
 * folder (and one level into a neighbor's shared folder,
 * `/Neighbors/<peer>/<shared>/…`); everything else is read-only. Every call waits for the filesystem, so the
 * script pauses until the file is read or written. A call that fails aborts
 * the fiber with a message such as `ENOENT: /Home/Documents/missing.txt`;
 * run it in its own fiber to catch it.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var docs = Files.folder("documents")
 * var path = docs + "/hello.txt"
 * if (Files.exists(path)) System.print(Files.readText(path)) //> Hello from the VFS
 * var fiber = Fiber.new { Files.readText(docs + "/missing.txt") }
 * fiber.try()
 * System.print(fiber.error) //> ENOENT: /Home/Documents/missing.txt
 * ```
 *
 * @example
 * ```ts
 * import { exists, folder, readText, writeText } from "../../sdk/system/files.ts";
 * const docs = folder("documents");
 * const path = `${docs}/hello.txt`;
 * if (await exists(path)) console.log(await readText(path));
 * try {
 *   await readText(`${docs}/missing.txt`);
 * } catch (error) {
 *   console.log(String(error)); // ENOENT: /Home/Documents/missing.txt
 * }
 * await writeText(path, "Hello from the VFS");
 * ```
 *
 * @wren-service
 */

import { fileOperation } from "./files/internal/files-binding.ts";
import { isUserReadOnly as userReadOnly } from "./files/internal/user-write-policy.ts";
import type { FileEntry, FileIcon, FileRecord } from "./files/internal/entries.ts";
import type { Window } from "../gui/toolkit.ts";
import type {
  SessionInfo,
  SessionParticipant,
  VersionListRow,
  VersionRow,
} from "./files/internal/file-records.ts";
import type { FileWatch, WatchOptions } from "./files/internal/file-watch.ts";
import type { OpenWriteOpts, FileWriter } from "./files/internal/open-write.ts";
import type { FileSession } from "./files/internal/file-session.ts";
export { FileSession } from "./files/internal/file-session.ts";
type VfsListener = { fire(change: FileChange): unknown }["fire"];

export type { OpenWriteOpts, FileWriter } from "./files/internal/open-write.ts";

// ── Types ────────────────────────────────────────────────────────────

// The value types the Files API hands out. Re-exported here so they stay
// this module's (and, in Wren, this module's classes) once their files move
// under internal/ (tree-reorg plan § 0).
export type { FileEntry, FileIcon, FileRecord, WriteRecord } from "./files/internal/entries.ts";

export type {
  SessionInfo,
  SessionParticipant,
  UserRecord,
  VersionListRow,
  VersionRow,
} from "./files/internal/file-records.ts";

/** One change under a watched folder, as `Files.watch` reports it. */
export interface FileChange {
  /** The path that changed. */
  readonly path: string;
  /** How: "remove", "move", "mount", "unmount"; absent for a write. "lost": more
   *  changed than could be told, so look at what is there. */
  readonly kind?: string;
  /** The changed file's id (it survives renames and moves). */
  readonly id?: string;
  /** A move's old path. */
  readonly from?: string;
  /** A move's new path. */
  readonly to?: string;
  /** A move's id before it (the same file). */
  readonly fromId?: string;
  /** A move's id after it (the same file). */
  readonly toId?: string;
  /** True when the write only stamps bookkeeping (Trash's originalPath),
   *  not new content: refresh a view, but the file did not change. */
  readonly bookkeeping?: boolean;
}

// ── Dynamic mounts ───────────────────────────────────────────────────
// Removable volumes (mounted ISO images today) attach and detach at
// runtime. They live in the same MOUNTS table as the fixed mounts, so
// the dispatcher needs no special casing — a mounted disc at /<name>
// shows up in the root listing via derivedFolders like any other mount.
// `removable: true` marks the entry ejectable; isEjectable() is the
// shell's gate for showing an Eject menu item.

/**
 * Ejects the removable volume mounted at path (a disc); its files stay stored.
 *
 * Aborts with `EINVAL` when path is not an ejectable mount.
 */
export function unmount(path: string) {
  fileOperation("unmount")(path);
}

/**
 * Whether path is a removable volume Eject would unmount (a mounted disc).
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.isEjectable(Files.folder("home"))) //> false
 * ```
 */
export function isEjectable(path: string) {
  return fileOperation("isEjectable")(path);
}

// ── Introspection ────────────────────────────────────────────────────
// Read-only snapshot of the mount table for tooling (Internals' VFS tab).
// 'partial' is reserved for backends that expose per-path policy via
// isWritablePath (e.g. netFS — only one-segment-deep files inside each
// peer's shared folder are writable).

/** One mounted volume, as listMounts reports it. */
export interface MountInfo {
  /** Where it is mounted. */
  readonly path: string;
  /** Its kind of storage ("user-fs", "static-fs", "net-fs", …). */
  readonly backend: string;
  /** Whether it can be written: every path, some paths, or none. */
  readonly writable: "yes" | "partial" | "no";
}

/**
 * Every mounted volume: where it is, what stores it, and whether it can be written.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * for (m in Files.listMounts()) if (m.path == Files.folder("home")) System.print(m.writable) //> yes
 * ```
 */
export function listMounts(): MountInfo[] {
  return fileOperation("listMounts")();
}

// ── Watching ─────────────────────────────────────────────────────────
// Callers watch a path prefix; mutations under it call the listener. Used by
// desktop icons (/Home/Desktop), Filer windows (the current folder), the
// Trash glyph (/Home/Trash), scripts, etc. The listener table is
// internal/changes.ts.

export { FileWatch, type WatchOptions } from "./files/internal/file-watch.ts";

/**
 * Calls fn with each change to anything under prefix, until the watch is cancelled.
 *
 * A change is reported after it is stored, including changes made in the
 * desktop's other tabs. The watch ends by itself when the script does.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var docs = Files.folder("documents")
 * var w = Files.watch(docs) {|c| System.print("changed " + c.path) }
 * Files.writeText(docs + "/w.txt", "hi")
 * w.cancel()
 * System.print(w.active) //> false
 * ```
 *
 * @example
 * ```ts
 * import { folder, watch } from "../../sdk/system/files.ts";
 * const lifetime = new AbortController(); // abort it when your app quits
 * watch(folder("documents"), (change) => console.log("changed", change.path), {
 *   signal: lifetime.signal,
 * });
 * ```
 *
 * @wren-callback fn cancel
 */
export function watch(prefix: string, fn: VfsListener, options: WatchOptions = {}): FileWatch {
  return fileOperation("watch")(prefix, fn, options);
}

// ── Public API: read ─────────────────────────────────────────────────

/**
 * The files and folders in the folder at path, as FileEntry values.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * for (e in Files.list(Files.folder("documents"))) System.print(e.name)
 * //> hello.txt
 * //> todo.txt
 * ```
 *
 * @example
 * ```ts
 * import { folder, list } from "../../sdk/system/files.ts";
 * for (const entry of await list(folder("documents"))) {
 *   console.log(entry.type === "folder" ? `${entry.name}/` : entry.name);
 * }
 * ```
 */
export async function list(path: string, options: ListOptions = {}): Promise<FileEntry[]> {
  return fileOperation("list")(path, options);
}

/** How `Files.list` lists a folder. */
export interface ListOptions {
  /** Include entries marked hidden, which a listing leaves out (a program's own dot files). */
  hidden?: boolean;
}

/**
 * The entry at path, or null if nothing is there.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var e = Files.stat(Files.folder("documents") + "/hello.txt")
 * System.print(e.type) //> note
 * System.print(Files.stat(Files.folder("home") + "/nowhere")) //> null
 * ```
 *
 * @example
 * ```ts
 * import { folder, stat } from "../../sdk/system/files.ts";
 * const entry = await stat(`${folder("documents")}/hello.txt`);
 * console.log(entry?.type ?? "missing"); // "note"
 * ```
 */
export async function stat(path: string): Promise<FileEntry | null> {
  return fileOperation("stat")(path);
}

// Filer/Desktop consult this user-facing policy before mutations. The VFS
// mount policy below still owns actual backend writability.
/**
 * Whether Filer treats path as read-only for the user (system folders under /Home such as the Trash itself).
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.isUserReadOnly(Files.folder("documents") + "/a.txt")) //> false
 * ```
 */
export function isUserReadOnly(path: string): boolean {
  return userReadOnly(path);
}

/**
 * Whether a file or folder is at path.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.exists(Files.folder("documents"))) //> true
 * ```
 *
 * @example
 * ```ts
 * import { exists, folder, mkdir } from "../../sdk/system/files.ts";
 * const letters = `${folder("documents")}/Letters`;
 * if (!(await exists(letters))) await mkdir(letters);
 * ```
 */
export async function exists(path: string): Promise<boolean> {
  return fileOperation("exists")(path);
}

// True iff `path` can be written to (i.e. some backend mount covers it).
// Listing-mount-only paths (and intermediate synthetic folders) return
// false. Used by context menus to decide whether to show Rename / Move
// to Trash / New Folder / New Note.
//
// A backend can declare finer-grained policy via `isWritablePath(subPath)`
// — netFS declares only one-segment-deep files inside a peer's shared
// folder writable, for example.
/**
 * Whether path can be written: it lies under a mount that accepts changes there.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.isWritablePath(Files.folder("documents") + "/a.txt")) //> true
 * System.print(Files.isWritablePath("/System/a.txt")) //> false
 * ```
 */
export function isWritablePath(path: string) {
  return fileOperation("isWritablePath")(path);
}

// True iff `path` is one of the locally-shared folders the user exposes
// to peers over net-fs. Shared paths are stored relative to the home folder
// (e.g. '/Shared', '/Photos'); a VFS folder path matches if it equals
// the home folder followed by one of them. Used by desktop + filer to overlay the "shared"
// glyph treatment. Sync — uses the bus property's cached value.
/**
 * Whether path is a folder this desktop shares with its neighbors on YoreNet.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.isSharedPath(Files.folder("documents"))) //> false
 * ```
 */
export function isSharedPath(path: string) {
  return fileOperation("isSharedPath")(path);
}

/**
 * The entry at path; aborts with `ENOENT: <path>` if nothing is there.
 *
 * Its fields describe the file; the bytes are `readBlob`'s and the text
 * `readText`'s.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.read(Files.folder("documents") + "/hello.txt").name) //> hello.txt
 * ```
 */
export async function read(path: string): Promise<FileEntry> {
  return fileOperation("read")(path);
}

/**
 * Writes an entry to path and returns it as stored.
 *
 * `record` gives the file's fields: its `type` ("note", "file", "folder",
 * "alias"…) and its payload (`body` for text, `target` for an alias, `mime`).
 * A file that already exists is replaced in place: it keeps its id, and the
 * old contents go into its version history. The folder must already exist.
 * Most scripts want `writeText` or `writeBlob`.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var e = Files.write(Files.folder("documents") + "/n.txt", {"type": "note", "body": "hi"})
 * System.print(e.path) //> /Home/Documents/n.txt
 * ```
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Preserve metadata extensions on record literals without imposing an index signature on callers.
export async function write<R extends FileRecord>(
  path: string,
  record: R,
  opts?: WriteOptions,
): Promise<FileEntry> {
  return fileOperation("write")(path, record, opts);
}

/**
 * Opens a file for writing piece by piece (created or emptied, or appended to), as a FileWriter.
 *
 * Each `write(bytes)` appends and persists: one file that grows, like a
 * real filesystem. `{"append": true}` resumes an existing file. Progressive
 * writes keep no version history unless `{"versioning": true}`.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var docs = Files.folder("documents")
 * var w = Files.openWrite(docs + "/log.txt")
 * w.write("one\n")
 * w.write("two\n")
 * w.close()
 * System.print(Files.readText(docs + "/log.txt").trimEnd()) //> one
 * //> two
 * ```
 */
export async function openWrite(path: string, opts: OpenWriteOpts = {}): Promise<FileWriter> {
  return fileOperation("openWrite")(path, opts);
}

/**
 * Returns null when the host confirms enough space for `bytesNeeded` more bytes;
 * otherwise explains why the write cannot safely start. Keeps capacity in
 * reserve for other files. An unavailable capacity estimate also refuses.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.storageQuotaShortfall(10)) //> null
 * ```
 */
export async function storageQuotaShortfall(bytesNeeded: number): Promise<string | null> {
  return fileOperation("storageQuotaShortfall")(bytesNeeded);
}

/** What `Files.mkdir` may set on a new folder. */
export interface MkdirOptions {
  /** The folder's own icon. */
  icon?: FileIcon;
}

/**
 * Who a write comes from, for the file's history.
 *
 * A file's history is grouped into sessions: one app's time with the file,
 * from open to close. A write joins the session named here, or the one its
 * window has open on the file; otherwise it joins a short session of its
 * own app (a script's window, or the record's `creator`) that ends after a
 * few quiet minutes.
 */
export interface WriteOptions {
  /** The session the write belongs to: a `FileSession`'s id. */
  session?: string;
  /** The window writing. A script's is supplied for it. */
  window?: Window | null;
  /** The file as the writer last read or wrote it: its entry then. A
   *  `writeById` or `patchById` of new content is refused with `ECHANGED`
   *  when another program has changed the file since. Of a window's write what
   *  it was to write is kept then, in the file's history or in a file beside it,
   *  and what the user saved in another window is no such change. A write that no
   *  window makes is refused after any change, and keeps nothing: hold on to the
   *  content until it is written. */
  base?: FileBase;
}

/** How `Files.restoreVersionById` puts a version back. */
export interface RestoreOptions extends WriteOptions {
  /** True to put it back even where what the file holds now cannot be kept as
   *  a version first. Without it such a restore fails with `ENOTKEPT`. */
  anyway?: boolean;
}

/** What tells one state of a file from another. */
export interface FileBase {
  /** When the file was last changed. */
  readonly modifiedAt?: number | undefined;
  /** How long it is. */
  readonly size?: number | undefined;
  /** Which of the files that had its place it is, where another program put a
   *  new one there while a window had it open: that one may be as long, and
   *  changed at the same time. */
  readonly generation?: number | undefined;
}

/** How `Files.patch` records a change. */
export interface PatchOptions extends WriteOptions {
  /** True when the change only stamps bookkeeping (Trash's originalPath),
   *  not new content: watchers see it as `bookkeeping`, and it is not a
   *  script's `vfs.itemChanged`. */
  bookkeeping?: boolean;
}

// `opts` carries optional folder xattrs (currently just `icon`). On
// fresh creates they're stamped into the initial record; on existing
// folders that haven't been tagged yet, the dispatcher backfills them
// so users with pre-existing DBs pick up new icon assignments. An
// already-set icon is left alone — user customizations win.
/**
 * Creates the folder at path (its parent must exist) and returns it; a folder already there is kept.
 *
 * An icon in the options is the folder's own (an app's data folder wears
 * one); a folder that already has an icon keeps it.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var docs = Files.folder("documents")
 * System.print(Files.mkdir(docs + "/Letters").type) //> folder
 * var f = Files.mkdir(docs + "/Recipes", {"icon": Files.appFolderIcon("px-book-open")})
 * System.print(f.icon.inside) //> px-book-open
 * ```
 *
 * @example
 * ```ts
 * import { appFolderIcon, folder, mkdir } from "../../sdk/system/files.ts";
 * const docs = folder("documents");
 * await mkdir(`${docs}/Letters`);
 * await mkdir(`${docs}/Recipes`, { icon: appFolderIcon("px-book-open") });
 * ```
 */
export async function mkdir(path: string, opts?: MkdirOptions): Promise<FileEntry> {
  return fileOperation("mkdir")(path, opts);
}

/**
 * Changes some of the fields of the entry at path and returns it.
 *
 * Fields left out keep their values. A content change (`body`) goes into
 * the file's version history like a write.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var e = Files.patch(Files.folder("documents") + "/hello.txt", {"body": "Hello again"})
 * System.print(Files.readText(e.path)) //> Hello again
 * ```
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Preserve metadata extensions on record literals without imposing an index signature on callers.
export async function patch<R extends FileRecord>(
  path: string,
  partial: R,
  opts?: PatchOptions,
): Promise<FileEntry> {
  return fileOperation("patch")(path, partial, opts);
}

/** How `move` and `rename` move an item. */
export interface MoveOptions {
  /** Replace the item at the new path, if there is one (for good: it does not
   *  go to the Trash). Without it the move aborts with `EEXIST`. A folder that
   *  holds something is never replaced: the move aborts with `ENOTEMPTY`. */
  overwrite?: boolean;
  /** Where the files are the computer's own and the new path is on another
   *  drive, copy the item there, and then remove it here. Without it the move
   *  aborts with `EXDEV`. */
  acrossVolumes?: boolean;
  /** Stops a move that copies the item to another drive. The move then aborts,
   *  and the item is where it was. */
  signal?: AbortSignal;
}

/** What `copy` copies, and what stops it. */
export interface CopyOptions extends ItemOptions {
  /** Stops the copy, which then aborts: nothing of the copy is left. */
  signal?: AbortSignal;
}

/** How far a copy is. */
export interface CopyProgress {
  /** The name of the file it is at. */
  readonly name: string;
  /** How many bytes are copied. */
  readonly done: number;
}

/**
 * Renames (or moves, within one volume) the item at srcPath to dstPath; returns it.
 *
 * It keeps its id, so editors holding it follow. Aborts with `EEXIST` when
 * dstPath is another item (with `overwrite` it is replaced, a folder only while
 * it is empty: `ENOTEMPTY`), and with `EXDEV` across volumes (copy, then
 * remove).
 */
export async function rename(
  srcPath: string,
  dstPath: string,
  opts?: MoveOptions,
): Promise<FileEntry> {
  return fileOperation("rename")(srcPath, dstPath, opts);
}

// Copy a file or directory from src to dst. Unlike move, copy works across
// mount boundaries — e.g. dragging a local file into /Neighbors/<peer>/Drop
// Box. Source need not be writable (read-only mounts are valid sources);
// destination must be writable.
/**
 * Copies the file or directory at srcPath to dstPath (across volumes too) and returns the copy.
 *
 * Directory copies preserve nested records and empty folders; they require a new
 * destination and a backend supporting no-overwrite directory rename. A copy that
 * fails or is stopped leaves nothing. onProgress hears of each file, and of a
 * long one several times where it is copied in pieces. A script's copy that is
 * still running when the script ends is stopped.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var docs = Files.folder("documents")
 * Files.copy(docs + "/hello.txt", docs + "/hello copy.txt")
 * System.print(Files.readText(docs + "/hello copy.txt")) //> Hello from the VFS
 * ```
 *
 * @example
 * ```ts
 * import { copy, folder } from "../../sdk/system/files.ts";
 * const docs = folder("documents");
 * const stop = new AbortController();
 * await copy(`${docs}/Photos`, `${docs}/Photos copy`, { signal: stop.signal }, ({ name, done }) => {
 *   console.log(name, done);
 * });
 * ```
 */
export async function copy(
  srcPath: string,
  dstPath: string,
  opts?: CopyOptions,
  onProgress?: (progress: CopyProgress) => void,
): Promise<FileEntry> {
  return fileOperation("copy")(srcPath, dstPath, { ...opts, onProgress });
}

/**
 * Moves the item at srcPath to dstPath within one volume; returns it.
 *
 * Same as rename. It keeps its id and its version history. An item that is
 * already at dstPath is never replaced unless `overwrite` says so, and a
 * folder only while it is empty (`ENOTEMPTY`). onProgress hears of a move that
 * copies the item to another drive, as `copy`'s does.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var docs = Files.folder("documents")
 * Files.writeText(docs + "/first.txt", "first")
 * Files.writeText(docs + "/second.txt", "second")
 * System.print(Fiber.new { Files.move(docs + "/first.txt", docs + "/second.txt") }.try() is String) //> true
 * Files.move(docs + "/first.txt", docs + "/second.txt", {"overwrite": true})
 * System.print(Files.readText(docs + "/second.txt")) //> first
 * ```
 */
export async function move(
  srcPath: string,
  dstPath: string,
  opts?: MoveOptions,
  onProgress?: (progress: CopyProgress) => void,
): Promise<FileEntry> {
  return fileOperation("move")(srcPath, dstPath, { ...opts, onProgress });
}

// Return the bytes of `path` as a Blob, regardless of how the record
// stores them. Throws ENOENT if the path doesn't resolve.
//
// A backend may own byte materialization by implementing `fs.readBlob(sub)` —
// used by synthetic *device* backends where "read" computes a value fresh
// rather than returning stored bytes. The default path
// below (record → blob/file/body) is unchanged for storage backends, none of
// which implement fs.readBlob.
/**
 * The raw bytes of the file at path, as a String of bytes, however the file stores them.
 *
 * A Wren string is a sequence of bytes, so this works for any file: a
 * picture, a song, a PDF. `bytes` walks them.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var png = Files.readBlob(Files.folder("pictures") + "/dot.png")
 * System.print(png.bytes[1]) //> 80
 * ```
 */
export async function readBlob(path: string): Promise<Blob> {
  return fileOperation("readBlob")(path);
}

/**
 * How many bytes the file at path holds, however the file stores them.
 *
 * A listing's `size` is absent for a file whose bytes are elsewhere (a
 * seeded song or game is a reference to an asset): this answers for those
 * too, without handing the bytes to the program as `readBlob` does.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.size(Files.folder("documents") + "/todo.txt")) //> 29
 * ```
 *
 * @example
 * ```ts
 * import { folder, size } from "../../sdk/system/files.ts";
 * console.log(await size(`${folder("documents")}/todo.txt`));
 * ```
 */
export async function size(path: string): Promise<number> {
  return (await readBlob(path)).size;
}

/**
 * The text of the file at path (a note, a `.txt`, a `.wren` script), decoded as UTF-8.
 *
 * For pictures, music and other binary files use `readBlob`.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var todo = Files.readText(Files.folder("documents") + "/todo.txt")
 * for (line in todo.split("\n")) System.print("- " + line)
 * //> - water the plants
 * //> - feed the cat
 * ```
 *
 * @example
 * ```ts
 * import { folder, readText } from "../../sdk/system/files.ts";
 * const todo = await readText(`${folder("documents")}/todo.txt`);
 * for (const line of todo.split("\n")) console.log(`- ${line}`);
 * ```
 */
export async function readText(path: string): Promise<string> {
  return fileOperation("readText")(path);
}

/**
 * Reads several files as text at once, in the order given: null where there
 * is no file (or it cannot be read).
 *
 * Use it to read a folder's worth of small files: the files are read
 * together (in one storage transaction where they live in Home), where a
 * readText per file pays for each lookup on its own.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var paths as List(of String) = []
 * for (e in Files.list(Files.folder("documents"))) if (e.path != null) paths.add(e.path)
 * System.print(Files.readTexts(paths).count == paths.count) //> true
 * ```
 *
 * @example
 * ```ts
 * import { folder, list, readTexts } from "../../sdk/system/files.ts";
 * const entries = await list(folder("documents"));
 * const texts = await readTexts(entries.flatMap((e) => (e.path ? [e.path] : [])));
 * console.log(texts.length === entries.length); // true
 * ```
 */
export async function readTexts(paths: readonly string[]): Promise<(string | null)[]> {
  return fileOperation("readTexts")(paths);
}

/**
 * Writes text to path as a text file and returns the file's entry.
 *
 * A file already there is replaced in place: it keeps its id, and the old
 * text goes into its version history. The folder must already exist.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var saved = Files.writeText(Files.folder("documents") + "/log.txt", "ran")
 * System.print(saved.path) //> /Home/Documents/log.txt
 * ```
 *
 * @example
 * ```ts
 * import { folder, writeText } from "../../sdk/system/files.ts";
 * const saved = await writeText(`${folder("documents")}/log.txt`, "ran");
 * console.log(saved.path); // …/Documents/log.txt
 * ```
 */
export async function writeText(
  path: string,
  text: string,
  opts?: WriteOptions,
): Promise<FileEntry> {
  return fileOperation("writeText")(path, text, opts);
}

/**
 * Writes raw bytes to path as a file and returns its entry; the kind is guessed from the extension.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var e = Files.writeBlob(Files.folder("documents") + "/b.bin", "\x00\x01")
 * System.print(e.size) //> 2
 * ```
 */
export async function writeBlob(
  path: string,
  bytes: Uint8Array,
  opts?: WriteOptions,
): Promise<FileEntry> {
  return fileOperation("writeBlob")(path, bytes, opts);
}

/**
 * The named alternate stream of the file at path (a Mac resource fork is "rsrc"), or null.
 */
export async function readFork(path: string, name: string) {
  return fileOperation("readFork")(path, name);
}

// Return a URL usable as src= for a media element / iframe / img.
// File-backed records return their static path verbatim (cheap, no
// memory cost); blob- and body-backed records return a managed
// object URL whose lifetime is bounded by URL_TTL_MS. Callers
// don't need to revoke — re-call readURL() to keep the URL alive.
/**
 * A URL for the file at path that a picture or player can load, valid for a few minutes.
 *
 * Call it again to keep it alive. A web page or an SVG at such a URL has an
 * origin of its own: its scripts cannot reach the desktop.
 */
export async function readURL(path: string) {
  return fileOperation("readURL")(path);
}

/**
 * Deletes the item at path for good, with its version history. Moving it to the Trash is kinder: `moveToTrash`.
 */
export async function remove(path: string, item?: ItemOptions) {
  return fileOperation("remove")(path, item);
}

/**
 * The entry with id (it survives renames and moves), or null if it is gone.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var e = Files.stat(Files.folder("documents") + "/hello.txt")
 * System.print(Files.statById(e.id).path) //> /Home/Documents/hello.txt
 * ```
 */
export async function statById(id: string): Promise<FileEntry | null> {
  return fileOperation("statById")(id);
}

/** The entry with id; aborts with `ENOENT` if it is gone. */
export async function readById(id: string): Promise<FileEntry> {
  return fileOperation("readById")(id);
}

/** Replaces the entry with id (wherever it now is) with record; returns it. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Preserve metadata extensions on record literals without imposing an index signature on callers.
export async function writeById<R extends FileRecord>(
  id: string,
  record: R,
  opts?: WriteOptions,
): Promise<FileEntry> {
  return fileOperation("writeById")(id, record, opts);
}

/** Changes some fields of the entry with id; returns it. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Preserve metadata extensions on record literals without imposing an index signature on callers.
export async function patchById<R extends FileRecord>(
  id: string,
  partial: R,
  opts?: WriteOptions,
): Promise<FileEntry> {
  return fileOperation("patchById")(id, partial, opts);
}

/** A new name, a new parent folder, or both. */
export interface RenameOptions {
  name?: string;
  parentId?: string | null;
  /** Replace the item that has the new name, if there is one (for good).
   *  Without it the rename aborts with `EEXIST`. A folder that holds something
   *  is never replaced: the rename aborts with `ENOTEMPTY`. */
  overwrite?: boolean;
  /** Where the files are the computer's own and the new folder is on another
   *  drive, copy the item there, and then remove it here. Without it the rename
   *  aborts with `EXDEV`. */
  acrossVolumes?: boolean;
}

/** Which item an operation on a path is for. */
export interface ItemOptions {
  /** The id of the item that has to be at the path. Another one that is there
   *  by now is left alone, and the operation aborts with `EBUSY`. (To delete a
   *  symbolic link and no other one to the same place: its entry's `linkId`.) */
  id?: string;
}

/** Deletes the entry with id for good. Nothing happens if it is already gone. */
export async function removeById(id: string) {
  return fileOperation("removeById")(id);
}

// Rename or move within the same backend by id. `name` (and optionally
// `parentId`) override the existing values. Id stays the same.
/**
 * Renames the entry with id, or moves it into the folder with parentId; returns it.
 *
 * Aborts with `EEXIST` when another item there has that name; with `overwrite`
 * it is replaced, a folder only while it is empty (`ENOTEMPTY`).
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var e = Files.stat(Files.folder("documents") + "/hello.txt")
 * System.print(Files.renameById(e.id, {"name": "hi.txt"}).path) //> /Home/Documents/hi.txt
 * ```
 */
export async function renameById(
  id: string,
  { name, parentId, overwrite, acrossVolumes }: RenameOptions = {},
): Promise<FileEntry> {
  return fileOperation("renameById")(id, { name, parentId, overwrite, acrossVolumes });
}

/** The saved versions of the file with id, newest first (see `listVersions`). */
export async function listVersionsById(id: string): Promise<VersionListRow[]> {
  return fileOperation("listVersionsById")(id);
}

/**
 * The saved versions of the file at path, newest first.
 *
 * A burst of changes keeps one version: the file as it was before the
 * burst. A new burst starts after a few quiet minutes, or when another app
 * or script takes over. Opening and closing the file in an app, renaming
 * or moving it, restoring a version and `checkpoint` always keep one.
 * Recent versions are all kept; older ones thin out to one an hour, then
 * one a day. Named versions (a `label`) are kept for good.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var docs = Files.folder("documents")
 * Files.writeText(docs + "/v.txt", "one")
 * Files.checkpoint(docs + "/v.txt")
 * Files.writeText(docs + "/v.txt", "two")
 * System.print(Files.listVersions(docs + "/v.txt").count) //> 1
 * ```
 */
export async function listVersions(path: string): Promise<VersionListRow[]> {
  return fileOperation("listVersions")(path);
}

/** One saved version of the file with id, with the record as it was; null if there is none. */
export async function readVersionById(id: string, vid: number): Promise<VersionRow | null> {
  return fileOperation("readVersionById")(id, vid);
}

// Restore a version's content onto the live record (the pre-restore
// state is captured as a new version first, so this is undoable).
/**
 * Puts a saved version back as the file's contents; returns the file.
 *
 * The contents it replaces are saved as a version first, so a restore can
 * be undone.
 */
export async function restoreVersionById(
  id: string,
  vid: number,
  opts?: RestoreOptions,
): Promise<FileEntry> {
  return fileOperation("restoreVersionById")(id, vid, opts);
}

/** Forgets one saved version of the file with id. */
export async function deleteVersionById(id: string, vid: number) {
  return fileOperation("deleteVersionById")(id, vid);
}

/** What `Files.checkpoint` keeps. */
export interface CheckpointOptions {
  /** A name for the version ("Sent to Ada"). A named version is never thinned out. */
  label?: string;
}

/**
 * Keeps the file with id as it is now as a version (see `checkpoint`); null for a file that keeps no history.
 */
export async function checkpointById(
  id: string,
  opts?: CheckpointOptions,
): Promise<VersionListRow | null> {
  return fileOperation("checkpointById")(id, opts);
}

/**
 * Keeps the file at path as it is now as a version, and returns it; null for a file that keeps no history.
 *
 * Call it at a moment worth coming back to: a milestone, a hand-off, just
 * before something risky. A label names the version, and a named version is
 * kept for good. When the file's current contents are already a version,
 * that one is returned (and named, if it has no name yet).
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var v = Files.checkpoint(Files.folder("documents") + "/hello.txt", {"label": "First draft"})
 * System.print(v.label) //> First draft
 * ```
 */
export async function checkpoint(
  path: string,
  opts?: CheckpointOptions,
): Promise<VersionListRow | null> {
  return fileOperation("checkpoint")(path, opts);
}

/** Names the version vid of the file with id (an empty label removes the name); returns it. */
export async function labelVersionById(
  id: string,
  vid: number,
  label: string,
): Promise<VersionListRow> {
  return fileOperation("labelVersionById")(id, vid, label);
}

/**
 * Names a saved version of the file at path, like labelling a floppy; returns it.
 *
 * A named version is kept for good: thinning and the space limit leave it
 * alone, and only deleting it removes it. An empty label removes the name,
 * and the version is thinned like any other again.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var docs = Files.folder("documents")
 * var v = Files.checkpoint(docs + "/hello.txt")
 * System.print(Files.labelVersion(docs + "/hello.txt", v.vid, "Before the rewrite").label)
 * //> Before the rewrite
 * ```
 */
export async function labelVersion(path: string, vid: number, label: string) {
  return fileOperation("labelVersion")(path, vid, label);
}

/** The sessions on the file with id, newest first (see `listSessions`). */
export async function listSessionsById(id: string): Promise<SessionInfo[]> {
  return fileOperation("listSessionsById")(id);
}

/**
 * The sessions on the file at path, newest first: which app had it open, when, and how often it changed it.
 *
 * Each version names the session whose work it is (`session`), so a history
 * can read "Text · Monday", "Script · Monday", "Wrench · Tuesday".
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var docs = Files.folder("documents")
 * var s = Files.beginSession(docs + "/hello.txt")
 * s.end()
 * System.print(Files.listSessions(docs + "/hello.txt")[0].sid == s.id) //> true
 * ```
 */
export async function listSessions(path: string): Promise<SessionInfo[]> {
  return fileOperation("listSessions")(path);
}

/** How `Files.beginSession` opens a session. */
export interface SessionOptions {
  /** The app working on the file (default: the window's app, or "script"). */
  app?: string;
  /** The window the file is open in: its writes join the session. A script's is supplied for it. */
  window?: Window | null;
  /** Who is taking part (default: this user). */
  participants?: SessionParticipant[];
}

/** Opens a session on the file with id (see `beginSession`). */
export async function beginSessionById(id: string, opts?: SessionOptions): Promise<FileSession> {
  return fileOperation("beginSessionById")(id, opts);
}

/**
 * Opens a session on the file at path: the program's work on it is grouped in the file's history until the session ends.
 *
 * The file as it is now is kept as the session's start, and as it is when
 * the session ends as its close, so "back to where this session started"
 * always exists. Writes join the session when they name it
 * (`{"session": s.id}`) or come from its window. Document windows open one
 * for you. A session left open when the page goes away is ended at its
 * last write.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var docs = Files.folder("documents")
 * var s = Files.beginSession(docs + "/hello.txt")
 * Files.writeText(docs + "/hello.txt", "Hello, session", {"session": s.id})
 * s.end()
 * System.print(Files.listSessions(docs + "/hello.txt")[0].writes) //> 1
 * ```
 */
export async function beginSession(path: string, opts?: SessionOptions): Promise<FileSession> {
  return fileOperation("beginSession")(path, opts);
}

// ── Named folders ────────────────────────────────────────────────────

/** A folder known by its meaning: the user's own folders and the desktop's shared places. */
export type FolderName =
  | "home"
  | "documents"
  | "desktop"
  | "downloads"
  | "music"
  | "movies"
  | "pictures"
  | "games"
  | "trash"
  | "shared"
  | "site"
  | "sync";

/**
 * The path of a named folder on this computer's filesystem.
 *
 * Ask for a folder by what it is for instead of writing its path: on the
 * desktop `documents` is the home folder's Documents, but a standalone app keeps its
 * documents somewhere else. A filesystem with no such folder (Neighbors'
 * `shared` outside the desktop) fails with `ENOTSUP`.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var path = Files.folder("documents") + "/hello.txt"
 * Files.writeText(path, "Hello")
 * System.print(Files.readText(path)) //> Hello
 * ```
 *
 * @example
 * ```ts
 * import { folder, writeText } from "../../sdk/system/files.ts";
 * await writeText(`${folder("documents")}/hello.txt`, "Hello");
 * ```
 */
export function folder(name: FolderName): string {
  return fileOperation("folder")(name);
}

/**
 * The folder where the app or service `id` keeps its own data.
 *
 * Settings files, caches, a game's saves: what belongs to the program
 * rather than to the user's documents. `id` is the app's id from its
 * manifest (`stickies`, `mail`); one that is empty or not a single path
 * segment fails with `EINVAL`. The folder may not exist yet: create it with
 * `mkdir` before writing into it.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.appDataFolder("stickies")) //> /Home/Library/stickies
 * ```
 *
 * @example
 * ```ts
 * import { appDataFolder, mkdir } from "../../sdk/system/files.ts";
 * await mkdir(appDataFolder("stickies"));
 * ```
 */
export function appDataFolder(id: string): string {
  return fileOperation("appDataFolder")(id);
}

// Path lookup for a held id. Returns the full path (with mount prefix)
// or null if the id is gone.
/** The path of the entry with id now, or null if it is gone. */
export async function pathFor(id: string): Promise<string | null> {
  return fileOperation("pathFor")(id);
}

// ── Aliases ──────────────────────────────────────────────────────────

/**
 * Creates an alias at path that opens target; returns it.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var desktop = Files.folder("desktop")
 * Files.mkAlias(desktop + "/Notes", Files.folder("documents"))
 * System.print(Files.resolveAlias(desktop + "/Notes").path) //> /Home/Documents
 * ```
 *
 * `extra` adds fields to the alias's record, such as its own icon:
 * `Files.mkAlias(path, target, {"icon": {"base": "px-star"}})`.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Preserve metadata extensions on record literals without imposing an index signature on callers.
export async function mkAlias<R extends FileRecord>(
  path: string,
  target: string,
  extra?: R,
): Promise<FileEntry> {
  return fileOperation("mkAlias")(path, target, extra);
}

// Walk an alias chain. Returns the final non-alias entry, or null if
// any link in the chain is missing.
/**
 * The entry an alias at path finally leads to (path's own entry if it is no alias), or null if a link is missing.
 *
 * @wren-int limit
 */
export async function resolveAlias(path: string, limit = 8): Promise<FileEntry | null> {
  return fileOperation("resolveAlias")(path, limit);
}

// ── Trash ────────────────────────────────────────────────────────────
// Trashing preserves the original path inside the trash entry so restore
// works. Naming in the Trash (folder("trash")) uses the original basename;
// if a collision occurs we suffix " (N)".

/**
 * base, or base with " (2)", " (3)"… before its extension: the first name not taken in the folder parent.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.uniqueName(Files.folder("documents"), "hello.txt")) //> hello (2).txt
 * ```
 */
export async function uniqueName(parent: string, base: string): Promise<string> {
  return fileOperation("uniqueName")(parent, base);
}

/**
 * Moves the item at path to the Trash and returns its path there.
 *
 * `restoreFromTrash` puts it back where it was.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var t = Files.moveToTrash(Files.folder("documents") + "/todo.txt")
 * System.print(t) //> /Home/Trash/todo.txt
 * ```
 *
 * @example
 * ```ts
 * import { folder, moveToTrash, restoreFromTrash } from "../../sdk/system/files.ts";
 * const inTrash = await moveToTrash(`${folder("documents")}/todo.txt`);
 * await restoreFromTrash(inTrash); // back where it was
 * ```
 */
export async function moveToTrash(path: string, item?: ItemOptions): Promise<string> {
  return fileOperation("moveToTrash")(path, undefined, item);
}

/** Moves an item out of the Trash to where it was (beside it, if that name is taken); returns its path. */
export async function restoreFromTrash(trashPath: string): Promise<string> {
  return fileOperation("restoreFromTrash")(trashPath);
}

/** Deletes everything in the Trash for good. */
export async function emptyTrash(): Promise<void> {
  return fileOperation("emptyTrash")();
}

// Shorthand for the composited "folder containing app X" icon spec.
// Exported so each app can stamp its own data folder on launch via
// mkdir(path, { icon: appFolderIcon('px-X') }) — see /Home/Library and
// /Home/Documents subfolders owned by Mail, Calendar, Cards, Stickies,
// and the document apps. The seed below stays out of per-app layout.
/**
 * A folder icon with glyph inside it: how an app marks the folder it keeps its files in.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var icon = Files.appFolderIcon("px-mail")
 * System.print([icon.base, icon.inside]) //> [px-folder, px-mail]
 * ```
 */
export function appFolderIcon(inside: string): FileIcon {
  return { base: "px-folder", inside };
}

export type { AppVfs } from "./files/internal/vfs-instance.ts";
