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
 * Paths are absolute and start with `/`, like `/Home/Documents/notes.txt`.
 * You can read anywhere, but you can only change files under `/Home` (and
 * one level into a neighbor's shared folder, `/Neighbors/<peer>/<shared>/…`);
 * everything else is read-only. Every call waits for the filesystem, so the
 * script pauses until the file is read or written. A call that fails aborts
 * the fiber with a message such as `ENOENT: /Home/Documents/missing.txt`;
 * run it in its own fiber to catch it.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var path = "/Home/Documents/hello.txt"
 * if (Files.exists(path)) System.print(Files.readText(path)) //> Hello from the VFS
 * var fiber = Fiber.new { Files.readText("/Home/Documents/missing.txt") }
 * fiber.try()
 * System.print(fiber.error) //> ENOENT: /Home/Documents/missing.txt
 * ```
 *
 * @example
 * ```ts
 * import { exists, readText, writeText } from "../../sdk/system/files.ts";
 * const path = "/Home/Documents/hello.txt";
 * if (await exists(path)) console.log(await readText(path));
 * try {
 *   await readText("/Home/Documents/missing.txt");
 * } catch (error) {
 *   console.log(String(error)); // ENOENT: /Home/Documents/missing.txt
 * }
 * await writeText(path, "Hello from the VFS");
 * ```
 *
 * @wren-service
 */

import { appsByCategory } from "./apps.ts";
import { setDevHook } from "../platform/dev-hooks.ts";
import { onPageHide } from "../platform/lifecycle.ts";
import * as vfsApi from "./files.ts";
import { YoreError } from "../std/errors.ts";
import {
  userFS,
  type SessionInfo,
  type SessionParticipant,
  type VersionListRow,
  type VersionRow,
  type WriteCtx,
} from "./files/internal/user-fs.ts";
import type { Window } from "../gui/toolkit.ts";
import { setFileSource } from "../gui/internal/file-source.ts";
import { currentIdentity } from "./identity.ts";
import { staticFs } from "./files/internal/static-fs.ts";
import { netFS } from "./neighbors.ts";
import {
  appEntries,
  wpEntry,
  saverEntry,
  type FileEntry,
  type FileIcon,
  type FileRecord,
} from "./files/internal/entries.ts";
import { getSharedPathsSync } from "./neighbors/identity.ts";
import { addChangeListener, notifyChange } from "./files/internal/changes.ts";
import { withVfsIcon } from "./files/internal/icons.ts";
import { isUserReadOnly as userReadOnly } from "./files/internal/user-write-policy.ts";
import {
  createWriter,
  liveWriteSize,
  recordParts,
  partsByteLength,
  coalesceBlob,
  storedPartsPayload,
  type OpenWriteOpts,
  type FileWriter,
} from "./files/internal/open-write.ts";
export type { OpenWriteOpts, FileWriter } from "./files/internal/open-write.ts";
import { MOUNTS, type Mount, type Xattrs } from "./files/internal/mount-table.ts";

// ── Types ────────────────────────────────────────────────────────────

// The value types the Files API hands out. Re-exported here so they stay
// this module's (and, in Wren, this module's classes) once their files move
// under internal/ (tree-reorg plan § 0).
export type { FileEntry, FileIcon, FileRecord } from "./files/internal/entries.ts";
export type {
  SessionInfo,
  SessionParticipant,
  UserRecord,
  VersionListRow,
  VersionRow,
} from "./files/internal/user-fs.ts";

/** One change under a watched folder, as `Files.watch` reports it. */
export interface FileChange {
  /** The path that changed. */
  readonly path: string;
  /** How: "remove", "move", "mount", "unmount"; absent for a write. */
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

// Bivariance hack: listeners annotated with narrower change shapes at their
// own call sites must stay assignable.
type VfsListener = { fire(change: FileChange): unknown }["fire"];

// Synthesize a stable id for read-only entries that aren't backed by
// IDB. These ids don't persist anywhere — they're computed once per
// listing call so apps that expect every entry to have an `id` can
// trust the field exists, while still routing id-keyed ops only to
// backend-served entries (via the 'listing:' prefix guard).
function listingId(path: string | null | undefined) {
  return "listing:" + path;
}

// ── Mount table ──────────────────────────────────────────────────────

// Each mount can declare folder xattrs for its synthetic mount-point
// row and any backend record that doesn't carry the xattr itself.
//   - For staticFs backends, xattrs live inside the staticFs config so
//     the backend can stamp them on its synthesized folder entries; the
//     dispatcher reads them back via fs.xattrsFor(sub).
//   - For other backends (userFS, netFS) the mount entry carries a
//     direct `xattrs` map keyed by mount-relative sub-path. The
//     dispatcher overlays these onto records that don't already declare
//     the same fields — never overrides an existing xattr.
const FIXED_MOUNTS: Mount[] = [
  // ── /Home — the single user home. Everything under /Home is userFS
  //     (IDB). The seeded music/movie library lives here too — see
  //     system-defaults' seedMusic / seedMovies for the boot-time write.
  //     The root inode itself doesn't carry an icon in IDB; the xattrs
  //     overlay below supplies it.
  {
    path: "/Home",
    fs: userFS,
    xattrs: {
      "/": { icon: "px-home" },
    },
  },

  // ── /Apps — apps split by `category` (defaults to `kind`).
  // One read-only backend covers the whole subtree; categories are
  // folders inside it. To group an app, set `category` in the registry
  // — see CATEGORY_PATHS in vfs/entries.js for the full list.
  {
    path: "/Apps",
    fs: staticFs({
      mountPath: "/Apps",
      subtree: {
        "/": () => appsByCategory("app").flatMap(appEntries),
        "/Accessories": () => appsByCategory("accessories").flatMap(appEntries),
        "/Reference": () => appsByCategory("reference").flatMap(appEntries),
        "/Personal": () => appsByCategory("personal").flatMap(appEntries),
        "/System": () => appsByCategory("system").flatMap(appEntries),
        "/Games": () => appsByCategory("game").flatMap(appEntries),
        "/Games/Beta": () => appsByCategory("game-beta").flatMap(appEntries),
        "/Legacy": () => appsByCategory("legacy").flatMap(appEntries),
        "/Internet": () => appsByCategory("internet").flatMap(appEntries),
        "/Media": () => appsByCategory("media").flatMap(appEntries),
        "/Studio": () => appsByCategory("studio").flatMap(appEntries),
        "/Work": () => appsByCategory("desk").flatMap(appEntries),
      },
      xattrs: {
        "/": { icon: "px-blocks" },
        "/Games": { icon: "px-gamepad" },
        "/Games/Beta": { icon: "px-bug" },
        "/Legacy": { icon: "px-save" },
        "/Internet": { icon: "px-cloud" },
        "/Media": { icon: "px-image" },
        "/Accessories": { icon: "px-toolcase" },
        "/Reference": { icon: "px-library" },
        "/Personal": { icon: "px-avatar-square" },
        "/System": { icon: "px-cpu" },
        "/Studio": { icon: "px-easel" },
        "/Work": { icon: "px-briefcase" },
      },
    }),
  },

  // ── /System — wallpapers/savers/settings. Same single-backend pattern
  //     as /Apps. No '/' subtree key — /System itself is just the folder
  //     index, populated by the xattrs '/' entry.
  {
    path: "/System",
    fs: staticFs({
      mountPath: "/System",
      subtree: {
        "/Apps": () => appsByCategory("service").flatMap(appEntries),
        "/Toys": () => appsByCategory("wallpaper").map(wpEntry),
        "/Savers": () => appsByCategory("saver").map(saverEntry),
        "/Settings": () => appsByCategory("setting").flatMap(appEntries),
      },
      xattrs: {
        "/": { icon: "px-toolcase" },
        "/Apps": { icon: "px-cpu" },
        "/Settings": { icon: "px-settings-cog" },
      },
    }),
  },

  // ── /Neighbors — remote peers' filesystems via P2P (sdk/system/neighbors/internal/). The
  //     backend's policy makes every shared folder (per the peer's own
  //     sharedPaths config, default `/Shared`) writable at one segment
  //     deep — i.e. you can drop a file into `/Neighbors/<peer>/Shared/`
  //     but you can't create subfolders or overwrite. Everything else
  //     under /Neighbors is read-only.
  {
    path: "/Neighbors",
    fs: netFS,
    xattrs: {
      "/": { icon: "px-building-community" },
    },
  },
];
MOUNTS.push(...FIXED_MOUNTS);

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
  path = normalize(path);
  const i = MOUNTS.findIndex((m) => m.path === path && m.removable);
  if (i < 0) {
    throw new YoreError(`Not an ejectable mount: ${path}`, "EINVAL");
  }
  MOUNTS.splice(i, 1);
  notifyChange(path, { kind: "unmount" });
}

/**
 * Whether path is a removable volume Eject would unmount (a mounted disc).
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.isEjectable("/Home")) //> false
 * ```
 */
export function isEjectable(path: string) {
  if (typeof path !== "string") return false;
  const p = normalize(path);
  return MOUNTS.some((m) => m.path === p && m.removable);
}

// Xattrs for the synthesized root listing (`/`) — which has no mount of
// its own, just the four mount-point rows under it.
const ROOT_XATTRS = { icon: { base: "px-computer" } };

// Folder xattrs for `sub` on `mount`. Checks the mount entry's direct
// xattrs map first, then falls back to the backend's own xattrsFor() —
// staticFs exposes one because it owns its subtree configuration.
function mountXattrs(mount: Mount, sub: string) {
  if (mount.xattrs?.[sub]) return mount.xattrs[sub];
  if (typeof mount.fs.xattrsFor === "function") return mount.fs.xattrsFor(sub);
  return null;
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
 * for (m in Files.listMounts()) if (m.path == "/Home") System.print(m.writable) //> yes
 * ```
 */
export function listMounts(): MountInfo[] {
  return MOUNTS.map((m) => {
    const backend = m.fs.name || "(backend)";
    if (m.fs.readOnly) return { path: m.path, backend, writable: "no" };
    if (typeof m.fs.isWritablePath === "function")
      return { path: m.path, backend, writable: "partial" };
    return { path: m.path, backend, writable: "yes" };
  });
}

// ── Watching ─────────────────────────────────────────────────────────
// Callers watch a path prefix; mutations under it call the listener. Used by
// desktop icons (/Home/Desktop), Filer windows (the current folder), the
// Trash glyph (/Home/Trash), scripts, etc. The listener table is
// internal/changes.ts.

/** Makes a FileWatch: assigned by its static block (the constructor is private). */
let vfsWatch: (stop: () => void, signal?: AbortSignal) => FileWatch;

/** A watch `Files.watch` started: cancel it to stop hearing changes. */
export class FileWatch {
  #stop: (() => void) | null;

  static {
    vfsWatch = (stop, signal) => new FileWatch(stop, signal);
  }

  private constructor(stop: () => void, signal?: AbortSignal) {
    this.#stop = stop;
    if (signal?.aborted) this.cancel();
    else signal?.addEventListener("abort", () => this.cancel(), { once: true });
  }

  /** Whether it still reports changes. */
  get active(): boolean {
    return this.#stop !== null;
  }

  /** Stops it for good. */
  cancel(): void {
    const stop = this.#stop;
    this.#stop = null;
    stop?.();
  }
}

/** A watch's options. */
export interface WatchOptions {
  /** Ends the watch when aborted (a script's run supplies its own). */
  signal?: AbortSignal;
}

/**
 * Calls fn with each change to anything under prefix, until the watch is cancelled.
 *
 * A change is reported after it is stored, including changes made in the
 * desktop's other tabs. The watch ends by itself when the script does.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var w = Files.watch("/Home/Documents") {|c| System.print("changed " + c.path) }
 * Files.writeText("/Home/Documents/w.txt", "hi")
 * w.cancel()
 * System.print(w.active) //> false
 * ```
 *
 * @example
 * ```ts
 * import { watch } from "../../sdk/system/files.ts";
 * const lifetime = new AbortController(); // abort it when your app quits
 * watch("/Home/Documents", (change) => console.log("changed", change.path), {
 *   signal: lifetime.signal,
 * });
 * ```
 *
 * @wren-callback fn cancel
 */
export function watch(prefix: string, fn: VfsListener, options: WatchOptions = {}): FileWatch {
  return vfsWatch(addChangeListener(prefix, fn), options.signal);
}

// True when every field named in `partial` already holds an equivalent
// value in `existing`. Used by patch/patchById to skip no-op writes
// (and the watcher tick they'd trigger) — e.g. a textarea blur firing
// flushSave with the same body it was loaded with. Comparison is
// JSON-equality for primitives + plain objects; Blobs and other
// non-serializable values fall back to strict identity, which is the
// right answer for our records (binary payloads live behind `blob:`
// inode refs that are themselves identity-comparable).
function isNoOpPatch(existing: Record<string, unknown>, partial: Record<string, unknown>) {
  if (!existing || !partial) return false;
  for (const k of Object.keys(partial)) {
    const a = existing[k],
      b = partial[k];
    if (a === b) continue;
    if (a == null || b == null) return false;
    if (typeof a !== "object" || typeof b !== "object") return false;
    try {
      if (JSON.stringify(a) !== JSON.stringify(b)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

// ── Path helpers ─────────────────────────────────────────────────────

function normalize(path: string) {
  if (!path) return "/";
  if (path === "/") return "/";
  return path.replace(/\/+$/, "") || "/";
}

function dirname(path: string) {
  if (path === "/") return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function basename(path: string) {
  if (path === "/") return "";
  return path.slice(path.lastIndexOf("/") + 1);
}

// Backend mount that owns `path` (path is at-or-below the mount).
// Iteration-order-first wins, so MOUNTS is arranged outer-to-inner
// (currently no two mounts overlap).
function backendFor(path: string) {
  for (const m of MOUNTS) {
    if (path === m.path || path.startsWith(m.path + "/")) return m;
  }
  return null;
}

// Mounts whose path starts with `prefix` but isn't `prefix` itself. Used
// to derive synthetic subfolders.
function mountsUnder(path: string) {
  const prefix = path === "/" ? "/" : path + "/";
  const out: Mount[] = [];
  for (const m of MOUNTS) {
    if (m.path === path) continue;
    if (m.path.startsWith(prefix)) out.push(m);
  }
  return out;
}

function derivedFolders(path: string) {
  const prefix = path === "/" ? "/" : path + "/";
  const seen = new Map<string, FileEntry>();
  for (const m of mountsUnder(path)) {
    const firstSeg = m.path.slice(prefix.length).split("/")[0];
    if (!seen.has(firstSeg)) {
      const full = prefix + firstSeg;
      // The synthesized row represents the child mount's root from the
      // parent's perspective — its xattrs come from that mount.
      seen.set(
        firstSeg,
        withVfsIcon({
          type: "folder",
          name: firstSeg,
          path: full,
          ...mountXattrs(m, "/"),
        }),
      );
    }
  }
  return [...seen.values()];
}

function mergeDerived(path: string, ownChildren: FileEntry[]) {
  const subs = derivedFolders(path);
  if (subs.length === 0) return ownChildren;
  const names = new Set(ownChildren.map((e) => e.name));
  return [...ownChildren, ...subs.filter((s) => !names.has(s.name))];
}

function erofs(op: string, path: string): never {
  throw new YoreError(`Cannot ${op} ${path} (read-only mount)`, "EROFS");
}

// Resolve a path to its writable backend, or throw EROFS. The shared
// gate for write/mkdir/patch/remove/move — short-circuits before we hit
// the backend so error reporting is uniform.
function writableBackend(op: string, path: string) {
  const backend = backendFor(path);
  if (!backend) erofs(op, path);
  const sub = subPathFor(backend, path);
  if (typeof backend.fs.isWritablePath === "function" && !backend.fs.isWritablePath(sub)) {
    erofs(op, path);
  }
  return backend;
}

// Re-shape userFS sub-path records into full-path VFS entries. Backend
// records already carry their persistent `id`; read-only-mount entries
// get a synthesized id stamped onto them in their respective mount
// list fns. The dispatcher never invents ids.
//
// `writable` is stamped per entry: true by default for backend-owned
// records, false for read-only-mount records. A backend may declare
// finer-grained policy by implementing `isWritablePath(subPath)` —
// netFS uses this to mark one-segment-deep files inside any peer's
// shared folder (e.g. `/Neighbors/<peer>/Shared/foo.txt`) as writable
// while everything else under `/Neighbors` is read-only.
function reshape(backend: Mount, records: Array<object | null>) {
  if (!Array.isArray(records)) return records;
  const checker =
    backend.fs && typeof backend.fs.isWritablePath === "function"
      ? backend.fs.isWritablePath
      : null;
  return records.map((r0) => {
    // Backend records always carry a sub-path (the null in list()'s
    // element type is a legacy-backend concession, never seen here).
    const r = r0 as FileEntry & { path: string };
    const sub = r.path;
    const writable = checker ? !!checker(sub) : true;
    const fullPath = backend.path + (r.path === "/" ? "" : r.path);
    // Mount-level xattrs overlay backend-stored folders (e.g. /Home
    // root inode has no icon in IDB) — apply only fields the record
    // didn't already declare so a user-customized xattr wins.
    const overlay = r.type === "folder" ? mountXattrs(backend, sub) : null;
    const fill = overlay ? overlayMissing(r, overlay) : null;
    // A byte-backed record reports its size even when its writer did not
    // stamp one: the stored bytes are not part of the public entry.
    const parts = typeof r.size === "number" ? [] : recordParts(r);
    return withVfsIcon({
      ...r,
      ...(parts.length ? { size: partsByteLength(parts) } : {}),
      path: fullPath,
      parent: r.parent != null ? backend.path + (r.parent === "/" ? "" : r.parent) : undefined,
      writable,
      ...fill,
    });
  });
}

// Return only the keys of `overlay` that `r` doesn't already declare —
// i.e. the xattrs we should fill in from the mount-level config without
// stomping anything the backend record already stamped.
function overlayMissing(r: FileEntry, overlay: Xattrs) {
  let out: Xattrs | null = null;
  for (const k of Object.keys(overlay)) {
    if (r[k] != null) continue;
    if (!out) out = {};
    out[k] = overlay[k];
  }
  return out;
}

// Synthetic / staticFs entries never carry a persistent id — stamp one.
// They're read-only by definition; set writable:false unless an upstream
// caller already provided it.
function withListingId(e: FileEntry) {
  if (!e) return e;
  const next = e.id ? e : { ...e, id: listingId(e.path) };
  return next.writable === undefined ? { ...next, writable: false } : next;
}

function subPathFor(backend: Mount, path: string) {
  const sub = path.slice(backend.path.length);
  return sub === "" ? "/" : sub;
}

// ── Public API: read ─────────────────────────────────────────────────

/**
 * The files and folders in the folder at path, as FileEntry values.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * for (e in Files.list("/Home/Documents")) System.print(e.name)
 * //> hello.txt
 * //> todo.txt
 * ```
 *
 * @example
 * ```ts
 * import { list } from "../../sdk/system/files.ts";
 * for (const entry of await list("/Home/Documents")) {
 *   console.log(entry.type === "folder" ? `${entry.name}/` : entry.name);
 * }
 * ```
 */
export async function list(path: string): Promise<FileEntry[]> {
  path = normalize(path);
  const backend = backendFor(path);
  if (backend) {
    const sub = subPathFor(backend, path);
    const items = reshape(backend, await backend.fs.list(sub));
    return mergeDerived(path, items).map(withListingId);
  }
  // No backend → treat path as an intermediate folder synthesized
  // from sub-mount prefixes.
  return derivedFolders(path).map(withListingId);
}

/**
 * The entry at path, or null if nothing is there.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var e = Files.stat("/Home/Documents/hello.txt")
 * System.print(e.type) //> note
 * System.print(Files.stat("/Home/nowhere")) //> null
 * ```
 *
 * @example
 * ```ts
 * import { stat } from "../../sdk/system/files.ts";
 * const entry = await stat("/Home/Documents/hello.txt");
 * console.log(entry?.type ?? "missing"); // "note"
 * ```
 */
export async function stat(path: string): Promise<FileEntry | null> {
  path = normalize(path);
  if (path === "/") {
    return {
      id: listingId("/"),
      type: "folder",
      name: "",
      path: "/",
      writable: false,
      ...ROOT_XATTRS,
    };
  }
  const backend = backendFor(path);
  if (backend) {
    const sub = subPathFor(backend, path);
    const rec = await backend.fs.stat(sub);
    if (rec) {
      const entry = reshape(backend, [rec])[0];
      const live = liveWriteSize(path);
      if (live != null && entry.type !== "folder") return { ...entry, size: live };
      return entry;
    }
  }
  // An intermediate folder synthesized from mounts beneath it. None of
  // our current mounts have intermediate paths above their root, so this
  // is mostly defensive — but if we ever add a nested layout we still
  // want a stable result.
  if (mountsUnder(path).length > 0) {
    return withListingId({
      type: "folder",
      name: basename(path),
      path,
    });
  }
  return null;
}

// Filer/Desktop consult this user-facing policy before mutations. The VFS
// mount policy below still owns actual backend writability.
/**
 * Whether Filer treats path as read-only for the user (system folders under /Home such as the Trash itself).
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.isUserReadOnly("/Home/Documents/a.txt")) //> false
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
 * System.print(Files.exists("/Home/Documents")) //> true
 * ```
 *
 * @example
 * ```ts
 * import { exists, mkdir } from "../../sdk/system/files.ts";
 * const letters = "/Home/Documents/Letters";
 * if (!(await exists(letters))) await mkdir(letters);
 * ```
 */
export async function exists(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null)) !== null;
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
 * System.print(Files.isWritablePath("/Home/Documents/a.txt")) //> true
 * System.print(Files.isWritablePath("/System/a.txt")) //> false
 * ```
 */
export function isWritablePath(path: string) {
  const p = normalize(path);
  const backend = backendFor(p);
  if (!backend) return false;
  if (typeof backend.fs.isWritablePath === "function") {
    return !!backend.fs.isWritablePath(subPathFor(backend, p));
  }
  return true;
}

// True iff `path` is one of the locally-shared folders the user exposes
// to peers over net-fs. Shared paths are stored as /Home-relative strings
// (e.g. '/Shared', '/Photos'); a VFS folder path matches if it equals
// '/Home<shared>'. Used by desktop + filer to overlay the "shared"
// glyph treatment. Sync — uses the bus property's cached value.
/**
 * Whether path is a folder this desktop shares with its neighbors on YoreNet.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.isSharedPath("/Home/Documents")) //> false
 * ```
 */
export function isSharedPath(path: string) {
  if (!path) return false;
  const p = normalize(path);
  for (const rel of getSharedPathsSync()) {
    if (p === "/Home" + rel) return true;
  }
  return false;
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
 * System.print(Files.read("/Home/Documents/hello.txt").name) //> hello.txt
 * ```
 */
export async function read(path: string): Promise<FileEntry> {
  const s = await stat(path);
  if (!s) throw new Error("ENOENT: " + path);
  return s;
}

// ── Public API: write ────────────────────────────────────────────────

// The `body:` field is the INLINE text payload (see user-fs.ts) and is only
// ever decoded as a string (bodyToBlob below). A caller that passes binary
// there — `{ body: new Blob([bytes]) }` / an ArrayBuffer / a TypedArray —
// used to have it silently stored and then read back as an EMPTY file, with no
// error anywhere (it cost an afternoon on the #708 e2e: a guest ran a 0-byte
// binary as a no-op shell script and "succeeded"). Redirect the common binary
// shapes to the `blob:` field (what the caller meant); reject anything else
// loudly rather than storing an empty file.
function normalizeWriteRecord(record: object): object {
  const r = record as { body?: unknown; blob?: unknown };
  if (r.body == null || typeof r.body === "string") return record;
  const { body, ...rest } = r;
  if (body instanceof Blob) return { ...rest, blob: body };
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return { ...rest, blob: new Blob([body as BlobPart]) };
  }
  throw new TypeError(
    `vfs.write: \`body\` must be a string — pass binary data via the \`blob:\` field (got ${
      (body as { constructor?: { name?: string } })?.constructor?.name || typeof body
    })`,
  );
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
 * var e = Files.write("/Home/Documents/n.txt", {"type": "note", "body": "hi"})
 * System.print(e.path) //> /Home/Documents/n.txt
 * ```
 */
export async function write<R extends FileRecord>(
  path: string,
  record: R,
  opts?: WriteOptions,
): Promise<FileEntry> {
  path = normalize(path);
  let payload = normalizeWriteRecord(record);
  // A whole-file `blob` write replaces any append-built `blobs` parts —
  // omit the key so the put doesn't keep a stale array.
  const r = payload as { blob?: unknown; blobs?: unknown };
  if (r.blob instanceof Blob && !Array.isArray(r.blobs)) {
    const { blobs: _drop, ...rest } = r as { blobs?: unknown; [k: string]: unknown };
    payload = rest;
  }
  const backend = writableBackend("write", path);
  const sub = subPathFor(backend, path);
  const result = await backend.fs.write!(sub, payload, writeCtx(opts));
  const entry = reshape(backend, [result])[0];
  notifyChange(path, { id: entry.id });
  return entry;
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
 * var w = Files.openWrite("/Home/Documents/log.txt")
 * w.write("one\n")
 * w.write("two\n")
 * w.close()
 * System.print(Files.readText("/Home/Documents/log.txt").trimEnd()) //> one
 * //> two
 * ```
 */
export async function openWrite(path: string, opts: OpenWriteOpts = {}): Promise<FileWriter> {
  path = normalize(path);
  writableBackend("openWrite", path); // EROFS check up front
  const mime = opts.mime;
  return createWriter(
    path,
    {
      async load() {
        const rec = await stat(path);
        if (!rec || rec.type === "folder") return null;
        const parts = recordParts(rec);
        return { parts, mime: typeof rec.mime === "string" ? rec.mime : undefined };
      },
      async save(parts, meta) {
        const parent = dirname(path);
        if (parent !== "/" && !(await stat(parent))) {
          throw new Error("ENOENT: parent not found: " + parent);
        }
        const rec: Record<string, unknown> = {
          type: "file",
          ...storedPartsPayload(parts),
          mime: meta.mime || mime || "application/octet-stream",
          size: meta.size,
          origName: basename(path),
          versioning: meta.versioning,
        };
        await write(path, rec);
      },
    },
    opts,
  );
}

// Keep this much headroom under the browser's storage quota — IDB stores
// carry per-record overhead, and filling the quota to the byte would break
// every other app's writes.
const QUOTA_HEADROOM = 256 * 1024 * 1024;

/** Quota guard for multi-GB downloads. Returns null when it fits (or when
 *  the estimate API is unavailable), else a human-readable reason. */
/**
 * null when bytesNeeded more bytes fit in the browser's storage, else why they do not.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.storageQuotaShortfall(10)) //> null
 * ```
 */
export async function storageQuotaShortfall(bytesNeeded: number): Promise<string | null> {
  try {
    const est = await navigator.storage?.estimate?.();
    if (!est?.quota) return null;
    const available = est.quota - (est.usage ?? 0) - QUOTA_HEADROOM;
    if (bytesNeeded <= available) return null;
    const gb = (n: number) => (n / (1024 * 1024 * 1024)).toFixed(1);
    return (
      `Not enough browser storage: need ${gb(bytesNeeded)} GB but only ` +
      `${gb(Math.max(0, available))} GB is available. Free up space and try again.`
    );
  } catch {
    return null;
  }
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
 * System.print(Files.mkdir("/Home/Documents/Letters").type) //> folder
 * var f = Files.mkdir("/Home/Documents/Recipes", {"icon": Files.appFolderIcon("px-book-open")})
 * System.print(f.icon.inside) //> px-book-open
 * ```
 *
 * @example
 * ```ts
 * import { appFolderIcon, mkdir } from "../../sdk/system/files.ts";
 * await mkdir("/Home/Documents/Letters");
 * await mkdir("/Home/Documents/Recipes", { icon: appFolderIcon("px-book-open") });
 * ```
 */
export async function mkdir(path: string, opts?: MkdirOptions): Promise<FileEntry> {
  path = normalize(path);
  const backend = writableBackend("mkdir", path);
  const sub = subPathFor(backend, path);
  let result = await backend.fs.mkdir!(sub, opts);
  // Mount-root icon comes from mount xattrs (e.g. /Home → px-home). Don't
  // backfill a caller icon onto sub "/" — mkdirp loops over "/Home/…" used
  // to do that, and the old userFS.write("/") path minted a phantom
  // empty-named child under ROOT (blank Filer row / Home>Home tree).
  if (opts?.icon && sub !== "/" && !(result as FileEntry | null)?.icon) {
    result = await backend.fs.patch!(sub, { icon: opts.icon });
  }
  const entry = reshape(backend, [result])[0];
  notifyChange(path, { id: entry.id });
  return entry;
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
 * var e = Files.patch("/Home/Documents/hello.txt", {"body": "Hello again"})
 * System.print(Files.readText(e.path)) //> Hello again
 * ```
 */
export async function patch<R extends FileRecord>(
  path: string,
  partial: R,
  opts?: PatchOptions,
): Promise<FileEntry> {
  path = normalize(path);
  const backend = writableBackend("patch", path);
  const sub = subPathFor(backend, path);
  // Skip the write + watcher tick when every patched field already
  // matches. Avoids spurious dir-watch fires from callers that flush
  // on focus loss / lifecycle events even when nothing changed.
  if (backend.fs.read) {
    try {
      const existing = await backend.fs.read(sub);
      if (
        existing &&
        isNoOpPatch(existing as Record<string, unknown>, partial as Record<string, unknown>)
      ) {
        return reshape(backend, [existing])[0];
      }
    } catch {
      /* fall through to the write */
    }
  }
  const result = await backend.fs.patch!(sub, partial, writeCtx(opts));
  const entry = reshape(backend, [result])[0];
  notifyChange(path, { id: entry.id, ...(opts?.bookkeeping ? { bookkeeping: true } : {}) });
  return entry;
}

/**
 * Renames (or moves, within one volume) the item at srcPath to dstPath; returns it.
 *
 * It keeps its id, so editors holding it follow. Aborts with `EXDEV`
 * across volumes (copy, then remove).
 */
export async function rename(srcPath: string, dstPath: string): Promise<FileEntry> {
  return move(srcPath, dstPath);
}

// Copy a single file from src to dst. Unlike move, copy works across
// mount boundaries — e.g. dragging a local file into /Neighbors/<peer>/Drop
// Box. Source need not be writable (read-only mounts are valid sources);
// destination must be writable.
/**
 * Copies the file at srcPath to dstPath (across volumes too) and returns the copy.
 *
 * Folders cannot be copied yet (`EISDIR`).
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * Files.copy("/Home/Documents/hello.txt", "/Home/Documents/hello copy.txt")
 * System.print(Files.readText("/Home/Documents/hello copy.txt")) //> Hello from the VFS
 * ```
 */
export async function copy(srcPath: string, dstPath: string): Promise<FileEntry> {
  srcPath = normalize(srcPath);
  dstPath = normalize(dstPath);
  const rec = await stat(srcPath);
  if (!rec) {
    throw new YoreError(`No such file: ${srcPath}`, "ENOENT");
  }
  if (rec.type === "folder") {
    // Folder copy would require recursion. Not in scope yet.
    throw new YoreError("Cannot copy folders", "EISDIR");
  }
  // Strip dispatcher-stamped + inode-specific fields. Keep the actual
  // payload (body, type, creator, icon, etc.).
  const payload = { ...rec };
  for (const k of ["id", "path", "parent", "parentId", "writable", "modifiedAt", "name"]) {
    delete payload[k];
  }
  // Backends that materialize bytes on demand (mounted ISOs, host
  // folders) carry no blob/body/file on the record — fetch the bytes so
  // the copy actually has content.
  if (
    !(payload.blob instanceof Blob) &&
    !Array.isArray(payload.blobs) &&
    payload.body == null &&
    !payload.file
  ) {
    payload.blob = await readBlob(srcPath);
  }
  return write(dstPath, payload);
}

/**
 * Moves the item at srcPath to dstPath within one volume; returns it.
 *
 * Same as rename. It keeps its id and its version history.
 */
export async function move(srcPath: string, dstPath: string): Promise<FileEntry> {
  srcPath = normalize(srcPath);
  dstPath = normalize(dstPath);
  const srcBackend = writableBackend("move from", srcPath);
  const dstBackend = writableBackend("move to", dstPath);
  if (srcBackend !== dstBackend) {
    // Cross-mount move would require copying the payload across backends.
    // Callers that want copy semantics catch the coded EXDEV and fall
    // back to copy() (see drop-action.js); failing loud here is better
    // than silently doing the wrong thing.
    throw new YoreError(`Cross-mount move not supported (${srcPath} → ${dstPath})`, "EXDEV");
  }
  const srcSub = subPathFor(srcBackend, srcPath);
  const dstSub = subPathFor(dstBackend, dstPath);
  const result = await srcBackend.fs.move!(srcSub, dstSub);
  const entry = reshape(dstBackend, [result])[0];
  // Enriched move event so editor apps can follow the file. id is the
  // *same* inode on both sides (the whole point of the inode model);
  // fromId/toId are aliases for legacy bandaid handlers.
  const moveEvt = {
    kind: "move",
    from: srcPath,
    to: dstPath,
    id: entry.id,
    fromId: entry.id,
    toId: entry.id,
  };
  notifyChange(srcPath, moveEvt);
  notifyChange(dstPath, moveEvt);
  return entry;
}

// ── Storage-agnostic content read ────────────────────────────────────
// Records back their bytes in different ways depending on history and
// kind: static-asset (`file:` field, fetched from the dev server),
// IDB-blob (`blob:` field, set by OS drag-import), or inline (`body:`
// field — text for notes, base64 data URL for paint images).
//
// readBlob() / readURL() let callers stay storage-agnostic — Amp doesn't
// care whether a song came from /music/foo.mid or got dropped in as an
// mp3. The dispatch is centralized here so apps never reach into
// record fields directly.

function bodyToBlob(record: FileEntry) {
  const body = record.body || "";
  if (typeof body !== "string") return new Blob([]);
  if (body.startsWith("data:")) {
    // Parse "data:<mime>[;base64],<payload>" — base64 path covers
    // images (Paint stores PNG as data URL); plain payload covers
    // anything else we choose to inline later.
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
  // Plain-text body (notes) — pick the record's mime if it carries one,
  // otherwise default to text/plain.
  return new Blob([body], { type: record.mime || "text/plain" });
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
 * var png = Files.readBlob("/Home/Pictures/dot.png")
 * System.print(png.bytes[1]) //> 80
 * ```
 */
export async function readBlob(path: string): Promise<Blob> {
  path = normalize(path);
  const backend = backendFor(path);
  if (backend && typeof backend.fs.readBlob === "function") {
    return backend.fs.readBlob(subPathFor(backend, path));
  }
  const rec = await read(path);
  const parts = recordParts(rec);
  if (parts.length) {
    return coalesceBlob(parts, typeof rec.mime === "string" ? rec.mime : undefined);
  }
  if (rec.blob instanceof Blob) return rec.blob;
  if (rec.file) {
    const res = await fetch(rec.file);
    if (!res.ok) throw new Error("fetch " + rec.file + " → HTTP " + res.status);
    return res.blob();
  }
  return bodyToBlob(rec);
}

/**
 * The text of the file at path (a note, a `.txt`, a `.wren` script), decoded as UTF-8.
 *
 * For pictures, music and other binary files use `readBlob`.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var todo = Files.readText("/Home/Documents/todo.txt")
 * for (line in todo.split("\n")) System.print("- " + line)
 * //> - water the plants
 * //> - feed the cat
 * ```
 *
 * @example
 * ```ts
 * import { readText } from "../../sdk/system/files.ts";
 * const todo = await readText("/Home/Documents/todo.txt");
 * for (const line of todo.split("\n")) console.log(`- ${line}`);
 * ```
 */
export async function readText(path: string): Promise<string> {
  return (await readBlob(path)).text();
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
 * var saved = Files.writeText("/Home/Documents/log.txt", "ran")
 * System.print(saved.path) //> /Home/Documents/log.txt
 * ```
 *
 * @example
 * ```ts
 * import { writeText } from "../../sdk/system/files.ts";
 * const saved = await writeText("/Home/Documents/log.txt", "ran");
 * console.log(saved.path); // "/Home/Documents/log.txt"
 * ```
 */
export async function writeText(
  path: string,
  text: string,
  opts?: WriteOptions,
): Promise<FileEntry> {
  return write(path, { type: "txt", creator: "script", body: text }, opts);
}

/**
 * Writes raw bytes to path as a file and returns its entry; the kind is guessed from the extension.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var e = Files.writeBlob("/Home/Documents/b.bin", "\x00\x01")
 * System.print(e.size) //> 2
 * ```
 */
export async function writeBlob(
  path: string,
  bytes: Uint8Array,
  opts?: WriteOptions,
): Promise<FileEntry> {
  const mime = mimeForPath(path);
  return write(
    path,
    {
      type: "file",
      creator: "script",
      blob: new Blob([bytes.slice()], { type: mime }),
      mime,
      size: bytes.byteLength,
    },
    opts,
  );
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  mid: "audio/midi",
  midi: "audio/midi",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
  txt: "text/plain",
};

function mimeForPath(path: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  return (ext && MIME_BY_EXT[ext]) || "application/octet-stream";
}

// Read a named alternate stream from a record's `forks` bag (see the
// header of user-fs.js — e.g. the classic Mac resource fork at
// forks.rsrc). Returns the Blob, or null when the record has no such
// fork. Generic: the VFS knows only "named byte streams"; what a given
// fork name means is a VFS plugin's business (sdk/system/files/internal/plugins.js).
/**
 * The named alternate stream of the file at path (a Mac resource fork is "rsrc"), or null.
 */
export async function readFork(path: string, name: string) {
  const rec = await stat(normalize(path));
  const forks = rec?.forks as Record<string, unknown> | undefined;
  const fork = forks?.[name];
  return fork instanceof Blob ? fork : null;
}

// Cache of live object URLs we've minted for blob-backed records, so
// repeated readURL(path) calls reuse the same URL until it's revoked.
// Keyed by record id (which survives renames). The TTL keeps memory
// from drifting upward when callers forget to revoke — 5 minutes is
// long enough for a song to play through and short enough that no
// reasonable workflow holds an URL longer.
const URL_TTL_MS = 5 * 60 * 1000;
const liveUrls = new Map<string, { url: string; timer: ReturnType<typeof setTimeout> | null }>(); // id → { url, timer }

function scheduleRevoke(id: string) {
  const entry = liveUrls.get(id);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    URL.revokeObjectURL(entry.url);
    liveUrls.delete(id);
  }, URL_TTL_MS);
}

// Return a URL usable as src= for a media element / iframe / img.
// File-backed records return their static path verbatim (cheap, no
// memory cost); blob- and body-backed records return a managed
// object URL whose lifetime is bounded by URL_TTL_MS. Callers
// don't need to revoke — re-call readURL() to keep the URL alive.
/**
 * A URL for the file at path that a picture or player can load, valid for a few minutes.
 *
 * Call it again to keep it alive.
 */
export async function readURL(path: string) {
  path = normalize(path);
  const rec = await read(path);
  if (rec.file) return rec.file;
  // Backends that own byte materialization (devices, mounted ISO
  // images) have no blob/body/file on the record — mint the object URL
  // from their readBlob().
  const backend = backendFor(path);
  if (backend && typeof backend.fs.readBlob === "function") {
    const id = rec.id || path;
    const cachedDev = liveUrls.get(id);
    if (cachedDev) {
      scheduleRevoke(id);
      return cachedDev.url;
    }
    const url = URL.createObjectURL(await readBlob(path));
    liveUrls.set(id, { url, timer: null });
    scheduleRevoke(id);
    return url;
  }
  // Inline data URLs (Paint) are themselves a valid src — return as-is.
  if (typeof rec.body === "string" && rec.body.startsWith("data:")) return rec.body;
  const id = rec.id || path;
  const cached = liveUrls.get(id);
  if (cached) {
    scheduleRevoke(id);
    return cached.url;
  }
  const parts = recordParts(rec);
  const blob = parts.length
    ? coalesceBlob(parts, typeof rec.mime === "string" ? rec.mime : undefined)
    : rec.blob instanceof Blob
      ? rec.blob
      : bodyToBlob(rec);
  const url = URL.createObjectURL(blob);
  liveUrls.set(id, { url, timer: null });
  scheduleRevoke(id);
  return url;
}

/**
 * Deletes the item at path for good, with its version history. Moving it to the Trash is kinder: `moveToTrash`.
 */
export async function remove(path: string) {
  path = normalize(path);
  const backend = writableBackend("remove", path);
  const sub = subPathFor(backend, path);
  // Capture id before delete so subscribers can identify the gone record.
  const rec = (await backend.fs.stat(sub)) as FileEntry | null;
  const id = rec?.id;
  await backend.fs.remove!(sub);
  notifyChange(path, { kind: "remove", id });
}

// ── Id-keyed facade ──────────────────────────────────────────────────
// Routes id-keyed ops to the right backend. userFS (mounted at /Home)
// is the only writable backend; netFS owns its prefix via ownsId.
// `listing:`-prefixed ids belong to the read-only staticFs backends
// (/Apps, /System) and are not valid for write operations — those
// throw EROFS-equivalent.
//
// pathFor(id) returns the current full path (mount prefix + sub-path)
// for an id, or null if the id is gone.

function isListingId(id: string) {
  return typeof id === "string" && id.startsWith("listing:");
}

// Find the backend that owns an id. Backends with an `ownsId(id)` method
// (e.g. netFS — ids prefixed `netfs:`) get first pick; a single backend
// without `ownsId` (userFS, whose ids are bare UUIDs) is the fallback.
function backendForId(id: string) {
  if (isListingId(id)) return null;
  for (const m of MOUNTS) {
    if (!m.fs) continue;
    if (typeof m.fs.ownsId === "function" && m.fs.ownsId(id)) return m;
  }
  for (const m of MOUNTS) {
    if (!m.fs) continue;
    if (typeof m.fs.ownsId !== "function") return m;
  }
  return null;
}

/**
 * The entry with id (it survives renames and moves), or null if it is gone.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var e = Files.stat("/Home/Documents/hello.txt")
 * System.print(Files.statById(e.id).path) //> /Home/Documents/hello.txt
 * ```
 */
export async function statById(id: string): Promise<FileEntry | null> {
  if (isListingId(id)) {
    const path = id.slice("listing:".length);
    return stat(path);
  }
  const backend = backendForId(id);
  if (!backend) return null;
  const rec = await backend.fs.statById!(id);
  return rec ? reshape(backend, [rec])[0] : null;
}

/** The entry with id; aborts with `ENOENT` if it is gone. */
export async function readById(id: string): Promise<FileEntry> {
  const r = await statById(id);
  if (!r) throw new Error("ENOENT: id " + id);
  return r;
}

/** Replaces the entry with id (wherever it now is) with record; returns it. */
export async function writeById<R extends FileRecord>(
  id: string,
  record: R,
  opts?: WriteOptions,
): Promise<FileEntry> {
  if (isListingId(id)) erofs("writeById", id);
  const backend = backendForId(id);
  if (!backend) throw new Error("ENOENT: id " + id);
  const result = await backend.fs.writeById!(id, record, writeCtx(opts));
  const entry = reshape(backend, [result])[0];
  notifyChange(entry.path, { id });
  return entry;
}

/** Changes some fields of the entry with id; returns it. */
export async function patchById<R extends FileRecord>(
  id: string,
  partial: R,
  opts?: WriteOptions,
): Promise<FileEntry> {
  if (isListingId(id)) erofs("patchById", id);
  const backend = backendForId(id);
  if (!backend) throw new Error("ENOENT: id " + id);
  // Skip the write + watcher tick when every patched field already
  // matches. Saves an IDB transaction and (more importantly) keeps
  // subscribers from re-running on no-op flushes — e.g. textarea
  // blur firing a save with the same body it loaded with.
  if (backend.fs.readById) {
    try {
      const existing = await backend.fs.readById(id);
      if (
        existing &&
        isNoOpPatch(existing as Record<string, unknown>, partial as Record<string, unknown>)
      ) {
        return reshape(backend, [existing])[0];
      }
    } catch {
      /* fall through to the write */
    }
  }
  const result = await backend.fs.patchById!(id, partial, writeCtx(opts));
  const entry = reshape(backend, [result])[0];
  notifyChange(entry.path, { id });
  return entry;
}

/** A new name, a new parent folder, or both. */
export interface RenameOptions {
  name?: string;
  parentId?: string | null;
}

/** Deletes the entry with id for good. Nothing happens if it is already gone. */
export async function removeById(id: string) {
  if (isListingId(id)) erofs("removeById", id);
  const backend = backendForId(id);
  if (!backend) return;
  // Capture path before delete so subscribers know what's gone.
  const rec = (await backend.fs.statById!(id)) as FileEntry | null;
  if (!rec) return;
  const path = backend.path + (rec.path === "/" ? "" : rec.path);
  await backend.fs.removeById!(id);
  notifyChange(path, { kind: "remove", id });
}

// Rename or move within the same backend by id. `name` (and optionally
// `parentId`) override the existing values. Id stays the same.
/**
 * Renames the entry with id, or moves it into the folder with parentId; returns it.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var e = Files.stat("/Home/Documents/hello.txt")
 * System.print(Files.renameById(e.id, {"name": "hi.txt"}).path) //> /Home/Documents/hi.txt
 * ```
 */
export async function renameById(
  id: string,
  { name, parentId }: RenameOptions = {},
): Promise<FileEntry> {
  if (isListingId(id)) erofs("renameById", id);
  const backend = backendForId(id);
  if (!backend) throw new Error("ENOENT: id " + id);
  const before = (await backend.fs.statById!(id)) as FileEntry | null;
  if (!before) throw new Error("ENOENT: id " + id);
  const beforePath = backend.path + (before.path === "/" ? "" : before.path);
  const after = await backend.fs.renameById!(id, { name, parentId });
  const entry = reshape(backend, [after])[0];
  const moveEvt = {
    kind: "move",
    from: beforePath,
    to: entry.path,
    id,
    fromId: id,
    toId: id,
  };
  notifyChange(beforePath, moveEvt);
  notifyChange(entry.path, moveEvt);
  return entry;
}

// ── Version history ──────────────────────────────────────────────────
// Backed by the userFS `versions` + `sessions` stores (see
// sdk/system/files/internal/user-fs.ts header). Backends opt in by
// implementing the *ById version/session methods; everything else reports
// an empty history. Capture is automatic inside the backend's write paths
// (one version per burst of writes — versions-policy.ts); these entry
// points read, name, restore and delete what is there, and mark the
// explicit moments (`checkpoint`, sessions opening and closing).

// The sessions each window has open, by file id — how a write that names
// only its window finds its session. Outlives any one app on purpose: it
// is the files service's own table.
const windowSessions = new WeakMap<Window, Map<string, string>>();
const liveSessions = new Set<FileSession>();
let pageHideHooked = false;

function writeCtx(opts?: WriteOptions): WriteCtx | undefined {
  if (!opts) return undefined;
  const win = opts.window;
  const table = win ? windowSessions.get(win) : undefined;
  const source = win?.app?.() ?? undefined;
  return {
    session: opts.session ?? null,
    ...(table ? { sessionFor: (id: string) => table.get(id) } : {}),
    ...(source ? { source } : {}),
  };
}

// A version's metadata changed (a name, a checkpoint, a session boundary):
// views of the file's history refresh; the file itself did not change.
async function notifyHistory(id: string) {
  const path = await pathFor(id).catch(() => null);
  if (path) notifyChange(path, { id, bookkeeping: true });
}

function sessionBackend(id: string) {
  if (isListingId(id)) return null;
  const backend = backendForId(id);
  return backend && typeof backend.fs.beginSessionById === "function" ? backend : null;
}

/** The saved versions of the file with id, newest first (see `listVersions`). */
export async function listVersionsById(id: string): Promise<VersionListRow[]> {
  if (isListingId(id)) return [];
  const backend = backendForId(id);
  if (!backend || typeof backend.fs.listVersionsById !== "function") return [];
  return backend.fs.listVersionsById(id);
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
 * Files.writeText("/Home/Documents/v.txt", "one")
 * Files.checkpoint("/Home/Documents/v.txt")
 * Files.writeText("/Home/Documents/v.txt", "two")
 * System.print(Files.listVersions("/Home/Documents/v.txt").count) //> 1
 * ```
 */
export async function listVersions(path: string): Promise<VersionListRow[]> {
  const s = await stat(normalize(path));
  if (!s) throw new Error("ENOENT: " + path);
  return listVersionsById(s.id as string);
}

/** One saved version of the file with id, with the record as it was; null if there is none. */
export async function readVersionById(id: string, vid: number): Promise<VersionRow | null> {
  if (isListingId(id)) return null;
  const backend = backendForId(id);
  if (!backend || typeof backend.fs.readVersionById !== "function") return null;
  return backend.fs.readVersionById(id, vid);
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
  opts?: WriteOptions,
): Promise<FileEntry> {
  if (isListingId(id)) erofs("restoreVersion", id);
  const backend = backendForId(id);
  if (!backend || typeof backend.fs.restoreVersionById !== "function") {
    throw new Error("ENOENT: id " + id);
  }
  const result = await backend.fs.restoreVersionById(id, vid, writeCtx(opts));
  const entry = reshape(backend, [result])[0];
  notifyChange(entry.path, { id });
  return entry;
}

/** Forgets one saved version of the file with id. */
export async function deleteVersionById(id: string, vid: number) {
  if (isListingId(id)) erofs("deleteVersion", id);
  const backend = backendForId(id);
  if (!backend || typeof backend.fs.deleteVersionById !== "function") return;
  await backend.fs.deleteVersionById(id, vid);
  await notifyHistory(id);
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
  if (isListingId(id)) return null;
  const backend = backendForId(id);
  if (!backend || typeof backend.fs.checkpointById !== "function") return null;
  const row = await backend.fs.checkpointById(id, opts?.label ?? null);
  await notifyHistory(id);
  return row;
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
 * var v = Files.checkpoint("/Home/Documents/hello.txt", {"label": "First draft"})
 * System.print(v.label) //> First draft
 * ```
 */
export async function checkpoint(
  path: string,
  opts?: CheckpointOptions,
): Promise<VersionListRow | null> {
  const s = await stat(normalize(path));
  if (!s) throw new Error("ENOENT: " + path);
  return checkpointById(s.id as string, opts);
}

/** Names the version vid of the file with id (an empty label removes the name); returns it. */
export async function labelVersionById(
  id: string,
  vid: number,
  label: string,
): Promise<VersionListRow> {
  if (isListingId(id)) erofs("labelVersion", id);
  const backend = backendForId(id);
  if (!backend || typeof backend.fs.labelVersionById !== "function") {
    throw new Error("ENOENT: version " + vid + " of id " + id);
  }
  const row = await backend.fs.labelVersionById(id, vid, label);
  await notifyHistory(id);
  return row;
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
 * var v = Files.checkpoint("/Home/Documents/hello.txt")
 * System.print(Files.labelVersion("/Home/Documents/hello.txt", v.vid, "Before the rewrite").label)
 * //> Before the rewrite
 * ```
 */
export async function labelVersion(path: string, vid: number, label: string) {
  const s = await stat(normalize(path));
  if (!s) throw new Error("ENOENT: " + path);
  return labelVersionById(s.id as string, vid, label);
}

/** The sessions on the file with id, newest first (see `listSessions`). */
export async function listSessionsById(id: string): Promise<SessionInfo[]> {
  const backend = sessionBackend(id);
  if (!backend) return [];
  return backend.fs.listSessionsById!(id);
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
 * var s = Files.beginSession("/Home/Documents/hello.txt")
 * s.end()
 * System.print(Files.listSessions("/Home/Documents/hello.txt")[0].sid == s.id) //> true
 * ```
 */
export async function listSessions(path: string): Promise<SessionInfo[]> {
  const s = await stat(normalize(path));
  if (!s) throw new Error("ENOENT: " + path);
  return listSessionsById(s.id as string);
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

let makeFileSession: (id: string, fileId: string, owner: Window | null) => FileSession;

/**
 * A session a program opened on a file with `Files.beginSession`: its writes are grouped in the file's history until `end`.
 */
export class FileSession {
  static {
    makeFileSession = (id, fileId, owner) => new FileSession(id, fileId, owner);
  }

  /** The session's id: pass it as a write's `session` option. */
  readonly id: string;
  /** The id of the file it is on. */
  readonly fileId: string;
  #window: Window | null;
  #ended = false;

  private constructor(id: string, fileId: string, owner: Window | null) {
    this.id = id;
    this.fileId = fileId;
    this.#window = owner;
  }

  /** True until the session ends. */
  get open(): boolean {
    return !this.#ended;
  }

  /** Keeps the file as it is now as a version of this session, optionally named. */
  async checkpoint(opts?: CheckpointOptions): Promise<VersionListRow | null> {
    return checkpointById(this.fileId, opts);
  }

  /** Records more people taking part (someone joined a shared session). */
  async addParticipants(people: SessionParticipant[]): Promise<void> {
    if (this.#ended) return;
    await sessionBackend(this.fileId)?.fs.addSessionParticipants?.(this.id, people);
  }

  /** Ends the session: the file's state now is kept as its close. Ending twice does nothing. */
  async end(): Promise<void> {
    if (this.#ended) return;
    this.#ended = true;
    liveSessions.delete(this);
    const table = this.#window ? windowSessions.get(this.#window) : undefined;
    if (table?.get(this.fileId) === this.id) table.delete(this.fileId);
    await sessionBackend(this.fileId)?.fs.endSession?.(this.id);
    await notifyHistory(this.fileId);
  }
}

/** Opens a session on the file with id (see `beginSession`). */
export async function beginSessionById(id: string, opts?: SessionOptions): Promise<FileSession> {
  const backend = sessionBackend(id);
  if (!backend) throw new YoreError(`No history for ${id}`, "ENOTSUP");
  const win = opts?.window ?? null;
  const app = opts?.app ?? win?.app?.() ?? "script";
  const me = currentIdentity();
  const participants =
    opts?.participants ?? (me ? [{ name: me.screenName || "You", pubkey: me.pubkey }] : []);
  const info = await backend.fs.beginSessionById!(id, { app, participants });
  const session = makeFileSession(info.sid, id, win);
  if (win) {
    let table = windowSessions.get(win);
    if (!table) windowSessions.set(win, (table = new Map()));
    table.set(id, info.sid);
  }
  liveSessions.add(session);
  hookPageHide();
  await notifyHistory(id);
  return session;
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
 * var s = Files.beginSession("/Home/Documents/hello.txt")
 * Files.writeText("/Home/Documents/hello.txt", "Hello, session", {"session": s.id})
 * s.end()
 * System.print(Files.listSessions("/Home/Documents/hello.txt")[0].writes) //> 1
 * ```
 */
export async function beginSession(path: string, opts?: SessionOptions): Promise<FileSession> {
  const s = await stat(normalize(path));
  if (!s) throw new Error("ENOENT: " + path);
  return beginSessionById(s.id as string, opts);
}

// The page going away ends its open sessions (best effort: a transaction
// started in pagehide may not finish; the next boot's sweep ends any that
// did not, at their last write).
function hookPageHide() {
  if (pageHideHooked) return;
  pageHideHooked = true;
  onPageHide(() => {
    // end() deletes from the set; deleting visited entries is safe mid-iteration.
    for (const s of liveSessions) void s.end();
  });
}

// Path lookup for a held id. Returns the full path (with mount prefix)
// or null if the id is gone.
/** The path of the entry with id now, or null if it is gone. */
export async function pathFor(id: string): Promise<string | null> {
  if (isListingId(id)) return id.slice("listing:".length);
  const backend = backendForId(id);
  if (!backend) return null;
  const sub = await backend.fs.pathFor!(id);
  if (sub == null) return null;
  return backend.path + (sub === "/" ? "" : sub);
}

// ── Aliases ──────────────────────────────────────────────────────────

/**
 * Creates an alias at path that opens target; returns it.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * Files.mkAlias("/Home/Desktop/Notes", "/Home/Documents")
 * System.print(Files.resolveAlias("/Home/Desktop/Notes").path) //> /Home/Documents
 * ```
 *
 * `extra` adds fields to the alias's record, such as its own icon:
 * `Files.mkAlias(path, target, {"icon": {"base": "px-star"}})`.
 */
export async function mkAlias<R extends FileRecord>(
  path: string,
  target: string,
  extra?: R,
): Promise<FileEntry> {
  path = normalize(path);
  if (!backendFor(path)) erofs("create alias at", path);
  return write(path, { ...extra, type: "alias", target });
}

// Walk an alias chain. Returns the final non-alias entry, or null if
// any link in the chain is missing.
/**
 * The entry an alias at path finally leads to (path's own entry if it is no alias), or null if a link is missing.
 *
 * @wren-int limit
 */
export async function resolveAlias(path: string, limit = 8): Promise<FileEntry | null> {
  let cur = await stat(path);
  while (cur && cur.type === "alias" && limit-- > 0) {
    cur = await stat(cur.target as string);
  }
  return cur;
}

// ── Trash ────────────────────────────────────────────────────────────
// Trashing preserves the original path inside the trash entry so restore
// works. Naming under /Home/Trash uses the original basename; if a
// collision occurs we suffix " (N)".

/** The Trash folder's path. */
export const TRASH = "/Home/Trash";

/**
 * base, or base with " (2)", " (3)"… before its extension: the first name not taken in the folder parent.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * System.print(Files.uniqueName("/Home/Documents", "hello.txt")) //> hello (2).txt
 * ```
 */
export async function uniqueName(parent: string, base: string): Promise<string> {
  let candidate = base;
  let n = 1;
  while (await stat(parent + "/" + candidate)) {
    n++;
    candidate = base.includes(".") ? base.replace(/(\.[^.]+)$/, ` (${n})$1`) : base + ` (${n})`;
  }
  return candidate;
}

/**
 * Moves the item at path to the Trash and returns its path there.
 *
 * `restoreFromTrash` puts it back where it was.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * var t = Files.moveToTrash("/Home/Documents/todo.txt")
 * System.print(t) //> /Home/Trash/todo.txt
 * ```
 *
 * @example
 * ```ts
 * import { moveToTrash, restoreFromTrash } from "../../sdk/system/files.ts";
 * const inTrash = await moveToTrash("/Home/Documents/todo.txt");
 * await restoreFromTrash(inTrash); // back where it was
 * ```
 */
export async function moveToTrash(path: string): Promise<string> {
  path = normalize(path);
  const rec = await read(path);
  const base = basename(path);
  const name = await uniqueName(TRASH, base);
  const dst = TRASH + "/" + name;
  // For aliases, resolve the target's icon once at trash-time and bake
  // it into the trash record. Filer's renderer doesn't follow aliases
  // at display time (the desktop does); without this, trashed aliases
  // render as the generic mini-window glyph instead of their proper
  // icon. We also drop the desktop {x, y} since they're meaningless
  // inside the trash listing.
  let icon = rec.icon;
  if (!icon && rec.type === "alias" && rec.target) {
    try {
      const target = await stat(rec.target);
      icon = target?.icon || null;
    } catch {
      /* keep null */
    }
  }
  // Trash is just a move under the hood, so route through move() —
  // gets us the kind:'move' subscribe event with the file's stable
  // id for free. Patch the icon (computed above) + originalPath after
  // the move lands. x/y are harmless on the trash record (Filer
  // ignores them in flow layout) so we don't bother stripping them.
  await move(path, dst);
  await patch(dst, { icon, originalPath: path }, { bookkeeping: true });
  return dst;
}

/** Moves an item out of the Trash to where it was (beside it, if that name is taken); returns its path. */
export async function restoreFromTrash(trashPath: string): Promise<string> {
  const rec = await read(trashPath);
  const dst = rec.originalPath || "/Home/Desktop/" + basename(trashPath);
  // If something already exists at the original path, restore alongside.
  let target = dst;
  if (await stat(target)) {
    const parent = dirname(target);
    const name = await uniqueName(parent, basename(target));
    target = parent + "/" + name;
  }
  // Restore is a move, not write+remove — the inode survives, so open
  // editors holding the id keep working and the record's attached
  // version history rides back out of the trash with it.
  await move(trashPath, target);
  await patch(target, { originalPath: null }, { bookkeeping: true });
  return target;
}

/** Deletes everything in the Trash for good. */
export async function emptyTrash(): Promise<void> {
  const items = await list(TRASH);
  for (const it of items) await remove(it.path as string);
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

// Dev convenience: the whole API as `vfs` in the browser console.
setDevHook("vfs", vfsApi);

// The toolkit's FileList and FolderList read folders through this.
setFileSource({
  list: async (path) => (await list(path)).map((e) => ({ name: e.name ?? "", type: e.type })),
  url: async (path) => (await readURL(path)) ?? null,
});
