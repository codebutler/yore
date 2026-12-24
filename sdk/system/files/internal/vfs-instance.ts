import { vfsAppDataFolder, vfsAppDataRoot, vfsFolder } from "./vfs-folders.ts";
import { promiseFrom } from "../../../std/promise.ts";
import type { FileContentHost, FileContentUrl } from "../../../platform/file-content.ts";
import { FileSession, createFileSession } from "./file-session.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { LEFT_OVER, type Leftover } from "./leftovers.ts";
import type {
  HistoryUsage,
  SeenPlace,
  SessionInfo,
  SessionParticipant,
  WriteCtx,
} from "./file-records.ts";
import type {
  MountInfo,
  WriteOptions,
  PatchOptions,
  MkdirOptions,
  ItemOptions,
  MoveOptions,
  RenameOptions,
  CheckpointOptions,
  SessionOptions,
} from "../../files.ts";
import { copySteps, type CopySteps, type CopyWatch } from "../../../platform/copy-steps.ts";
import { isUserReadOnly as userReadOnly } from "./user-write-policy.ts";
import { withVfsIcon } from "./icons.ts";
import type { FileRecord, WriteRecord } from "./entries.ts";
import { partsByteLength } from "./open-write.ts";
import { toVfsIcon } from "./icons.ts";
import { answerOf, changeContext } from "./answered-save.ts";
import { rewordContext } from "./reword.ts";
import { hasOnlySeen, notAsSeen, type Sight } from "./sight.ts";
import { hears, vfsWatch, type WatchOptions } from "./file-watch.ts";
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

import { YoreError } from "../../../std/errors.ts";
import type { VersionListRow, VersionRow, UserFsBackend } from "./user-fs-contract.ts";
import { createReadUrl } from "../../../platform/read-url.ts";
import { type FileEntry } from "./entries.ts";
import { mimeForName } from "./mime.ts";
import {
  createWriter,
  type LiveWriterRegistry,
  recordParts,
  coalesceBlob,
  storedPartsPayload,
  type OpenWriteOpts,
  type FileWriter,
} from "./open-write.ts";
import { checkContent, contentOf } from "./written-content.ts";
import {
  closeSource,
  MAX_FAR_BYTES,
  PIECE_BYTES,
  pour,
  writeThrough,
  writeWhole,
  watchedSource,
  type PieceSource,
  type PieceWriter,
} from "./piece-writer.ts";
import { beginCopy } from "./unfinished-copies.ts";
import { isInTrash } from "./trash-path.ts";
export type { OpenWriteOpts, FileWriter } from "./open-write.ts";
export {
  recordParts,
  coalesceBlob,
  partsByteLength,
  truncateParts,
  liveWriteSize,
  liveWriteSizes,
} from "./open-write.ts";

export interface VfsStorageEstimate {
  /** Host filesystem bytes available to this process (statfs.bavail × bsize). */
  readonly available?: number;
  readonly kind?: "browser" | "disk";
  readonly quota?: number;
  readonly usage?: number;
}

export interface VfsInstanceOptions {
  readonly userFs: UserFsBackend;
  readonly fileContent?: FileContentHost;
  readonly participants?: () => SessionParticipant[];
  readonly onSuspend?: (callback: () => void) => () => void;
  readonly mountedVolumes?: readonly VfsMount[];
  readonly neighbors?: BackendFs | null;
  readonly sharedPaths?: () => readonly string[];
  readonly storageEstimate?: () => Promise<VfsStorageEstimate | undefined>;
  readonly liveWriters?: LiveWriterRegistry;
}

// ── Types ────────────────────────────────────────────────────────────

type Xattrs = Record<string, unknown>;

// Structural surface of a mounted backend. Declared with method syntax
// (bivariant params) so the loosely-typed legacy backends still assign;
// everything beyond list/stat is optional — read-only backends omit the
// write half, and the dispatcher's typeof/EROFS gates guarantee presence
// before dispatch. Missing mutation capabilities are checked at the call site. Records come back as
// `object` (each backend keeps its own record type); reshape() is the
// single place they're widened to FileEntry.
export type { BackendFs } from "./mount-table.ts";
import type { BackendFs } from "./mount-table.ts";
import type { ThumbnailAsk } from "./file-thumbnail.ts";
import { checkByteCount, SHORTFALL_UNCHECKED, storageShortfall } from "./storage-shortfall.ts";

export type VfsMount = {
  path: string;
  fs: BackendFs;
  xattrs?: Record<string, Xattrs>;
  removable?: boolean;
};
type Mount = VfsMount;

// The change events subscribers receive (see notifyChange below). The kind
// "lost": more changed than could be told, so what is there has to be looked at.
export type VfsEvent = {
  path?: string;
  kind?: string;
  id?: string;
  from?: string;
  to?: string;
  fromId?: string;
  toId?: string;
  bookkeeping?: boolean;
  /** What was in a removed folder went with it, and no event tells of it. */
  untold?: boolean;
};
// Bivariance hack: listeners annotated with narrower event shapes at
// their own call sites must stay assignable.
export type VfsListener = { fire(evt: VfsEvent): unknown }["fire"];

/** How a folder is listed. */
export interface ListRequest {
  readonly hidden?: boolean;
  /** Not to wait for items that do not answer (see `listForView`). */
  readonly late?: boolean;
}

// Synthesize a stable id for read-only entries that aren't backed by
// IDB. These ids don't persist anywhere — they're computed once per
// listing call so apps that expect every entry to have an `id` can
// trust the field exists, while still routing id-keyed ops only to
// backend-served entries (via the 'listing:' prefix guard).
function listingId(path: string | null | undefined) {
  return "listing:" + String(path);
}

/** Stable composited folder-icon value shared by every VFS composition. */
export const appFolderIcon = (inside: string) => ({ base: "px-folder", inside });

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
export function createVfsInstance(options: VfsInstanceOptions) {
  const { userFs } = options;
  function fileContent(): FileContentHost {
    if (!options.fileContent) throw new Error("unavailable: filesystem file content host");
    return options.fileContent;
  }
  const liveWriters: LiveWriterRegistry = options.liveWriters ?? new Map();
  const MOUNTS: Mount[] = [
    // ── /Home — the single user home. Everything under /Home is userFS
    //     (IDB). The seeded music library lives here too — see
    //     system-defaults' seedMusic for the boot-time write.
    //     The root inode itself doesn't carry an icon in IDB; the xattrs
    //     overlay below supplies it.
    {
      path: "/Home",
      fs: userFs,
      xattrs: {
        "/": { icon: "px-home" },
      },
    },

    ...((options.mountedVolumes ?? []) as VfsMount[]),
  ];
  if (options.neighbors) {
    MOUNTS.push({
      path: "/Neighbors",
      fs: options.neighbors,
      xattrs: { "/": { icon: "px-building-community" } },
    });
  }

  // ── Dynamic mounts ───────────────────────────────────────────────────
  // Removable volumes (mounted ISO images today) attach and detach at
  // runtime. They live in the same MOUNTS table as the fixed mounts, so
  // the dispatcher needs no special casing — a mounted disc at /<name>
  // shows up in the root listing via derivedFolders like any other mount.
  // `removable: true` marks the entry ejectable; isEjectable() is the
  // shell's gate for showing an Eject menu item.

  function mount(
    path: string,
    fs: BackendFs,
    {
      xattrs,
      removable = true,
      before,
    }: { xattrs?: Record<string, Xattrs>; removable?: boolean; before?: string } = {},
  ) {
    path = normalize(path);
    if (backendFor(path) || mountsUnder(path).length > 0) {
      throw new YoreError(`Mount point busy: ${path}`, "EEXIST");
    }
    const position = before ? MOUNTS.findIndex((entry) => entry.path === before) : -1;
    MOUNTS.splice(position < 0 ? MOUNTS.length : position, 0, { path, fs, xattrs, removable });
    notifyChange(path, { kind: "mount" });
  }

  function unmount(path: string) {
    path = normalize(path);
    const i = MOUNTS.findIndex((m) => m.path === path && m.removable);
    if (i < 0) {
      throw new YoreError(`Not an ejectable mount: ${path}`, "EINVAL");
    }
    MOUNTS.splice(i, 1);
    notifyChange(path, { kind: "unmount" });
  }

  function isEjectable(path: string) {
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

  function listMounts(): MountInfo[] {
    return MOUNTS.map((m) => {
      const backend = m.fs.name || "(backend)";
      if (m.fs.readOnly) return { path: m.path, backend, writable: "no" };
      if (typeof m.fs.isWritablePath === "function")
        return { path: m.path, backend, writable: "partial" };
      return { path: m.path, backend, writable: "yes" };
    });
  }

  // ── Subscriptions ────────────────────────────────────────────────────
  // Callers subscribe to a path prefix; mutations under that prefix call
  // the listener. Used by desktop icons (/Home/Desktop), Filer windows
  // (current folder), trash-icon glyph (/Home/Trash), etc.

  const subscribers = new Set<{ prefix: string; fn: VfsListener; itemsOnly: boolean }>();
  function watch(prefix: string, fn: VfsListener, options: WatchOptions = {}) {
    const entry = { prefix, fn, itemsOnly: options.itemsOnly ?? false };
    subscribers.add(entry);
    return vfsWatch(() => {
      subscribers.delete(entry);
    }, options.signal);
  }

  // External hook for backend-driven changes (e.g. netFS's peer roster
  // gaining/losing entries → /Neighbors's listing changes without any
  // userFS write). Calls every subscriber whose prefix matches.
  function invalidate(path: string, extra: VfsEvent = {}) {
    notifyChange(path, extra);
  }

  // Notify subscribers of a change. `extra` (optional) is merged into the
  // event payload so callers can distinguish kinds. Modern subscribers
  // look at `id` (the inode) for rename-tolerant tracking; `kind: 'move'`
  // events carry both fromId/toId (same inode) for legacy bandaid code.
  function notifyChange(path: string, extra: VfsEvent = {}) {
    // A blob-backed image can be overwritten at the same inode. Revoke its
    // cached URL before observers request the new version.
    if (extra.id) {
      const cached = liveUrls.get(extra.id);
      if (cached) {
        if (cached.timer) clearTimeout(cached.timer);
        cached.lease.release();
        liveUrls.delete(extra.id);
      }
    }
    for (const s of subscribers) {
      if (hears(s, path)) {
        try {
          s.fn({ path, ...extra });
        } catch (e) {
          console.error("[vfs] subscriber:", e);
        }
      }
    }
  }

  // True when every field named in `partial` already holds an equivalent
  // value in `existing`. Used by patch/patchById to skip no-op writes
  // (and the watcher tick they'd trigger) — e.g. a textarea blur firing
  // flushSave with the same body it was loaded with. Primitives compare by
  // value, plain objects and arrays field by field, and everything else —
  // a Blob, a typed array, a Map — by identity only. (It used to compare
  // objects with JSON.stringify, and a Blob stringifies to "{}": a patch
  // of `forks: { rsrc: newBlob }` over an existing resource fork, or of
  // `blob` over an existing one, was taken for a no-op and silently
  // dropped. An AppleShare Mac's Finder lost its Desktop file's resource
  // fork that way.)
  function isNoOpPatch(
    existing: Record<string, unknown> | null | undefined,
    partial: Record<string, unknown> | null | undefined,
  ) {
    if (!existing || !partial) return false;
    // New text over blob parts replaces them (user-fs-core's `patched`),
    // even when a stale `body` already says the same.
    if (
      typeof partial.body === "string" &&
      (existing.blob instanceof Blob || Array.isArray(existing.blobs))
    )
      return false;
    for (const k of Object.keys(partial))
      if (!samePatchValue(existing[k], partial[k])) return false;
    return true;
  }

  function samePatchValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a == null || b == null || typeof a !== "object" || typeof b !== "object") return false;
    if (a instanceof Uint8Array && b instanceof Uint8Array) {
      if (a.byteLength !== b.byteLength) return false;
      for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
      return true;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      return a.every((item, i) => samePatchValue(item, b[i]));
    }
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    return keys.every((k) => Object.hasOwn(b, k) && samePatchValue(a[k], b[k]));
  }

  function isPlainObject(value: object): value is Record<string, unknown> {
    const proto: unknown = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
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
      if (!firstSeg) throw new Error(`Mount ${m.path} has no child segment beneath ${path}`);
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
  function reshape(backend: Mount, records: Array<object | null>): FileEntry[] {
    const checker =
      typeof backend.fs.isWritablePath === "function"
        ? backend.fs.isWritablePath.bind(backend.fs)
        : null;
    return records.map((r0) => {
      // Backend records always carry a sub-path (the null in list()'s
      // element type is a legacy-backend concession, never seen here).
      if (!r0) throw new Error("Filesystem backend returned an empty record");
      const { file, ...rest } = r0 as FileEntry & { path: string };
      // `file` names a file of this site: nothing on another computer is one.
      const r = file === undefined || backend.fs.elsewhere ? rest : { ...rest, file };
      const sub = r.path;
      const writable = r.writable === false ? false : checker ? checker(sub) : true;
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

  function reshapeOne(
    backend: Mount,
    record: object | null,
  ): FileEntry & { id: string; path: string } {
    const entry = reshape(backend, [record])[0];
    if (!entry) throw new Error("Filesystem record reshape returned no entry");
    if (typeof entry.id !== "string" || typeof entry.path !== "string")
      throw new Error("Filesystem backend record is missing its id or path");
    return { ...entry, id: entry.id, path: entry.path };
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
    const next = e.id ? e : { ...e, id: listingId(e.path) };
    return next.writable === undefined ? { ...next, writable: false } : next;
  }

  function subPathFor(backend: Mount, path: string) {
    const sub = path.slice(backend.path.length);
    return sub === "" ? "/" : sub;
  }

  // ── Public API: read ─────────────────────────────────────────────────

  function withLiveSize(entry: FileEntry): FileEntry {
    const live = entry.path ? liveWriters.get(entry.path)?.size : undefined;
    return live != null && entry.type !== "folder" ? { ...entry, size: live } : entry;
  }

  async function list(path: string, options: ListRequest = {}): Promise<FileEntry[]> {
    path = normalize(path);
    const backend = backendFor(path);
    if (backend) {
      const sub = subPathFor(backend, path);
      const items = reshape(backend, await backend.fs.list(sub));
      const visible = options.hidden ? items : items.filter((item) => !item.hidden);
      return mergeDerived(path, visible).map((entry) => withLiveSize(withListingId(entry)));
    }
    // No backend → treat path as an intermediate folder synthesized
    // from sub-mount prefixes.
    return derivedFolders(path).map(withListingId);
  }

  async function stat(path: string): Promise<FileEntry | null> {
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
        return withLiveSize(reshapeOne(backend, rec));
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
  // True iff `path` can be written to (i.e. some backend mount covers it).
  // Listing-mount-only paths (and intermediate synthetic folders) return
  // false. Used by context menus to decide whether to show Rename / Move
  // to Trash / New Folder / New Note.
  //
  // A backend can declare finer-grained policy via `isWritablePath(subPath)`
  // — netFS declares only one-segment-deep files inside a peer's shared
  // folder writable, for example.
  function isWritablePath(path: string) {
    const p = normalize(path);
    const backend = backendFor(p);
    if (!backend) return false;
    if (typeof backend.fs.isWritablePath === "function") {
      return backend.fs.isWritablePath(subPathFor(backend, p));
    }
    return true;
  }

  // True iff `path` is one of the locally-shared folders the user exposes
  // to peers over net-fs. Shared paths are stored as /Home-relative strings
  // (e.g. '/Shared', '/Photos'); a VFS folder path matches if it equals
  // '/Home<shared>'. Used by desktop + filer to overlay the "shared"
  // glyph treatment. Sync — uses the bus property's cached value.
  function isSharedPath(path: string) {
    if (!path) return false;
    const p = normalize(path);
    for (const rel of options.sharedPaths?.() ?? []) {
      if (p === "/Home" + rel) return true;
    }
    return false;
  }

  /** The record with its content. `stat` has that too, but for a file on
   *  another computer: that one is fetched only here. */
  async function read(path: string): Promise<FileEntry> {
    const backend = backendFor(normalize(path));
    if (backend?.fs.elsewhere && backend.fs.read)
      return reshapeOne(backend, await backend.fs.read(subPathFor(backend, normalize(path))));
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
  // `blob` and `blobs` are checked with it.
  function normalizeWriteRecord<R extends object>(record: R): R {
    checkContent(record);
    const { body, ...rest } = record as { body?: unknown };
    if (body == null || typeof body === "string") return record;
    return { ...rest, blob: contentOf({ body }) } as unknown as R;
  }

  // Preserve metadata extensions on record literals without imposing an index signature.
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters
  async function write<R extends WriteRecord>(
    path: string,
    record: R,
    opts?: WriteOptions,
  ): Promise<FileEntry> {
    path = normalize(path);
    let payload: object = normalizeWriteRecord(record);
    // A whole-file `blob` write replaces any append-built `blobs` parts —
    // omit the key so the put doesn't keep a stale array.
    const r = payload as { blob?: unknown; blobs?: unknown };
    if (r.blob instanceof Blob && !Array.isArray(r.blobs)) {
      const { blobs: _drop, ...rest } = r as { blobs?: unknown; [k: string]: unknown };
      payload = rest;
    }
    const backend = writableBackend("write", path);
    const sub = subPathFor(backend, path);
    if (!backend.fs.write) throw new TypeError("Backend does not implement write");
    const result = await backend.fs.write(sub, payload, writeCtx(opts));
    const entry = reshapeOne(backend, result);
    notifyChange(path, { id: entry.id });
    return entry;
  }

  /**
   * Open a file for incremental writing (create/truncate, or append/resume).
   * Each `writer.write(chunk)` appends and persists — one logical path that
   * grows, like a real filesystem. Prefer this over inventing seg-*.bin trees.
   *
   * Progressive writes default to `versioning: false` so chunked downloads
   * don't snapshot gigabytes into the versions store.
   */
  async function openWrite(path: string, opts: OpenWriteOpts = {}): Promise<FileWriter> {
    path = normalize(path);
    const backend = writableBackend("openWrite", path); // EROFS check up front
    // Such a file is made once and whole: it is sent when it is closed.
    const once = backend.fs.writesOnce?.(subPathFor(backend, path)) ?? false;
    const { keepsParts } = backend.fs;
    const mime = opts.mime;
    const through = await openThrough(backend, path, opts, once);
    if (through) return through;
    return createWriter(
      path,
      {
        async load() {
          const rec = await stat(path);
          if (!rec || rec.type === "folder") return null;
          if (once)
            throw new YoreError(`${path} is there already, and cannot be changed there`, "EEXIST");
          // What it is added to: a record may hold it as text, and one from
          // another computer has not fetched it.
          const held = recordParts(rec);
          const apart = backend.fs.elsewhere || held.length === 0;
          const parts = opts.append && apart ? [await readBlob(path)] : held;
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
          const entry = await write(path, rec);
          return keepsParts ? recordParts(entry) : undefined;
        },
        ...(backend.fs === userFs ? { room: roomFor } : {}),
      },
      opts,
      liveWriters,
      once,
    );
  }

  /** A growing file on another computer that takes it piece by piece; null
   *  where it is sent whole. */
  async function openThrough(
    backend: Mount,
    path: string,
    { append = false, mime }: OpenWriteOpts,
    once: boolean,
  ): Promise<FileWriter | null> {
    const { fs } = backend;
    if (!fs.openWriter) return null;
    const there = await stat(path);
    if (there?.type === "folder") throw new YoreError(`${path} is a folder`, "EISDIR");
    // One that was made empty is still to be written: that is how Linux does.
    if (there && once && there.size !== 0)
      throw new YoreError(`${path} is there already, and cannot be changed there`, "EEXIST");
    const size = there && append ? (there.size ?? (await readBlob(path)).size) : null;
    const record = {
      type: "file",
      mime: mime ?? (typeof there?.mime === "string" ? there.mime : mimeForName(path)),
      origName: basename(path),
    };
    const changed = (now?: object) => {
      const id = (now as FileEntry | undefined)?.id;
      notifyChange(path, id === undefined ? {} : { id });
    };
    const writer = await writeThrough(path, {
      from: size,
      open: async (goOn) =>
        (await fs.openWriter?.(subPathFor(backend, path), { append: goOn, size: null, record })) ??
        null,
      read: () => openReadSource(path),
      changed,
      registry: liveWriters,
    });
    if (writer && size === null) changed();
    return writer;
  }

  /** What is known to be free, in bytes; null where nobody can say. */
  async function knownRoom(): Promise<number | null> {
    const est = await options.storageEstimate?.().catch(() => undefined);
    const free =
      est?.available ??
      (est?.quota !== undefined && est.usage !== undefined ? est.quota - est.usage : NaN);
    return Number.isFinite(free) ? Math.max(0, free) : null;
  }

  /** Throws where there is known to be no room for `bytes` more in /Home. */
  async function roomFor(bytes: number): Promise<void> {
    const free = await knownRoom();
    if (free !== null && bytes > free)
      throw new YoreError("There is not enough room on this computer", "ENOSPC");
  }

  /** Quota guard for large downloads. Unknown capacity is an explicit refusal:
   * a multi-GB write must not treat a failed estimate as proof it will fit. */
  async function storageQuotaShortfall(bytesNeeded: number): Promise<string | null> {
    checkByteCount(bytesNeeded);
    if (bytesNeeded === 0) return null;
    if (!options.storageEstimate)
      return "Couldn’t check the free space, so the download did not start.";
    try {
      const est = await options.storageEstimate();
      if (!est) return "Couldn’t check the free space, so the download did not start.";
      return storageShortfall(
        bytesNeeded,
        est.available ??
          (est.quota !== undefined && est.usage !== undefined ? est.quota - est.usage : undefined),
        est.kind === "disk" ? "disk space" : "browser storage",
      );
    } catch {
      return SHORTFALL_UNCHECKED;
    }
  }

  /** Large Linux disk chunks live outside the general-purpose /Home database. */
  // `opts` carries optional folder xattrs (currently just `icon`). On
  // fresh creates they're stamped into the initial record; on existing
  // folders that haven't been tagged yet, the dispatcher backfills them
  // so users with pre-existing DBs pick up new icon assignments. An
  // already-set icon is left alone — user customizations win.
  async function mkdir(path: string, opts?: MkdirOptions): Promise<FileEntry> {
    path = normalize(path);
    const backend = writableBackend("mkdir", path);
    const sub = subPathFor(backend, path);
    if (!backend.fs.mkdir) throw new TypeError("Backend does not implement mkdir");
    // Make the folders above it first, as `mkdir -p` does: an app's data
    // folder (appDataFolder) is a level below /Home/Library, and nothing else
    // creates it.
    const parts = sub.split("/").filter(Boolean);
    for (let depth = 1; depth < parts.length; depth++) {
      const ancestor = "/" + parts.slice(0, depth).join("/");
      if (await backend.fs.stat(ancestor)) continue;
      const made = await backend.fs.mkdir(ancestor);
      notifyChange(backend.path === "/" ? ancestor : backend.path + ancestor, {
        id: (made as FileEntry | null)?.id,
      });
    }
    let result = await backend.fs.mkdir(sub, opts);
    // Mount-root icon comes from mount xattrs (e.g. /Home → px-home). Don't
    // backfill a caller icon onto sub "/" — mkdirp loops over "/Home/…" used
    // to do that, and the old userFS.write("/") path minted a phantom
    // empty-named child under ROOT (blank Filer row / Home>Home tree).
    if (opts?.icon && sub !== "/" && !(result as FileEntry | null)?.icon) {
      if (!backend.fs.patch) throw new TypeError("Backend does not implement patch");
      result = await backend.fs.patch(sub, { icon: opts.icon });
    }
    const entry = reshapeOne(backend, result);
    notifyChange(path, { id: entry.id });
    return entry;
  }

  // Preserve metadata extensions on record literals without imposing an index signature.
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters
  async function patch<R extends FileRecord>(
    path: string,
    partial: R,
    opts?: PatchOptions,
  ): Promise<FileEntry> {
    path = normalize(path);
    partial = normalizeWriteRecord(partial);
    const backend = writableBackend("patch", path);
    const sub = subPathFor(backend, path);
    // Skip the write + watcher tick when every patched field already
    // matches. Avoids spurious dir-watch fires from callers that flush
    // on focus loss / lifecycle events even when nothing changed.
    if (backend.fs.read) {
      try {
        const existing = await backend.fs.read(sub);
        if (
          isNoOpPatch(
            existing as Record<string, unknown> | null,
            partial as Record<string, unknown>,
          )
        ) {
          return reshapeOne(backend, existing);
        }
      } catch {
        /* fall through to the write */
      }
    }
    if (!backend.fs.patch) throw new TypeError("Backend does not implement patch");
    const result = await backend.fs.patch(sub, partial, writeCtx(opts));
    const entry = reshapeOne(backend, result);
    notifyChange(path, { id: entry.id, ...(opts?.bookkeeping ? { bookkeeping: true } : {}) });
    return entry;
  }

  async function rename(srcPath: string, dstPath: string, opts?: MoveOptions): Promise<FileEntry> {
    return move(srcPath, dstPath, opts);
  }

  // Copy a file or directory from src to dst. Unlike move, copy works across
  // mount boundaries — e.g. dragging a local file into /Neighbors/<peer>/Drop
  // Box. Source need not be writable (read-only mounts are valid sources);
  // destination must be writable.
  async function copy(
    srcPath: string,
    dstPath: string,
    { id, ...watch }: ItemOptions & CopyWatch = {},
  ): Promise<FileEntry> {
    return copyItem(srcPath, dstPath, id, copySteps(watch));
  }

  async function copyItem(
    srcPath: string,
    dstPath: string,
    id: string | undefined,
    steps: CopySteps,
  ): Promise<FileEntry> {
    srcPath = normalize(srcPath);
    dstPath = normalize(dstPath);
    steps.at(basename(srcPath));
    const rec = await stat(srcPath);
    if (!rec) {
      throw new YoreError(`No such file: ${srcPath}`, "ENOENT");
    }
    requireItem(id, rec, srcPath);
    if (rec.type === "folder") {
      if (srcPath === "/" || dstPath === srcPath || dstPath.startsWith(srcPath + "/"))
        throw new YoreError("Cannot copy a folder into itself", "EINVAL");
      if (await stat(dstPath)) throw new YoreError(`Destination exists: ${dstPath}`, "EEXIST");
      // Build a private sibling first. Publication uses the destination backend's
      // no-overwrite rename, so an intervening creator cannot lose its data.
      const parent = dstPath.slice(0, dstPath.lastIndexOf("/")) || "/";
      const staging = `${parent === "/" ? "" : parent}/.copy-${crypto.randomUUID()}`;
      const rootPayload = { ...rec };
      for (const key of ["id", "path", "parent", "parentId", "writable", "modifiedAt", "name"])
        Reflect.deleteProperty(rootPayload, key);
      const root = await write(staging, rootPayload);
      const rootId = root.id;
      if (!rootId) throw new YoreError("Copied folder has no persistent id", "EIO");
      try {
        // Independent files may be created a few at a time where the backend
        // overlaps creates (one bound across the whole tree); everywhere else
        // they are copied one after another, as before. Folders are always
        // made before anything inside them.
        const width = Math.max(1, Math.min(4, backendFor(staging)?.fs.concurrentCreates ?? 1));
        const running = new Set<Promise<void>>();
        let failure: { error: unknown } | null = null;
        const schedule = async (task: () => Promise<unknown>) => {
          while (running.size >= width) await Promise.race(running);
          if (failure) return;
          const tracked: Promise<void> = task()
            .then(
              () => undefined,
              (error: unknown) => {
                failure ??= { error };
              },
            )
            .finally(() => running.delete(tracked));
          running.add(tracked);
        };
        async function populate(source: string, destination: string): Promise<void> {
          for (const child of await list(source)) {
            if (failure) return;
            if (!child.path) throw new YoreError("Directory child has no path", "EINVAL");
            const name = child.path.slice(source.length + (source === "/" ? 0 : 1));
            if (!name || name.includes("/") || name === "." || name === "..")
              throw new YoreError(`Invalid directory child: ${child.path}`, "EINVAL");
            const target = `${destination}/${name}`;
            if (child.type === "folder") {
              steps.at(name);
              const payload = { ...child };
              for (const key of [
                "id",
                "path",
                "parent",
                "parentId",
                "writable",
                "modifiedAt",
                "name",
              ])
                Reflect.deleteProperty(payload, key);
              await write(target, payload);
              await populate(child.path, target);
            } else if (width === 1) await copyItem(child.path, target, undefined, steps);
            else {
              const from = child.path;
              await schedule(() => copyItem(from, target, undefined, steps));
            }
          }
        }
        try {
          await populate(srcPath, staging);
        } catch (error) {
          failure ??= { error };
        }
        // Nothing is cleaned up while a copy is still writing into the stage.
        while (running.size) await Promise.allSettled(running);
        if (failure) throw failure.error;
        steps.goOn();
        return await renameById(rootId, {
          name: dstPath.slice(dstPath.lastIndexOf("/") + 1),
          overwrite: false,
        });
      } catch (error) {
        try {
          const ownedPath = await pathFor(rootId);
          if (ownedPath === staging) await remove(staging);
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], "Directory copy and cleanup failed");
        }
        throw error;
      }
    }
    const poured = await copyInPieces(srcPath, dstPath, rec, steps);
    if (poured) return poured;
    const payload = copyFields(backendFor(srcPath)?.fs.elsewhere ? await read(srcPath) : rec);
    // Backends that materialize bytes on demand (mounted ISOs, host
    // folders) carry no blob/body/file on the record — fetch the bytes so
    // the copy actually has content.
    if (
      payload.type !== "alias" &&
      !(payload.blob instanceof Blob) &&
      !Array.isArray(payload.blobs) &&
      payload.body == null
    ) {
      const blob = await readBlob(srcPath);
      payload.blob = blob;
      delete payload.file;
    }
    await fetchForks(payload, srcPath);
    steps.goOn();
    const entry = await write(dstPath, payload);
    steps.copied(rec.size ?? 0);
    return entry;
  }

  /** A record without what the dispatcher stamps on it and what is the inode's
   *  own. The actual payload (body, type, creator, icon, etc.) stays. */
  function copyFields(record: FileEntry): FileEntry {
    const payload = { ...record };
    for (const k of [
      "id",
      "path",
      "parent",
      "parentId",
      "writable",
      "modifiedAt",
      "generation",
      "name",
    ]) {
      Reflect.deleteProperty(payload, k);
    }
    return payload;
  }

  /** Forks that a backend only measures (`forkLengths`): fetched too, so a
   *  classic Mac application copied out keeps its resource fork. */
  async function fetchForks(payload: FileEntry, srcPath: string): Promise<void> {
    const lengths = payload.forkLengths as Record<string, unknown> | undefined;
    if (lengths && typeof lengths === "object") {
      const forks: Record<string, Blob> = {};
      for (const [name, blob] of Object.entries((payload.forks as object | undefined) ?? {}))
        if (blob instanceof Blob) forks[name] = blob;
      for (const [name, length] of Object.entries(lengths)) {
        if (forks[name] || typeof length !== "number" || length <= 0) continue;
        const fork = await readFork(srcPath, name);
        if (!fork) throw new YoreError(`Cannot read the ${name} fork of ${srcPath}`, "EIO");
        forks[name] = fork;
      }
      delete payload.forkLengths;
      if (Object.keys(forks).length) payload.forks = forks;
    }
  }

  /** Kinds whose content is bytes, whatever they are; others are read whole as
   *  text when they open. */
  const BYTE_KINDS = new Set(["file", "image", "movie", "music"]);
  /** How much of a copy may wait to be stored here. */
  const COPY_STEP = 32 * PIECE_BYTES;

  /** Copies a large file from or to another computer a piece at a time. Null
   *  for a file, or a computer, that this is not for. */
  async function copyInPieces(
    srcPath: string,
    dstPath: string,
    rec: FileEntry,
    steps: CopySteps,
  ): Promise<FileEntry | null> {
    if (!rec.type || !BYTE_KINDS.has(rec.type) || (rec.size ?? 0) < PIECE_BYTES / 2) return null;
    const from = backendFor(srcPath);
    const backend = writableBackend("write", dstPath);
    const { fs } = backend;
    const takes = fs.elsewhere
      ? !!fs.openWriter
      : from?.fs.elsewhere && !!fs.patch && !!fs.renameById;
    if (!takes) return null;
    const payload = copyFields(rec);
    for (const key of ["body", "blob", "blobs", "file"]) Reflect.deleteProperty(payload, key);
    if (typeof payload.mime !== "string") payload.mime = mimeForName(srcPath);
    await fetchForks(payload, srcPath);
    const source = watchedSource(await openReadSource(srcPath), steps);
    let writer: PieceWriter | null = null;
    let poured = false;
    try {
      // What is read says how long it is. A record here may count its content as
      // it is stored (a picture's data URL); one there is of the same bytes.
      const { size } = source;
      if (from?.fs.elsewhere) {
        if (size > MAX_FAR_BYTES)
          throw new YoreError(`${srcPath} is too long to be copied (over 1 GB)`, "EFBIG");
        if (size !== rec.size)
          throw new YoreError(`${srcPath} has just changed: copy it again`, "ESTALE");
      }
      if (fs === userFs) await roomFor(size);
      if (fs.elsewhere) {
        const record = { ...payload, size };
        writer =
          (await fs.openWriter?.(subPathFor(backend, dstPath), { append: false, size, record })) ??
          null;
        if (!writer) return null;
      }
      poured = true; // which closes it
      if (!writer) return await copyHere(dstPath, payload, source, steps);
    } finally {
      if (!poured) await closeSource(source);
    }
    const entry = reshapeOne(backend, await writeWhole(writer, source));
    notifyChange(dstPath, { id: entry.id });
    return entry;
  }

  /** A copy of a file that is elsewhere: made beside its place, and put there
   *  when it is whole. */
  async function copyHere(
    dstPath: string,
    payload: FileEntry,
    source: PieceSource,
    steps: CopySteps,
  ): Promise<FileEntry> {
    const { size } = source;
    const { part: staging, placed, over } = beginCopy(dirname(dstPath), dstPath, size);
    const mime = typeof payload.mime === "string" ? payload.mime : undefined;
    const writer = await openWrite(staging, { mime, deferPersistence: true }).catch(
      async (error: unknown) => {
        over(true);
        await closeSource(source);
        throw error;
      },
    );
    let isGone = true;
    try {
      let stored = 0;
      await pour(source, async (bytes) => {
        await writer.write(bytes);
        if (writer.size - stored < COPY_STEP) return;
        await writer.flush();
        stored = writer.size;
      });
      await writer.close();
      const made = await stat(staging);
      if (!made?.id || made.size !== size)
        throw new YoreError(
          `Only ${String(made?.size ?? 0)} of ${String(size)} bytes of ${dstPath} arrived`,
          "EIO",
        );
      steps.goOn();
      if (await stat(dstPath)) {
        // It stays the file it was, with its history.
        const entry = await write(dstPath, { ...payload, blob: await readBlob(staging) });
        placed();
        await remove(staging);
        return entry;
      }
      await patch(staging, { ...payload, size, versioning: payload.versioning !== false });
      return await renameById(made.id, { name: basename(dstPath), overwrite: false });
    } catch (error) {
      await writer.truncate(0).catch(() => {});
      await writer.close().catch(() => {});
      isGone = await remove(staging).then(
        () => true,
        () => false,
      );
      throw error;
    } finally {
      over(isGone);
    }
  }

  /** Refuses (EEXIST) to replace another item unless `overwrite` says so.
   *  `was`: what was seen at `srcPath`; nothing else is moved. */
  async function move(
    srcPath: string,
    dstPath: string,
    opts?: MoveOptions & CopyWatch,
    was?: SeenPlace,
  ): Promise<FileEntry> {
    // (It is one step here: nothing to tell of it, and nothing to stop.)
    opts?.signal?.throwIfAborted();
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
    if (!srcBackend.fs.move) throw new TypeError("Backend does not implement move");
    const result = await srcBackend.fs.move(srcSub, dstSub, {
      overwrite: opts?.overwrite === true,
      ...(was ? { was } : {}),
    });
    const entry = reshapeOne(dstBackend, result);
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
  // Whether the backend materializes this path's bytes itself (readBlob,
  // openReadSource) rather than through the record. A backend that serves
  // some paths and not others (the Neighbors composite: a source with
  // streaming reads beside one whose records carry their bodies) answers
  // per path with readsBytes; without it, having readBlob means all paths.
  function backendReadsBytes(backend: Mount | null, path: string): backend is Mount {
    if (!backend || typeof backend.fs.readBlob !== "function") return false;
    return backend.fs.readsBytes ? backend.fs.readsBytes(subPathFor(backend, path)) : true;
  }

  async function readBlob(path: string): Promise<Blob> {
    path = normalize(path);
    const backend = backendFor(path);
    if (backendReadsBytes(backend, path)) {
      if (!backend.fs.readBlob) throw new TypeError("Backend does not implement readBlob");
      return backend.fs.readBlob(subPathFor(backend, path));
    }
    return entryBlob(await read(path));
  }

  /** A record's bytes, however they are stored. */
  function entryBlob(rec: FileEntry): Promise<Blob> | Blob {
    const parts = recordParts(rec);
    if (parts.length) {
      return coalesceBlob(parts, typeof rec.mime === "string" ? rec.mime : undefined);
    }
    if (rec.blob instanceof Blob) return rec.blob;
    if (rec.file) {
      return fileContent().readSiteFile(rec.file);
    }
    return bodyToBlob(rec);
  }

  /** Several files' text at once, in order (null where there is no file
   *  or it cannot be read). A backend that can stat many paths in one go
   *  (the user store) reads them in one transaction. */
  async function readTexts(paths: readonly string[]): Promise<(string | null)[]> {
    const out: (string | null)[] = Array.from({ length: paths.length }, () => null);
    const batches = new Map<Mount, { index: number; sub: string }[]>();
    const single: number[] = [];
    paths.forEach((raw, index) => {
      const path = normalize(raw);
      const backend = backendFor(path);
      if (backend && backend.fs.statMany && !backendReadsBytes(backend, path)) {
        let batch = batches.get(backend);
        if (!batch) batches.set(backend, (batch = []));
        batch.push({ index, sub: subPathFor(backend, path) });
      } else single.push(index);
    });
    for (const [backend, batch] of batches) {
      if (!backend.fs.statMany) throw new TypeError("Backend does not implement statMany");
      const records = await backend.fs.statMany(batch.map((b) => b.sub));
      await Promise.all(
        batch.map(async ({ index }, at) => {
          const record = records[at];
          if (!record) return;
          const entry = reshapeOne(backend, record);
          if (entry.type === "folder") return;
          // Inline text is the text: no Blob to make and read back.
          const plain =
            typeof entry.body === "string" &&
            !entry.body.startsWith("data:") &&
            recordParts(entry).length === 0 &&
            !(entry.blob instanceof Blob) &&
            !entry.file;
          out[index] = plain ? (entry.body as string) : await (await entryBlob(entry)).text();
        }),
      );
    }
    await Promise.all(
      single.map(async (index) => {
        const path = paths[index];
        if (path === undefined) throw new RangeError("Missing read path");
        out[index] = await readText(path).catch(() => null);
      }),
    );
    return out;
  }

  async function openReadSource(path: string) {
    path = normalize(path);
    const backend = backendFor(path);
    if (
      backend?.fs.openReadSource &&
      (!backend.fs.readsBytes ||
        backend.fs.readsRanges?.(subPathFor(backend, path)) ||
        backendReadsBytes(backend, path))
    )
      return backend.fs.openReadSource(subPathFor(backend, path));
    return readBlob(path);
  }

  // Read a named alternate stream from a record's `forks` bag (see the
  // header of user-fs.js — e.g. the classic Mac resource fork at
  // forks.rsrc). Returns the Blob, or null when the record has no such
  // fork. Generic: the VFS knows only "named byte streams"; what a given
  // fork name means is a VFS plugin's business (sdk/system/files/internal/plugins.ts).
  //
  // A backend that streams bytes (a classic Mac in Neighbors) says a fork's
  // length on the record (`forkLengths`) and serves its bytes on request.
  async function readFork(path: string, name: string) {
    path = normalize(path);
    const backend = backendFor(path);
    if (backend?.fs.readFork && backendReadsBytes(backend, path))
      return backend.fs.readFork(subPathFor(backend, path), name);
    const rec = await stat(path);
    const forks = rec?.forks as Record<string, unknown> | undefined;
    const fork = forks?.[name];
    return fork instanceof Blob ? fork : null;
  }

  /** Whether what is at this path is on another computer (a promise, as an
   *  app in a worker asks over messages). */
  function isElsewhere(path: string): Promise<boolean> {
    return promiseFrom(() => backendFor(normalize(path))?.fs.elsewhere === true);
  }

  /** The first `count` bytes of a file that is not to be read whole to tell
   *  its type (null: they cannot be had); undefined where files are read as
   *  any others. A count of 0 asks only which of the two it is. A promise,
   *  as an app in a worker asks over messages. */
  async function readHead(path: string, count: number): Promise<Uint8Array | null | undefined> {
    path = normalize(path);
    const backend = backendFor(path);
    const read = backend?.fs.headReader?.(subPathFor(backend, path));
    if (!read) return undefined;
    return count > 0 ? read(count) : null;
  }

  /** The picture a file's own file system makes of it, or null for none;
   *  undefined where it makes none and the file is read for one. */
  async function thumbnail(path: string, ask: ThumbnailAsk): Promise<Blob | null | undefined> {
    path = normalize(path);
    const backend = backendFor(path);
    if (!backend?.fs.thumbnail) return undefined;
    return backend.fs.thumbnail(subPathFor(backend, path), ask);
  }

  // Cache of live object URLs we've minted for blob-backed records, so
  // repeated readURL(path) calls reuse the same URL until it's revoked.
  // Keyed by record id (which survives renames). The TTL keeps memory
  // from drifting upward when callers forget to revoke — 5 minutes is
  // long enough for a song to play through and short enough that no
  // reasonable workflow holds an URL longer.
  const URL_TTL_MS = 5 * 60 * 1000;
  const liveUrls = new Map<
    string,
    { lease: FileContentUrl; timer: ReturnType<typeof setTimeout> | null }
  >();

  function scheduleRevoke(id: string) {
    const entry = liveUrls.get(id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (liveUrls.get(id) !== entry) return;
      liveUrls.delete(id);
      entry.lease.release();
    }, URL_TTL_MS);
  }

  // Return a URL usable as src= for a media element / iframe / img.
  // File-backed records return their static path verbatim (cheap, no
  // memory cost); blob- and body-backed records return a managed
  // object URL whose lifetime is bounded by URL_TTL_MS. Callers
  // don't need to revoke — re-call readURL() to keep the URL alive.
  async function readURL(path: string) {
    path = normalize(path);
    const rec = await read(path);
    if (rec.file) {
      fileContent().siteFileUrl(rec.file); // or it throws
      return rec.file;
    }
    // Backends that own byte materialization (devices, mounted ISO
    // images) have no blob/body/file on the record — mint the object URL
    // from their readBlob().
    const backend = backendFor(path);
    if (backendReadsBytes(backend, path)) {
      const id = rec.id || path;
      const cachedDev = liveUrls.get(id);
      if (cachedDev) {
        scheduleRevoke(id);
        return cachedDev.lease.url;
      }
      const blob = await readBlob(path);
      // Another admitted read can finish while this backend is materializing
      // bytes. Reuse its owner instead of overwriting and leaking its URL.
      const completed = liveUrls.get(id);
      if (completed) {
        scheduleRevoke(id);
        return completed.lease.url;
      }
      return cacheReadUrl(id, path, blob);
    }
    // Inline data URLs (Paint) are themselves a valid src — return as-is.
    if (typeof rec.body === "string" && rec.body.startsWith("data:")) return rec.body;
    const id = rec.id || path;
    const cached = liveUrls.get(id);
    if (cached) {
      scheduleRevoke(id);
      return cached.lease.url;
    }
    const parts = recordParts(rec);
    const blob = parts.length
      ? coalesceBlob(parts, typeof rec.mime === "string" ? rec.mime : undefined)
      : rec.blob instanceof Blob
        ? rec.blob
        : bodyToBlob(rec);
    return cacheReadUrl(id, path, blob);
  }

  async function cacheReadUrl(id: string, path: string, read: Blob): Promise<string> {
    // A file kept without a type is what its name says.
    const blob = read.type ? read : read.slice(0, read.size, mimeForName(basename(path)));
    const made = createReadUrl(blob, (content) => fileContent().createReadUrl(content));
    // A page's is made while the file may be written, and holds nothing to
    // release: it is this read's only.
    if (made instanceof Promise) return (await made).url;
    liveUrls.set(id, { lease: made, timer: null });
    scheduleRevoke(id);
    return made.url;
  }

  /** Refuses `rec`, which is at `path`, when it is not the item `id`. */
  function requireItem(id: string | undefined, rec: FileEntry | null, path: string): void {
    if (id !== undefined && rec?.id !== id)
      throw new YoreError(`EBUSY: ${path} is another item by now`, "EBUSY");
  }

  async function remove(path: string, item: ItemOptions = {}) {
    path = normalize(path);
    const backend = writableBackend("remove", path);
    const sub = subPathFor(backend, path);
    // Capture id before delete so subscribers can identify the gone record.
    const rec = (await backend.fs.stat(sub)) as FileEntry | null;
    const id = rec?.id;
    requireItem(item.id, rec, path);
    if (!backend.fs.remove) throw new TypeError("Backend does not implement remove");
    await backend.fs.remove(sub);
    notifyChange(path, { kind: "remove", id, untold: true });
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
      if (typeof m.fs.ownsId === "function" && m.fs.ownsId(id)) return m;
    }
    for (const m of MOUNTS) {
      if (typeof m.fs.ownsId !== "function") return m;
    }
    return null;
  }

  async function statById(id: string): Promise<FileEntry | null> {
    if (isListingId(id)) {
      const path = id.slice("listing:".length);
      return stat(path);
    }
    const backend = backendForId(id);
    if (!backend) return null;
    if (!backend.fs.statById) throw new TypeError("Backend does not implement statById");
    const rec = await backend.fs.statById(id);
    return rec ? reshapeOne(backend, rec) : null;
  }

  async function readById(id: string): Promise<FileEntry> {
    const backend = isListingId(id) ? null : backendForId(id);
    if (backend?.fs.elsewhere && backend.fs.readById)
      return reshapeOne(backend, await backend.fs.readById(id));
    const r = await statById(id);
    if (!r) throw new Error("ENOENT: id " + id);
    return r;
  }

  // Preserve metadata extensions on record literals without imposing an index signature.
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters
  async function writeById<R extends FileRecord>(
    id: string,
    record: R,
    opts?: WriteOptions,
  ): Promise<FileEntry> {
    if (isListingId(id)) erofs("writeById", id);
    const backend = backendForId(id);
    if (!backend) throw new Error("ENOENT: id " + id);
    if (!backend.fs.writeById) throw new TypeError("Backend does not implement writeById");
    const result = await backend.fs.writeById(id, normalizeWriteRecord(record), writeCtx(opts));
    const entry = reshapeOne(backend, result);
    notifySaved(entry.path, id, opts);
    return entry;
  }

  /** A save the user answered with the file's own version leaves the file as it
   *  is: only its history is another. */
  function notifySaved(path: string, id: string, opts: WriteOptions | undefined): void {
    notifyChange(path, answerOf(opts) === "theirs" ? { id, bookkeeping: true } : { id });
  }

  // Preserve metadata extensions on record literals without imposing an index signature.
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters
  async function patchById<R extends FileRecord>(
    id: string,
    partial: R,
    opts?: WriteOptions,
  ): Promise<FileEntry> {
    if (isListingId(id)) erofs("patchById", id);
    partial = normalizeWriteRecord(partial);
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
          isNoOpPatch(
            existing as Record<string, unknown> | null,
            partial as Record<string, unknown>,
          )
        ) {
          return reshapeOne(backend, existing);
        }
      } catch {
        /* fall through to the write */
      }
    }
    if (!backend.fs.patchById) throw new TypeError("Backend does not implement patchById");
    const result = await backend.fs.patchById(id, partial, writeCtx(opts));
    const entry = reshapeOne(backend, result);
    notifySaved(entry.path, id, opts);
    return entry;
  }

  async function removeById(id: string) {
    if (isListingId(id)) erofs("removeById", id);
    const backend = backendForId(id);
    if (!backend) return;
    // Capture path before delete so subscribers know what's gone.
    if (!backend.fs.statById) throw new TypeError("Backend does not implement statById");
    const rec = (await backend.fs.statById(id)) as FileEntry | null;
    if (!rec) return;
    const path = backend.path + (rec.path === "/" ? "" : String(rec.path));
    if (!backend.fs.removeById) throw new TypeError("Backend does not implement removeById");
    await backend.fs.removeById(id);
    notifyChange(path, { kind: "remove", id, untold: true });
  }

  // Rename or move within the same backend by id. `name` (and optionally
  // `parentId`) override the existing values. Id stays the same.
  async function renameById(
    id: string,
    { name, parentId, overwrite }: RenameOptions = {},
  ): Promise<FileEntry> {
    if (isListingId(id)) erofs("renameById", id);
    const backend = backendForId(id);
    if (!backend) throw new Error("ENOENT: id " + id);
    if (parentId && backendForId(parentId) !== backend)
      throw new YoreError(`EXDEV: ${id} can't be moved to another place's folder`, "EXDEV");
    if (!backend.fs.statById) throw new TypeError("Backend does not implement statById");
    const before = (await backend.fs.statById(id)) as FileEntry | null;
    if (!before) throw new Error("ENOENT: id " + id);
    const beforePath = backend.path + (before.path === "/" ? "" : String(before.path));
    if (!backend.fs.renameById) throw new TypeError("Backend does not implement renameById");
    const after = await backend.fs.renameById(id, {
      name,
      parentId,
      overwrite: overwrite === true,
    });
    const entry = reshapeOne(backend, after);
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
  // Backed by the userFS `versions` store (see sdk/system/files/internal/user-fs.js header).
  // Backends opt in by implementing listVersionsById / readVersionById /
  // restoreVersionById / deleteVersionById; everything else reports an
  // empty history. Capture is automatic inside the backend's write paths
  // — these entry points only read/restore/delete what's already there.

  async function listVersionsById(id: string): Promise<VersionListRow[]> {
    if (isListingId(id)) return [];
    const backend = backendForId(id);
    if (!backend || typeof backend.fs.listVersionsById !== "function") return [];
    return backend.fs.listVersionsById(id);
  }

  async function listVersions(path: string): Promise<VersionListRow[]> {
    const s = await stat(normalize(path));
    if (!s) throw new Error("ENOENT: " + path);
    return listVersionsById(s.id as string);
  }

  // Full version row ({ vid, recordId, ts, size, snapshot }) or null.
  async function readVersionById(id: string, vid: number): Promise<VersionRow | null> {
    if (isListingId(id)) return null;
    const backend = backendForId(id);
    if (!backend || typeof backend.fs.readVersionById !== "function") return null;
    return backend.fs.readVersionById(id, vid);
  }

  // Restore a version's content onto the live record (the pre-restore
  // state is captured as a new version first, so this is undoable).
  async function restoreVersionById(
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
    const entry = reshapeOne(backend, result);
    notifyChange(entry.path, { id });
    return entry;
  }

  async function deleteVersionById(id: string, vid: number) {
    if (isListingId(id)) erofs("deleteVersion", id);
    const backend = backendForId(id);
    if (!backend || typeof backend.fs.deleteVersionById !== "function") return;
    await backend.fs.deleteVersionById(id, vid);
    await notifyHistory(id);
  }

  async function clearVersionsById(id: string): Promise<void> {
    if (isListingId(id)) return;
    const backend = backendForId(id);
    if (!backend?.fs.clearVersionsById) return;
    await backend.fs.clearVersionsById(id);
    await notifyHistory(id);
  }

  async function clearAllVersions(): Promise<void> {
    for (const { fs } of MOUNTS)
      for (const id of (await fs.clearAllVersions?.()) ?? []) await notifyHistory(id);
  }

  async function historyUsage(): Promise<HistoryUsage | null> {
    const kept: HistoryUsage[] = [];
    for (const { fs, path: top } of MOUNTS) {
      const usage = await fs.historyUsage?.();
      if (!usage) continue;
      const files = usage.files.map((file) => ({ ...file, path: top + file.path }));
      kept.push({ ...usage, files });
    }
    if (kept.length === 0) return null;
    return {
      bytes: kept.reduce((sum, { bytes }) => sum + bytes, 0),
      namedBytes: kept.reduce((sum, { namedBytes }) => sum + namedBytes, 0),
      limit: null,
      files: kept.flatMap(({ files }) => files).sort((a, b) => b.bytes - a.bytes),
    };
  }

  const homeFs = () => MOUNTS.find(({ path }) => path === "/Home")?.fs;

  /** What belongs to no folder of Home any more (leftovers.ts); null where there
   *  can be nothing of the kind. */
  async function leftovers(): Promise<readonly Leftover[] | null> {
    return (await homeFs()?.leftovers?.()) ?? null;
  }

  /** Puts them, by their ids, into a new folder in the Trash. Its path, or null
   *  when there was nothing to put there. */
  async function trashLeftovers(ids: readonly string[]): Promise<string | null> {
    const fs = homeFs();
    if (!fs?.adoptLeftovers || ids.length === 0) return null;
    const made = `${TRASH}/${await uniqueName(TRASH, "Left over from deleted folders")}`;
    await write(made, { type: "folder", ...LEFT_OVER });
    /** Whether anything went in; the folder goes again if nothing did. */
    const settle = async () => {
      const { length } = await list(made, { hidden: true });
      if (length === 0) await remove(made);
      else notifyChange(made);
      return length > 0;
    };
    try {
      await fs.adoptLeftovers(ids, made.slice("/Home".length));
    } catch (error) {
      // What stopped it is what the user is told.
      await settle().catch((after: unknown) => {
        console.warn("[vfs] leftovers:", after);
      });
      throw error;
    }
    return (await settle()) ? made : null;
  }

  async function deleteLeftovers(ids: readonly string[]): Promise<void> {
    await homeFs()?.deleteLeftovers?.(ids);
  }

  /** Only where a file's versions outlive it: not on Yore's own disk. */
  function restoreGoneFile(id: string, _path: string): Promise<FileEntry> {
    return Promise.reject(new Error("ENOENT: id " + id));
  }

  // Path lookup for a held id. Returns the full path (with mount prefix)
  // or null if the id is gone.
  async function pathFor(id: string): Promise<string | null> {
    if (isListingId(id)) return id.slice("listing:".length);
    const backend = backendForId(id);
    if (!backend) return null;
    if (!backend.fs.pathFor) throw new TypeError("Backend does not implement pathFor");
    const sub = await backend.fs.pathFor(id);
    if (sub == null) return null;
    return backend.path + (sub === "/" ? "" : sub);
  }

  // ── Aliases ──────────────────────────────────────────────────────────

  // Preserve metadata extensions on record literals without imposing an index signature.
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters
  async function mkAlias<R extends FileRecord>(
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
  async function resolveAlias(path: string, limit = 8): Promise<FileEntry | null> {
    let cur = await stat(path);
    while (cur && cur.type === "alias" && limit-- > 0) {
      cur = cur.target ? await stat(cur.target) : null;
    }
    return cur;
  }

  // ── Trash ────────────────────────────────────────────────────────────
  // Trashing preserves the original path inside the trash entry so restore
  // works. Naming under /Home/Trash uses the original basename; if a
  // collision occurs we suffix " (N)".

  const TRASH = "/Home/Trash";

  async function uniqueName(parent: string, base: string): Promise<string> {
    let candidate = base;
    let n = 1;
    while (await stat(parent + "/" + candidate)) {
      n++;
      candidate = base.includes(".")
        ? base.replace(/(\.[^.]+)$/, ` (${String(n)})$1`)
        : base + ` (${String(n)})`;
    }
    return candidate;
  }

  // `was`: where the item goes back to, and what it is called in the Trash,
  // when a program has renamed it on the way.
  async function moveToTrash(
    path: string,
    was = path,
    item: ItemOptions = {},
    seen?: SeenPlace,
  ): Promise<string> {
    path = normalize(path);
    was = normalize(was);
    const rec = await read(path);
    requireItem(item.id, rec, path);
    if (isInTrash(path, TRASH)) return path;
    const base = basename(was);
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
    await move(path, dst, {}, seen);
    try {
      await patch(dst, { icon, originalPath: was }, { bookkeeping: true });
    } catch (error) {
      // The storage may be full. An item that can't say where it came from goes
      // back there, and only one that can't do that either stays in the Trash.
      const isBack = await move(dst, path).then(
        () => true,
        () => false,
      );
      if (isBack) throw error;
      console.warn("[vfs] the Trash does not know where an item came from:", error);
    }
    return dst;
  }

  async function restoreFromTrash(trashPath: string): Promise<string> {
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

  // ── What was seen before ─────────────────────────────────────────────
  async function sightOf(path: string): Promise<Sight> {
    path = normalize(path);
    return sighted(path, await stat(dirname(path)), await stat(path));
  }

  function sighted(path: string, folder: FileEntry | null, item: FileEntry | null): Sight {
    const isFolder = item?.type === "folder";
    const isThis = (now: FileEntry | null) =>
      now?.id === item?.id && (isFolder || now?.modifiedAt === item?.modifiedAt);
    /** What it is checked for as it is changed. Only the user's own files are
     *  changed in one step with that; elsewhere it is looked at just before. */
    async function seen(): Promise<SeenPlace | undefined> {
      const parentId = folder?.id;
      if (!folder || !parentId) throw new YoreError(`ENOENT: ${dirname(path)}`, "ENOENT");
      if (writableBackend("change", path).fs === userFs) {
        const { id, modifiedAt } = item ?? {};
        return { record: id && modifiedAt !== undefined ? { id, modifiedAt } : null, parentId };
      }
      if (!isThis(await stat(path))) throw notAsSeen(path);
      return undefined;
    }
    const put = async (record: object) => {
      const over = await seen();
      const backend = writableBackend("write", path);
      if (!backend.fs.write) throw new TypeError("Backend does not implement write");
      const result = await backend.fs.write(subPathFor(backend, path), record, { over });
      notifyChange(path, { id: reshapeOne(backend, result).id });
    };
    return {
      item: item && {
        type: isFolder ? "folder" : "file",
        size: item.size,
        modifiedAt: item.modifiedAt,
        isLink: false,
      },
      hasFolder: folder?.type === "folder",
      isAt: async (at) => item !== null && isThis(await stat(at)),
      write: live((blob) =>
        put(normalizeWriteRecord({ type: "file", mime: "application/octet-stream", blob })),
      ),
      mkdir: live(async () => {
        if (item) throw notAsSeen(path);
        await put({ type: "folder" });
      }),
      rename: live(async (name) => {
        const to = `${dirname(path)}/${name}`;
        const there = await move(path, to, {}, await seen());
        return { left: sighted(path, folder, null), there: sighted(to, folder, there) };
      }),
      moveToTrash: live(async (inside) => {
        const trashed = await moveToTrash(path, path, {}, await seen());
        // A folder goes with what is in it by then.
        if (!isFolder || (await hasOnlySeen(trashed, inside, listAll).catch(() => false))) return;
        await move(trashed, path)
          .then(() => patch(path, { originalPath: null }, { bookkeeping: true }))
          .catch((error: unknown) => {
            console.warn(`[vfs] ${path} was changed, and is in the Trash:`, error);
          });
        throw notAsSeen(path);
      }),
    };
  }
  const listAll = (path: string) => list(path, { hidden: true });

  async function emptyTrash(): Promise<void> {
    const items = await list(TRASH);
    for (const it of items) await remove(it.path as string);
  }

  // ── Init / default seed ──────────────────────────────────────────────
  // Idempotent: ensures the user folders exist + seeds /Home/Desktop on
  // first boot. Subsequent boots leave the desktop alone, even if the
  // registry changed (new apps surface only via the Start menu).

  // Always go through mkdir (which routes to the backend's idempotent
  // mkdir). Gating on stat() would skip mkdir for synthetic intermediate
  // folders that the dispatcher reports as existing even though the
  // backend has no record for them, leaving subsequent ensureFolder calls
  // on children to ENOENT on the missing parent in the backend.
  async function ensureFolder(path: string, opts?: MkdirOptions) {
    await mkdir(path, opts);
  }

  // Shorthand for the composited "folder containing app X" icon spec.
  // Exported so each app can stamp its own data folder on launch via
  // mkdir(path, { icon: appFolderIcon('px-X') }) — see /Home/Library and
  // /Home/Documents subfolders owned by Mail, Calendar, Cards, Stickies,
  // and the document apps. The seed below stays out of per-app layout.
  async function init() {
    await userFs.init();
    await ensureFolder("/Home/Desktop", { icon: appFolderIcon("px-grid-2x2") });
    await ensureFolder("/Home/Documents", { icon: appFolderIcon("px-file-text") });
    await ensureFolder("/Home/Music", { icon: appFolderIcon("px-music") });
    await ensureFolder("/Home/Movies", { icon: appFolderIcon("px-video") });
    await ensureFolder("/Home/Games", { icon: appFolderIcon("px-gamepad") });
    await ensureFolder("/Home/Shared", { icon: appFolderIcon("px-users") });
    await ensureFolder("/Home/Sync", { icon: appFolderIcon("px-sync") });
    await ensureFolder("/Home/Trash", { icon: { base: "px-trash" } });
    // /Home/Library — conventional umbrella for app data (one folder per
    // app id, appDataFolder(id)) plus the taskbar's pinned-app list. It is normal
    // user-owned /Home content: Filer may rename, move, or delete anything in
    // it. The folder remains conventionally hidden from PC's top-level view.
    //
    // App-owned subfolders here (Library/mail, Library/page, …) are NOT
    // seeded — each owning app creates and icons its own folder on launch
    // via mkdir(path, { icon: appFolderIcon('px-X') }). Existing users
    // see their folder icon update on the next launch of each app.
    await ensureFolder("/Home/Library", { icon: appFolderIcon("px-library") });
    const libraryIcon = toVfsIcon((await stat("/Home/Library"))?.icon);
    if (libraryIcon?.base === "px-library" && !libraryIcon.inside) {
      await patch("/Home/Library", { icon: appFolderIcon("px-library") });
    }
    // Launcher + Startup are system-owned (populated by system-defaults,
    // not a single app), so they're seeded here with their icons.
    await ensureFolder(vfsAppDataFolder("launcher"), { icon: appFolderIcon("px-zap") });
    await ensureFolder(vfsAppDataFolder("startup"), { icon: appFolderIcon("px-power") });
    // One-time cleanup: the original net-fs model exposed a single hard-
    // coded `/Home/Drop Box` as the writable inbox. The current model
    // (per-host sharedPaths, default `/Shared`) has replaced it. If the
    // legacy folder exists and is empty, drop it. Non-empty Drop Boxes
    // are left alone so the user can rescue anything inside.
    try {
      const items = await list("/Home/Drop Box");
      if (items.length === 0) await remove("/Home/Drop Box");
    } catch {
      /* never existed — fine */
    }
  }

  // Convenience aggregate for callers that want the whole API as one object.
  const windowSessions = new WeakMap<Window, Map<string, string>>();
  const liveSessions = new Set<FileSession>();
  let stopSuspend: (() => void) | null = null;
  async function endSessions() {
    const results = await Promise.allSettled([...liveSessions].map((session) => session.end()));
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason as unknown] : [],
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "File session cleanup failed");
  }
  function isUserReadOnly(path: string): boolean {
    return userReadOnly(path);
  }
  async function exists(path: string): Promise<boolean> {
    return (await stat(path).catch(() => null)) !== null;
  }
  async function readText(path: string): Promise<string> {
    return (await readBlob(path)).text();
  }
  async function writeText(path: string, text: string, opts?: WriteOptions): Promise<FileEntry> {
    return write(path, { type: "txt", creator: "script", body: text }, opts);
  }
  async function writeBlob(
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
  function mimeForPath(path: string): string {
    const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
    return (ext && MIME_BY_EXT[ext]) || "application/octet-stream";
  }
  function writeCtx(opts?: WriteOptions): WriteCtx | undefined {
    if (!opts) return undefined;
    const win = opts.window;
    const table = win ? windowSessions.get(win) : undefined;
    const source = win?.app() ?? undefined;
    return {
      session: opts.session ?? null,
      ...(table ? { sessionFor: (id: string) => table.get(id) } : {}),
      ...(source ? { source } : {}),
      ...rewordContext(opts),
      ...changeContext(opts),
    };
  }
  async function notifyHistory(id: string) {
    const path = await pathFor(id).catch(() => null);
    if (path) notifyChange(path, { id, bookkeeping: true });
  }
  function sessionBackend(id: string) {
    if (isListingId(id)) return null;
    const backend = backendForId(id);
    return backend && typeof backend.fs.beginSessionById === "function" ? backend : null;
  }
  async function checkpointById(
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
  async function checkpoint(
    path: string,
    opts?: CheckpointOptions,
  ): Promise<VersionListRow | null> {
    const s = await stat(normalize(path));
    if (!s) throw new Error("ENOENT: " + path);
    return checkpointById(s.id as string, opts);
  }
  async function labelVersionById(id: string, vid: number, label: string): Promise<VersionListRow> {
    if (isListingId(id)) erofs("labelVersion", id);
    const backend = backendForId(id);
    if (!backend || typeof backend.fs.labelVersionById !== "function") {
      throw new Error("ENOENT: version " + String(vid) + " of id " + id);
    }
    const row = await backend.fs.labelVersionById(id, vid, label);
    await notifyHistory(id);
    return row;
  }
  async function labelVersion(path: string, vid: number, label: string) {
    const s = await stat(normalize(path));
    if (!s) throw new Error("ENOENT: " + path);
    return labelVersionById(s.id as string, vid, label);
  }
  async function listSessionsById(id: string): Promise<SessionInfo[]> {
    const backend = sessionBackend(id);
    if (!backend) return [];
    if (!backend.fs.listSessionsById)
      throw new TypeError("Backend does not implement listSessionsById");
    return backend.fs.listSessionsById(id);
  }
  async function listSessions(path: string): Promise<SessionInfo[]> {
    const s = await stat(normalize(path));
    if (!s) throw new Error("ENOENT: " + path);
    return listSessionsById(s.id as string);
  }
  async function beginSessionById(id: string, opts?: SessionOptions): Promise<FileSession> {
    const backend = sessionBackend(id);
    if (!backend) throw new YoreError(`No history for ${id}`, "ENOTSUP");
    const win = opts?.window ?? null;
    const app = opts?.app ?? win?.app() ?? "script";
    const participantsFromHost = options.participants?.() ?? [];
    const participants = opts?.participants ?? participantsFromHost;
    if (!backend.fs.beginSessionById)
      throw new TypeError("Backend does not implement beginSessionById");
    const info = await backend.fs.beginSessionById(id, { app, participants });
    const session = createFileSession(info.sid, id, {
      checkpoint: live(async (opts) => {
        if (!backend.fs.checkpointById)
          throw new TypeError("Backend does not implement checkpointById");
        const row = await backend.fs.checkpointById(id, opts?.label ?? null);
        if (MOUNTS.includes(backend)) await notifyHistory(id);
        return row;
      }),
      addParticipants: live(async (people) => {
        await backend.fs.addSessionParticipants?.(info.sid, people);
      }),
      end: async () => {
        const table = win ? windowSessions.get(win) : undefined;
        if (table?.get(id) === info.sid) table.delete(id);
        try {
          await backend.fs.endSession?.(info.sid);
          if (MOUNTS.includes(backend)) await notifyHistory(id);
        } finally {
          liveSessions.delete(session);
        }
      },
    });
    if (win) {
      let table = windowSessions.get(win);
      if (!table) windowSessions.set(win, (table = new Map<string, string>()));
      table.set(id, info.sid);
    }
    liveSessions.add(session);
    if (!stopSuspend && options.onSuspend)
      stopSuspend = options.onSuspend(() => {
        void endSessions().catch((error: unknown) => {
          console.error("[vfs] session suspension failed:", error);
        });
      });
    await notifyHistory(id);
    return session;
  }
  async function beginSession(path: string, opts?: SessionOptions): Promise<FileSession> {
    const s = await stat(normalize(path));
    if (!s) throw new Error("ENOENT: " + path);
    return beginSessionById(s.id as string, opts);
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
  const vfs = {
    isUserReadOnly,
    exists,
    readText,
    readTexts,
    writeText,
    writeBlob,
    checkpointById,
    checkpoint,
    labelVersionById,
    labelVersion,
    listSessionsById,
    listSessions,
    beginSessionById,
    beginSession,
    init,
    list,
    stat,
    read,
    readBlob,
    openReadSource,
    readURL,
    readFork,
    isElsewhere,
    readHead,
    thumbnail,
    isWritablePath,
    mount,
    unmount,
    isEjectable,
    write,
    openWrite,
    storageQuotaShortfall,
    mkdir,
    patch,
    move,
    rename,
    remove,
    copy,
    mkAlias,
    resolveAlias,
    moveToTrash,
    restoreFromTrash,
    emptyTrash,
    sightOf,
    watch,
    invalidate,
    // Id-keyed: editors hold these across renames.
    statById,
    readById,
    writeById,
    patchById,
    removeById,
    renameById,
    pathFor,
    // Version history.
    listVersions,
    listVersionsById,
    readVersionById,
    restoreVersionById,
    deleteVersionById,
    clearVersionsById,
    clearAllVersions,
    historyUsage,
    leftovers,
    trashLeftovers,
    deleteLeftovers,
    restoreGoneFile,
  };

  let disposed = false;
  let disposePromise: Promise<void> | null = null;
  const activeOperations = new Set<Promise<unknown>>();
  const assertLive = () => {
    if (disposed) throw new Error("VFS instance is disposed");
  };
  const live =
    <Args extends unknown[], Result>(operation: (...args: Args) => Result) =>
    (...args: Args): Result => {
      assertLive();
      let finishOwnership!: () => void;
      const ownership = new Promise<void>((resolve) => {
        finishOwnership = resolve;
      });
      activeOperations.add(ownership);
      const releaseOwnership = () => {
        activeOperations.delete(ownership);
        finishOwnership();
      };
      try {
        const result = operation(...args);
        if (!result || typeof (result as unknown as PromiseLike<unknown>).then !== "function") {
          releaseOwnership();
          return result;
        }
        return Promise.resolve(result).finally(releaseOwnership) as Result;
      } catch (error) {
        releaseOwnership();
        throw error;
      }
    };

  const exposed = Object.freeze({
    isUserReadOnly: live(vfs.isUserReadOnly),
    exists: live(vfs.exists),
    readText: live(vfs.readText),
    readTexts: live(vfs.readTexts),
    writeText: live(vfs.writeText),
    writeBlob: live(vfs.writeBlob),
    checkpointById: live(vfs.checkpointById),
    checkpoint: live(vfs.checkpoint),
    labelVersionById: live(vfs.labelVersionById),
    labelVersion: live(vfs.labelVersion),
    listSessionsById: live(vfs.listSessionsById),
    listSessions: live(vfs.listSessions),
    beginSessionById: live(vfs.beginSessionById),
    beginSession: live(vfs.beginSession),
    init: live(vfs.init),
    list: live(vfs.list),
    stat: live(vfs.stat),
    read: live(vfs.read),
    readBlob: live(vfs.readBlob),
    openReadSource: live(vfs.openReadSource),
    readURL: live(vfs.readURL),
    readFork: live(vfs.readFork),
    isElsewhere: live(vfs.isElsewhere),
    readHead: live(vfs.readHead),
    thumbnail: live(vfs.thumbnail),
    isWritablePath: live(vfs.isWritablePath),
    isSharedPath: live(isSharedPath),
    listMounts: live(listMounts),
    mount: live(vfs.mount),
    unmount: live(vfs.unmount),
    isEjectable: live(vfs.isEjectable),
    write: live(vfs.write),
    openWrite: live(vfs.openWrite),
    storageQuotaShortfall: live(vfs.storageQuotaShortfall),
    mkdir: live(vfs.mkdir),
    patch: live(vfs.patch),
    move: live(vfs.move),
    rename: live(vfs.rename),
    remove: live(vfs.remove),
    copy: live(vfs.copy),
    mkAlias: live(vfs.mkAlias),
    resolveAlias: live(vfs.resolveAlias),
    moveToTrash: live(vfs.moveToTrash),
    restoreFromTrash: live(vfs.restoreFromTrash),
    emptyTrash: live(vfs.emptyTrash),
    sightOf: live(vfs.sightOf),
    uniqueName: live(uniqueName),
    watch: live(vfs.watch),
    invalidate: live(vfs.invalidate),
    statById: live(vfs.statById),
    readById: live(vfs.readById),
    writeById: live(vfs.writeById),
    patchById: live(vfs.patchById),
    removeById: live(vfs.removeById),
    renameById: live(vfs.renameById),
    pathFor: live(vfs.pathFor),
    folder: vfsFolder,
    appDataFolder: vfsAppDataFolder,
    /** The folder every app's data folder is in (`appDataFolder(id)` is
     *  `<root>/<id>`): internal, for an app worker's synchronous answers. */
    appDataRoot: vfsAppDataRoot,
    listVersions: live(vfs.listVersions),
    listVersionsById: live(vfs.listVersionsById),
    readVersionById: live(vfs.readVersionById),
    restoreVersionById: live(vfs.restoreVersionById),
    deleteVersionById: live(vfs.deleteVersionById),
    clearVersionsById: live(vfs.clearVersionsById),
    clearAllVersions: live(vfs.clearAllVersions),
    historyUsage: live(vfs.historyUsage),
    leftovers: live(vfs.leftovers),
    trashLeftovers: live(vfs.trashLeftovers),
    deleteLeftovers: live(vfs.deleteLeftovers),
    restoreGoneFile: live(vfs.restoreGoneFile),
    dispose() {
      if (disposePromise) return disposePromise;
      disposed = true;
      subscribers.clear();
      disposePromise = Promise.resolve().then(async () => {
        const failures: unknown[] = [];
        // Every admitted operation publishes its ownership ticket before it
        // can call observable code. With admission closed above, this drain
        // covers the complete set of operations that can still create URLs,
        // writers, or mounts.
        await Promise.allSettled(activeOperations);
        try {
          stopSuspend?.();
        } catch (error) {
          failures.push(error);
        }
        stopSuspend = null;
        try {
          await endSessions();
        } catch (error) {
          failures.push(error);
        }
        const writers = await Promise.allSettled(
          [...liveWriters.values()].map((writer) => promiseFrom(() => writer.close())),
        );
        for (const result of writers)
          if (result.status === "rejected") failures.push(result.reason);
        for (const { lease, timer } of liveUrls.values()) {
          if (timer) clearTimeout(timer);
          try {
            lease.release();
          } catch (error) {
            failures.push(error);
          }
        }
        liveUrls.clear();
        // Snapshot only after admitted operations and writers have drained:
        // a synchronous mount accepted before disposal owns its backend even
        // when its notification callback initiates disposal reentrantly.
        const backends = new Set(MOUNTS.map(({ fs }) => fs));
        const backendResults = await Promise.allSettled(
          [...backends].map(async (backend) => backend.dispose?.()),
        );
        for (const result of backendResults)
          if (result.status === "rejected") failures.push(result.reason);
        if (failures.length) throw new AggregateError(failures, "VFS instance disposal failed");
      });
      return disposePromise;
    },
  });
  return exposed;
}

export type VfsInstance = ReturnType<typeof createVfsInstance>;
export type AppVfs = Omit<
  VfsInstance,
  "init" | "dispose" | "mount" | "invalidate" | "sightOf" | "isElsewhere" | "readHead" | "thumbnail"
> &
  Partial<Pick<VfsInstance, "isElsewhere" | "readHead" | "thumbnail">>;

/** Project the existing VFS vocabulary into the app-facing capability. The
 * owning composition retains init/dispose; those properties do not exist on
 * the returned object (this is not merely a TypeScript omission). */
export function applicationVfs(instance: VfsInstance): AppVfs {
  const {
    init: _init,
    dispose: _dispose,
    mount: _mount,
    invalidate: _invalidate,
    sightOf: _sightOf,
    ...operations
  } = instance;
  return Object.freeze(operations);
}
