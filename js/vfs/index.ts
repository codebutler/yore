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

import { appsByCategory } from "../app-registry.ts";
import { userFS, type VersionListRow, type VersionRow } from "./user-fs.ts";
import { staticFs } from "./static-fs.ts";
import { netFS } from "../net-fs/index.ts";
import { appEntries, wpEntry, saverEntry, type VfsEntry } from "./entries.ts";
import { getSharedPathsSync } from "../net-fs/identity.ts";
import { createVfsBroadcast } from "./broadcast.ts";
import {
  createWriter,
  recordParts,
  coalesceBlob,
  type OpenWriteOpts,
  type VfsWriter,
} from "./open-write.ts";
export type { OpenWriteOpts, VfsWriter } from "./open-write.ts";
export { recordParts, coalesceBlob, partsByteLength, truncateParts } from "./open-write.ts";

// ── Types ────────────────────────────────────────────────────────────

type Xattrs = Record<string, unknown>;

// Structural surface of a mounted backend. Declared with method syntax
// (bivariant params) so the loosely-typed legacy backends still assign;
// everything beyond list/stat is optional — read-only backends omit the
// write half, and the dispatcher's typeof/EROFS gates guarantee presence
// before dispatch (the non-null assertions at those call sites are the
// type-level restatement of that invariant). Records come back as
// `object` (each backend keeps its own record type); reshape() is the
// single place they're widened to VfsEntry.
type BackendFs = {
  name?: string;
  readOnly?: boolean;
  init?(): Promise<void>;
  list(sub: string): Promise<Array<object | null>>;
  stat(sub: string): Promise<object | null | undefined>;
  read?(sub: string): Promise<object>;
  readBlob?(sub: string): Promise<Blob>;
  write?(sub: string, record: object): Promise<object | null>;
  mkdir?(sub: string, opts?: object): Promise<object | null>;
  patch?(sub: string, partial: object): Promise<object | null>;
  remove?(sub: string): Promise<void>;
  move?(srcSub: string, dstSub: string): Promise<object | null>;
  isWritablePath?(sub: string): boolean;
  xattrsFor?(sub: string): Xattrs | null;
  ownsId?(id: string): boolean;
  statById?(id: string): Promise<object | null>;
  readById?(id: string): Promise<object>;
  writeById?(id: string, record: object): Promise<object | null>;
  patchById?(id: string, partial: object): Promise<object | null>;
  removeById?(id: string): Promise<void>;
  renameById?(
    id: string,
    opts?: { name?: string; parentId?: string | null },
  ): Promise<object | null>;
  pathFor?(id: string): Promise<string | null>;
  listVersionsById?(id: string): Promise<VersionListRow[]>;
  readVersionById?(id: string, vid: number): Promise<VersionRow | null>;
  restoreVersionById?(id: string, vid: number): Promise<object | null>;
  deleteVersionById?(id: string, vid: number): Promise<void>;
};

type Mount = { path: string; fs: BackendFs; xattrs?: Record<string, Xattrs>; removable?: boolean };

// The change events subscribers receive (see notifyChange below).
type VfsEvent = {
  path?: string;
  kind?: string;
  id?: string;
  from?: string;
  to?: string;
  fromId?: string;
  toId?: string;
};
// Bivariance hack: listeners annotated with narrower event shapes at
// their own call sites must stay assignable.
type VfsListener = { fire(evt: VfsEvent): unknown }["fire"];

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
const MOUNTS: Mount[] = [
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

  // ── /Neighbors — remote peers' filesystems via P2P (js/net-fs/). The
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

// ── Dynamic mounts ───────────────────────────────────────────────────
// Removable volumes (mounted ISO images today) attach and detach at
// runtime. They live in the same MOUNTS table as the fixed mounts, so
// the dispatcher needs no special casing — a mounted disc at /<name>
// shows up in the root listing via derivedFolders like any other mount.
// `removable: true` marks the entry ejectable; isEjectable() is the
// shell's gate for showing an Eject menu item.

export function mount(
  path: string,
  fs: BackendFs,
  { xattrs, removable = true }: { xattrs?: Record<string, Xattrs>; removable?: boolean } = {},
) {
  path = normalize(path);
  if (backendFor(path) || mountsUnder(path).length > 0) {
    const err = new Error("EEXIST: mount point busy: " + path);
    err.code = "EEXIST";
    throw err;
  }
  MOUNTS.push({ path, fs, xattrs, removable });
  notifyChange(path, { kind: "mount" });
}

export function unmount(path: string) {
  path = normalize(path);
  const i = MOUNTS.findIndex((m) => m.path === path && m.removable);
  if (i < 0) {
    const err = new Error("EINVAL: not an ejectable mount: " + path);
    err.code = "EINVAL";
    throw err;
  }
  MOUNTS.splice(i, 1);
  notifyChange(path, { kind: "unmount" });
}

export function isEjectable(path: string) {
  if (typeof path !== "string") return false;
  const p = normalize(path);
  return MOUNTS.some((m) => m.path === p && m.removable);
}

// Xattrs for the synthesized root listing (`/`) — which has no mount of
// its own, just the four mount-point rows under it.
const ROOT_XATTRS = { icon: "px-computer" };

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

export function listMounts() {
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

const subscribers = new Set<{ prefix: string; fn: VfsListener }>();
const postBroadcast = createVfsBroadcast(
  typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("yore-vfs"),
  (event) => notifyChange(event.path, event, true),
);

export function subscribe(prefix: string, fn: VfsListener) {
  const entry = { prefix, fn };
  subscribers.add(entry);
  return () => subscribers.delete(entry);
}

// External hook for backend-driven changes (e.g. netFS's peer roster
// gaining/losing entries → /Neighbors's listing changes without any
// userFS write). Calls every subscriber whose prefix matches.
export function invalidate(path: string, extra: VfsEvent = {}) {
  notifyChange(path, extra);
}

// Notify subscribers of a change. `extra` (optional) is merged into the
// event payload so callers can distinguish kinds. Modern subscribers
// look at `id` (the inode) for rename-tolerant tracking; `kind: 'move'`
// events carry both fromId/toId (same inode) for legacy bandaid code.
function notifyChange(path: string, extra: VfsEvent = {}, remoteTab = false) {
  for (const s of subscribers) {
    if (path.startsWith(s.prefix)) {
      try {
        s.fn({ path, ...extra });
      } catch (e) {
        console.error("[vfs] subscriber:", e);
      }
    }
  }
  if (!remoteTab) postBroadcast({ path, ...extra });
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
  const seen = new Map<string, VfsEntry>();
  for (const m of mountsUnder(path)) {
    const firstSeg = m.path.slice(prefix.length).split("/")[0];
    if (!seen.has(firstSeg)) {
      const full = prefix + firstSeg;
      // The synthesized row represents the child mount's root from the
      // parent's perspective — its xattrs come from that mount.
      seen.set(firstSeg, {
        type: "folder",
        name: firstSeg,
        path: full,
        ...mountXattrs(m, "/"),
      });
    }
  }
  return [...seen.values()];
}

function mergeDerived(path: string, ownChildren: VfsEntry[]) {
  const subs = derivedFolders(path);
  if (subs.length === 0) return ownChildren;
  const names = new Set(ownChildren.map((e) => e.name));
  return [...ownChildren, ...subs.filter((s) => !names.has(s.name))];
}

function erofs(op: string, path: string): never {
  const err = new Error("EROFS: cannot " + op + " " + path + " (read-only mount)");
  err.code = "EROFS";
  throw err;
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
    const r = r0 as VfsEntry & { path: string };
    const sub = r.path;
    const writable = checker ? !!checker(sub) : true;
    const fullPath = backend.path + (r.path === "/" ? "" : r.path);
    // Mount-level xattrs overlay backend-stored folders (e.g. /Home
    // root inode has no icon in IDB) — apply only fields the record
    // didn't already declare so a user-customized xattr wins.
    const overlay = r.type === "folder" ? mountXattrs(backend, sub) : null;
    const fill = overlay ? overlayMissing(r, overlay) : null;
    return {
      ...r,
      path: fullPath,
      parent: r.parent != null ? backend.path + (r.parent === "/" ? "" : r.parent) : undefined,
      writable,
      ...fill,
    };
  });
}

// Return only the keys of `overlay` that `r` doesn't already declare —
// i.e. the xattrs we should fill in from the mount-level config without
// stomping anything the backend record already stamped.
function overlayMissing(r: VfsEntry, overlay: Xattrs) {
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
function withListingId(e: VfsEntry) {
  if (!e) return e;
  const next = e.id ? e : { ...e, id: listingId(e.path) };
  return next.writable === undefined ? { ...next, writable: false } : next;
}

function subPathFor(backend: Mount, path: string) {
  const sub = path.slice(backend.path.length);
  return sub === "" ? "/" : sub;
}

// ── Public API: read ─────────────────────────────────────────────────

export async function list(path: string) {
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

export async function stat(path: string): Promise<VfsEntry | null> {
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
    if (rec) return reshape(backend, [rec])[0];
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

// System-managed subtrees the user must not edit directly through the
// shell (Filer/Desktop). Apps internal to grid (Mail, Calendar, Cards,
// the Trash machinery) write here via the raw VFS API — that path is
// unaffected. Only the user-facing surfaces (context menus, drag-drop)
// consult isUserReadOnly() and refuse the action.
const USER_READONLY_PREFIXES = ["/Home/Library", "/Home/Trash"];
// Carve-outs under USER_READONLY_PREFIXES that the user IS allowed to
// edit through the shell — these are app-managed locations whose
// "drop a file in" semantics we want to expose. /Home/Library/Startup
// is the only one today: the boot orchestrator opens every entry it
// finds there, so the user (or an app) can drop an alias in to make
// something auto-launch. /Home/Library/Scripts holds user-authored Wren
// scripts (Droplets/ is scanned at boot by js/scripting/droplets.js) —
// the user manages those files directly in Filer. /Home/Library/Discs
// holds installed disc-package .iso files (issue #288); the user deletes
// one in Filer to uninstall that package, so it must be user-writable
// through the shell even though Library otherwise isn't.
// /Home/Library/Machines holds Machines' downloaded OS disk images
// (issue #605, js/apps/machines/image-store.ts) — same deal as Discs:
// deleting an image's folder in Filer uninstalls it.
// /Home/Library/Mac is Executor's Mac disk (mirrored into the guest as
// vol:/mac) — the user drops classic Mac software into it via Filer, so
// it must stay shell-writable even though Library otherwise isn't.
const USER_WRITABLE_EXCEPTIONS = [
  "/Home/Library/Startup",
  "/Home/Library/Scripts",
  "/Home/Library/Discs",
  "/Home/Library/Machines",
  "/Home/Library/Mac",
];
export function isUserReadOnly(path: string) {
  if (typeof path !== "string") return false;
  if (USER_WRITABLE_EXCEPTIONS.some((p) => path === p || path.startsWith(p + "/"))) return false;
  return USER_READONLY_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
}

// True iff `path` can be written to (i.e. some backend mount covers it).
// Listing-mount-only paths (and intermediate synthetic folders) return
// false. Used by context menus to decide whether to show Rename / Move
// to Trash / New Folder / New Note.
//
// A backend can declare finer-grained policy via `isWritablePath(subPath)`
// — netFS declares only one-segment-deep files inside a peer's shared
// folder writable, for example.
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
export function isSharedPath(path: string) {
  if (!path) return false;
  const p = normalize(path);
  for (const rel of getSharedPathsSync()) {
    if (p === "/Home" + rel) return true;
  }
  return false;
}

export async function read(path: string) {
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

export async function write(path: string, record: object) {
  path = normalize(path);
  record = normalizeWriteRecord(record);
  // A whole-file `blob` write replaces any append-built `blobs` parts —
  // omit the key so the put doesn't keep a stale array.
  const r = record as { blob?: unknown; blobs?: unknown };
  if (r.blob instanceof Blob && !Array.isArray(r.blobs)) {
    const { blobs: _drop, ...rest } = r as { blobs?: unknown; [k: string]: unknown };
    record = rest;
  }
  const backend = writableBackend("write", path);
  const sub = subPathFor(backend, path);
  const result = await backend.fs.write!(sub, record);
  const entry = reshape(backend, [result])[0];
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
export async function openWrite(path: string, opts: OpenWriteOpts = {}): Promise<VfsWriter> {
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
        const blob = parts.length ? coalesceBlob(parts, meta.mime || mime) : new Blob([]);
        const rec: Record<string, unknown> = {
          type: "file",
          blob,
          mime: meta.mime || mime || "application/octet-stream",
          size: meta.size,
          origName: basename(path),
          versioning: meta.versioning,
        };
        // Keep parts for efficient further appends (Chrome reuses already-
        // persisted Blob handles on the next put).
        if (parts.length) rec.blobs = parts.slice();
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

// `opts` carries optional folder xattrs (currently just `icon`). On
// fresh creates they're stamped into the initial record; on existing
// folders that haven't been tagged yet, the dispatcher backfills them
// so users with pre-existing DBs pick up new icon assignments. An
// already-set icon is left alone — user customizations win.
export async function mkdir(path: string, opts?: { icon?: unknown }) {
  path = normalize(path);
  const backend = writableBackend("mkdir", path);
  const sub = subPathFor(backend, path);
  let result = await backend.fs.mkdir!(sub, opts);
  // Mount-root icon comes from mount xattrs (e.g. /Home → px-home). Don't
  // backfill a caller icon onto sub "/" — mkdirp loops over "/Home/…" used
  // to do that, and the old userFS.write("/") path minted a phantom
  // empty-named child under ROOT (blank Filer row / Home>Home tree).
  if (opts?.icon && sub !== "/" && !(result as VfsEntry | null)?.icon) {
    result = await backend.fs.patch!(sub, { icon: opts.icon });
  }
  const entry = reshape(backend, [result])[0];
  notifyChange(path, { id: entry.id });
  return entry;
}

export async function patch(path: string, partial: object) {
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
  const result = await backend.fs.patch!(sub, partial);
  const entry = reshape(backend, [result])[0];
  notifyChange(path, { id: entry.id });
  return entry;
}

export async function rename(srcPath: string, dstPath: string) {
  return move(srcPath, dstPath);
}

// Copy a single file from src to dst. Unlike move, copy works across
// mount boundaries — e.g. dragging a local file into /Neighbors/<peer>/Drop
// Box. Source need not be writable (read-only mounts are valid sources);
// destination must be writable.
export async function copy(srcPath: string, dstPath: string) {
  srcPath = normalize(srcPath);
  dstPath = normalize(dstPath);
  const rec = await stat(srcPath);
  if (!rec) {
    const err = new Error("ENOENT: " + srcPath);
    err.code = "ENOENT";
    throw err;
  }
  if (rec.type === "folder") {
    // Folder copy would require recursion. Not in scope yet.
    const err = new Error("EISDIR: cannot copy folders");
    err.code = "EISDIR";
    throw err;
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

export async function move(srcPath: string, dstPath: string) {
  srcPath = normalize(srcPath);
  dstPath = normalize(dstPath);
  const srcBackend = writableBackend("move from", srcPath);
  const dstBackend = writableBackend("move to", dstPath);
  if (srcBackend !== dstBackend) {
    // Cross-mount move would require copying the payload across backends.
    // Callers that want copy semantics catch the coded EXDEV and fall
    // back to copy() (see drop-action.js); failing loud here is better
    // than silently doing the wrong thing.
    const err = new Error(
      "EXDEV: cross-mount move not supported (" + srcPath + " → " + dstPath + ")",
    );
    err.code = "EXDEV";
    throw err;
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

function bodyToBlob(record: VfsEntry) {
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

// Read a named alternate stream from a record's `forks` bag (see the
// header of user-fs.js — e.g. the classic Mac resource fork at
// forks.rsrc). Returns the Blob, or null when the record has no such
// fork. Generic: the VFS knows only "named byte streams"; what a given
// fork name means is a VFS plugin's business (js/vfs/plugins.js).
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

export async function remove(path: string) {
  path = normalize(path);
  const backend = writableBackend("remove", path);
  const sub = subPathFor(backend, path);
  // Capture id before delete so subscribers can identify the gone record.
  const rec = (await backend.fs.stat(sub)) as VfsEntry | null;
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

export async function statById(id: string) {
  if (isListingId(id)) {
    const path = id.slice("listing:".length);
    return stat(path);
  }
  const backend = backendForId(id);
  if (!backend) return null;
  const rec = await backend.fs.statById!(id);
  return rec ? reshape(backend, [rec])[0] : null;
}

export async function readById(id: string) {
  const r = await statById(id);
  if (!r) throw new Error("ENOENT: id " + id);
  return r;
}

export async function writeById(id: string, record: object) {
  if (isListingId(id)) erofs("writeById", id);
  const backend = backendForId(id);
  if (!backend) throw new Error("ENOENT: id " + id);
  const result = await backend.fs.writeById!(id, record);
  const entry = reshape(backend, [result])[0];
  notifyChange(entry.path, { id });
  return entry;
}

export async function patchById(id: string, partial: object) {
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
  const result = await backend.fs.patchById!(id, partial);
  const entry = reshape(backend, [result])[0];
  notifyChange(entry.path, { id });
  return entry;
}

export async function removeById(id: string) {
  if (isListingId(id)) erofs("removeById", id);
  const backend = backendForId(id);
  if (!backend) return;
  // Capture path before delete so subscribers know what's gone.
  const rec = (await backend.fs.statById!(id)) as VfsEntry | null;
  if (!rec) return;
  const path = backend.path + (rec.path === "/" ? "" : rec.path);
  await backend.fs.removeById!(id);
  notifyChange(path, { kind: "remove", id });
}

// Rename or move within the same backend by id. `name` (and optionally
// `parentId`) override the existing values. Id stays the same.
export async function renameById(
  id: string,
  { name, parentId }: { name?: string; parentId?: string | null } = {},
) {
  if (isListingId(id)) erofs("renameById", id);
  const backend = backendForId(id);
  if (!backend) throw new Error("ENOENT: id " + id);
  const before = (await backend.fs.statById!(id)) as VfsEntry | null;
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
// Backed by the userFS `versions` store (see js/vfs/user-fs.js header).
// Backends opt in by implementing listVersionsById / readVersionById /
// restoreVersionById / deleteVersionById; everything else reports an
// empty history. Capture is automatic inside the backend's write paths
// — these entry points only read/restore/delete what's already there.

export async function listVersionsById(id: string) {
  if (isListingId(id)) return [];
  const backend = backendForId(id);
  if (!backend || typeof backend.fs.listVersionsById !== "function") return [];
  return backend.fs.listVersionsById(id);
}

export async function listVersions(path: string) {
  const s = await stat(normalize(path));
  if (!s) throw new Error("ENOENT: " + path);
  return listVersionsById(s.id as string);
}

// Full version row ({ vid, recordId, ts, size, snapshot }) or null.
export async function readVersionById(id: string, vid: number) {
  if (isListingId(id)) return null;
  const backend = backendForId(id);
  if (!backend || typeof backend.fs.readVersionById !== "function") return null;
  return backend.fs.readVersionById(id, vid);
}

// Restore a version's content onto the live record (the pre-restore
// state is captured as a new version first, so this is undoable).
export async function restoreVersionById(id: string, vid: number) {
  if (isListingId(id)) erofs("restoreVersion", id);
  const backend = backendForId(id);
  if (!backend || typeof backend.fs.restoreVersionById !== "function") {
    throw new Error("ENOENT: id " + id);
  }
  const result = await backend.fs.restoreVersionById(id, vid);
  const entry = reshape(backend, [result])[0];
  notifyChange(entry.path, { id });
  return entry;
}

export async function deleteVersionById(id: string, vid: number) {
  if (isListingId(id)) erofs("deleteVersion", id);
  const backend = backendForId(id);
  if (!backend || typeof backend.fs.deleteVersionById !== "function") return;
  await backend.fs.deleteVersionById(id, vid);
}

// Path lookup for a held id. Returns the full path (with mount prefix)
// or null if the id is gone.
export async function pathFor(id: string) {
  if (isListingId(id)) return id.slice("listing:".length);
  const backend = backendForId(id);
  if (!backend) return null;
  const sub = await backend.fs.pathFor!(id);
  if (sub == null) return null;
  return backend.path + (sub === "/" ? "" : sub);
}

// ── Aliases ──────────────────────────────────────────────────────────

export async function mkAlias(path: string, target: string, extra = {}) {
  path = normalize(path);
  if (!backendFor(path)) erofs("create alias at", path);
  return write(path, { type: "alias", target, ...extra });
}

// Walk an alias chain. Returns the final non-alias entry, or null if
// any link in the chain is missing.
export async function resolveAlias(path: string, limit = 8) {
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

const TRASH = "/Home/Trash";

export async function uniqueName(parent: string, base: string) {
  let candidate = base;
  let n = 1;
  while (await stat(parent + "/" + candidate)) {
    n++;
    candidate = base.includes(".") ? base.replace(/(\.[^.]+)$/, ` (${n})$1`) : base + ` (${n})`;
  }
  return candidate;
}

export async function moveToTrash(path: string) {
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
  await patch(dst, { icon, originalPath: path });
  return dst;
}

export async function restoreFromTrash(trashPath: string) {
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
  await patch(target, { originalPath: null });
  return target;
}

export async function emptyTrash() {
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
async function ensureFolder(
  path: string,
  opts?: { icon?: string | { base: string; inside: string } },
) {
  await mkdir(path, opts);
}

// Shorthand for the composited "folder containing app X" icon spec.
// Exported so each app can stamp its own data folder on launch via
// mkdir(path, { icon: appFolderIcon('px-X') }) — see /Home/Library and
// /Home/Documents subfolders owned by Mail, Calendar, Cards, Stickies,
// and the document apps. The seed below stays out of per-app layout.
export const appFolderIcon = (inside: string) => ({ base: "px-folder", inside });

export async function init() {
  await userFS.init();
  await ensureFolder("/Home/Desktop", { icon: appFolderIcon("px-grid-2x2") });
  await ensureFolder("/Home/Documents", { icon: appFolderIcon("px-file-text") });
  await ensureFolder("/Home/Music");
  await ensureFolder("/Home/Movies");
  await ensureFolder("/Home/Games", { icon: appFolderIcon("px-gamepad") });
  await ensureFolder("/Home/Shared", { icon: appFolderIcon("px-users") });
  await ensureFolder("/Home/Sync", { icon: appFolderIcon("px-sync") });
  await ensureFolder("/Home/Trash", { icon: "px-trash" });
  // /Home/Library — system-owned umbrella for app data the user doesn't
  // edit directly (Mail/Calendar/Cards) plus the taskbar's pinned-app
  // list. Lives under /Home so it shares the userFS backend;
  // conventionally hidden from PC's top-level view.
  //
  // App-owned subfolders here (Library/Mail, Library/Page, …) are NOT
  // seeded — each owning app creates and icons its own folder on launch
  // via mkdir(path, { icon: appFolderIcon('px-X') }). Existing users
  // see their folder icon update on the next launch of each app.
  await ensureFolder("/Home/Library", { icon: "px-library" });
  // Migrate legacy top-level system folders into /Home/Library. The
  // owning apps stamp their icons on next launch; we just need the
  // data to be in place at the new path.
  for (const [legacy, modern] of [
    ["/Home/Mail", "/Home/Library/Mail"],
    ["/Home/Calendar", "/Home/Library/Calendar"],
    ["/Home/Cards", "/Home/Library/Cards"],
    ["/Home/Quick Launch", "/Home/Library/Launcher"],
  ]) {
    try {
      const src = await stat(legacy);
      if (!src) continue;
      const dst = await stat(modern);
      if (dst) continue;
      await move(legacy, modern);
    } catch (err) {
      console.warn("[vfs] /Home/Library migration failed:", legacy, "→", modern, err);
    }
  }
  // Launcher + Startup are system-owned (populated by system-defaults,
  // not a single app), so they're seeded here with their icons.
  await ensureFolder("/Home/Library/Launcher", { icon: appFolderIcon("px-zap") });
  await ensureFolder("/Home/Library/Startup", { icon: appFolderIcon("px-power") });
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
export const vfs = {
  init,
  list,
  stat,
  read,
  readBlob,
  readURL,
  readFork,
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
  subscribe,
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
};

// Dev convenience: window.vfs in the browser console.
if (typeof window !== "undefined") window.vfs = vfs;
