// VFS facade + mount table. One mount table here; one dispatcher;
// every op flows through this module.
//
// Mount entry shapes:
//   { path, fs: { list, stat, read, write, mkdir, move, remove, patch } }
//                                            — stateful backend (R/W).
//   { path, list: () => entries[] }
//                                            — synthesized listing (R/O).
//
// Backend mounts own their subtree; the dispatcher peels off the mount
// prefix and forwards every op. Listing mounts return entries at exactly
// one path; the dispatcher rejects mutations and unions the listing
// with auto-derived subfolders for any path that is both a mount AND
// has sub-mounts beneath it (e.g. /Apps has /Apps/Games).
//
// Read-only safety: any mutation that resolves to a `list:` mount path
// throws EROFS. Only the `fs:` backend (userFS at /User) is writable.

import { appsByCategory } from '../app-registry.js';
import { userFS } from './user-fs.js';
import { netFS } from '../net-fs/index.js';
import { appEntry, wpEntry, saverEntry, musicEntry, movieEntry, pageEntry, shortcutEntry } from './entries.js';
import { getSharedPathsSync } from '../net-fs/identity.js';

// Synthesize a stable id for listing-mount entries that aren't backed
// by IDB. These ids don't persist anywhere — they're computed once per
// listing call so apps that expect every entry to have an `id` can
// trust the field exists, while still routing id-keyed ops only to
// backend-served entries (via the 'listing:' prefix guard).
function listingId(path) { return 'listing:' + path; }

// ── Music manifest (loaded once, cached) ─────────────────────────────

let musicPromise = null;
function musicManifest() {
  if (!musicPromise) {
    musicPromise = fetch('music/manifest.json')
      .then((r) => r.ok ? r.json() : [])
      .catch(() => []);
  }
  return musicPromise;
}

let pagesPromise = null;
function pagesManifest() {
  if (!pagesPromise) {
    pagesPromise = fetch('pages/manifest.json')
      .then((r) => r.ok ? r.json() : [])
      .catch(() => []);
  }
  return pagesPromise;
}

let moviesPromise = null;
function moviesManifest() {
  if (!moviesPromise) {
    moviesPromise = fetch('movies/manifest.json')
      .then((r) => r.ok ? r.json() : [])
      .catch(() => []);
  }
  return moviesPromise;
}

// ── Mount table ──────────────────────────────────────────────────────

// Static JSON-backed shortcut mounts. Same pattern as /Home/Music and
// /Pages — fetch a manifest, map each entry through shortcutEntry.
// One mount = one JSON file. To add/remove entries, edit the JSON
// (no JS changes).
//
// JSON schema per entry: { name, img?, icon?, href?, year? }
//   img  → iconImg (path relative to site root, blueprint-filtered)
//   icon → icon class (e.g. 'px-github')
//   href → target (URL opens in new tab; /Pages/foo is resolved by
//          file-opener.js → opens in the Browser app)
//   year → metadata, kept for future detail views

const manifestCache = new Map();
function fetchManifest(url) {
  if (!manifestCache.has(url)) {
    manifestCache.set(url, fetch(url)
      .then((r) => r.ok ? r.json() : [])
      .catch(() => []));
  }
  return manifestCache.get(url);
}

async function shortcutsMount(url, parentPath) {
  const items = await fetchManifest(url);
  return items.map((row) => shortcutEntry({
    name: row.name,
    parentPath,
    icon: row.icon || null,
    iconImg: row.img || null,
    target: row.href || null,
    year: row.year,
  }));
}

const MOUNTS = [
  // ── /Home — the single user home. Backend (IDB) covers the whole
  //     subtree; listing mounts overlay at specific points for the
  //     read-only personal content (pages + shortcuts). The dispatcher
  //     unions backend records with listing entries at the same path.
  { path: '/Home',                       fs:   userFS },
  // /Home/Documents merges writable Notes (backend folder) with
  // read-only pages (about.md, timeline.html) and the subfolder
  // listing mounts beneath it.
  { path: '/Home/Documents',                  list: async () => (await pagesManifest()).map((p) => pageEntry(p, '/Home/Documents')) },
  { path: '/Home/Documents/Work',             list: () => shortcutsMount('content/work.json',             '/Home/Documents/Work') },
  { path: '/Home/Documents/Work/Archive',     list: () => shortcutsMount('content/work-archive.json',     '/Home/Documents/Work/Archive') },
  { path: '/Home/Documents/Projects',         list: () => shortcutsMount('content/projects.json',         '/Home/Documents/Projects') },
  { path: '/Home/Documents/Projects/Archive', list: () => shortcutsMount('content/projects-archive.json', '/Home/Documents/Projects/Archive') },
  { path: '/Home/Documents/Contact',          list: () => shortcutsMount('content/contact.json',          '/Home/Documents/Contact') },

  // ── /Apps — apps split by `category` (defaults to `kind`).
  // Each category has its own folder mount. Apps default to 'app' and
  // live at /Apps. To group, set `category` in the registry —
  // see CATEGORY_PATHS in vfs/entries.js for the full list.
  { path: '/Apps',             list: () => appsByCategory('app').map(appEntry) },
  { path: '/Apps/Tools',       list: () => appsByCategory('tool').map(appEntry) },
  { path: '/Apps/Games',       list: () => appsByCategory('game').map(appEntry) },
  { path: '/Apps/Internet',    list: () => appsByCategory('internet').map(appEntry) },
  { path: '/Apps/Media',       list: () => appsByCategory('media').map(appEntry) },
  { path: '/Apps/Work',        list: () => appsByCategory('work').map(appEntry) },

  // ── /System ───────────────────────────────────────────────────────
  { path: '/System/Toys',        list: () => appsByCategory('wallpaper').map(wpEntry) },
  { path: '/System/Savers',      list: () => appsByCategory('saver').map(saverEntry) },
  { path: '/System/Settings',    list: () => appsByCategory('setting').map(appEntry) },

  // ── /Home/Music ───────────────────────────────────────────────────
  { path: '/Home/Music',         list: async () => (await musicManifest()).map(musicEntry) },

  // ── /Home/Movies ──────────────────────────────────────────────────
  { path: '/Home/Movies',        list: async () => (await moviesManifest()).map(movieEntry) },

  // ── /Network — remote peers' filesystems via P2P (js/net-fs/). The
  //     backend's policy makes every shared folder (per the peer's own
  //     sharedPaths config, default `/Shared`) writable at one segment
  //     deep — i.e. you can drop a file into `/Network/<peer>/Shared/`
  //     but you can't create subfolders or overwrite. Everything else
  //     under /Network is read-only.
  { path: '/Network',            fs:   netFS },
];

// ── Introspection ────────────────────────────────────────────────────
// Read-only snapshot of the mount table for tooling (Internals' VFS tab).
// 'partial' is reserved for backends that expose per-path policy via
// isWritablePath (e.g. netFS — only one-segment-deep files inside each
// peer's shared folder are writable).

export function listMounts() {
  return MOUNTS.map((m) => {
    if (m.fs) {
      const partial = typeof m.fs.isWritablePath === 'function';
      return { path: m.path, kind: 'backend', writable: partial ? 'partial' : 'yes' };
    }
    return { path: m.path, kind: 'listing', writable: 'no' };
  });
}

// ── Subscriptions ────────────────────────────────────────────────────
// Callers subscribe to a path prefix; mutations under that prefix call
// the listener. Used by desktop icons (/Home/Desktop), Filer windows
// (current folder), trash-icon glyph (/Home/Trash), etc.

const subscribers = new Set();

export function subscribe(prefix, fn) {
  const entry = { prefix, fn };
  subscribers.add(entry);
  return () => subscribers.delete(entry);
}

// External hook for backend-driven changes (e.g. netFS's peer roster
// gaining/losing entries → /Network's listing changes without any
// userFS write). Calls every subscriber whose prefix matches.
export function invalidate(path, extra) {
  notifyChange(path, extra);
}

// Notify subscribers of a change. `extra` (optional) is merged into the
// event payload so callers can distinguish kinds. Modern subscribers
// look at `id` (the inode) for rename-tolerant tracking; `kind: 'move'`
// events carry both fromId/toId (same inode) for legacy bandaid code.
function notifyChange(path, extra) {
  for (const s of subscribers) {
    if (path.startsWith(s.prefix)) {
      try { s.fn({ path, ...(extra || {}) }); }
      catch (e) { console.error('[vfs] subscriber:', e); }
    }
  }
}

// True when every field named in `partial` already holds an equivalent
// value in `existing`. Used by patch/patchById to skip no-op writes
// (and the watcher tick they'd trigger) — e.g. a textarea blur firing
// flushSave with the same body it was loaded with. Comparison is
// JSON-equality for primitives + plain objects; Blobs and other
// non-serializable values fall back to strict identity, which is the
// right answer for our records (binary payloads live behind `blob:`
// inode refs that are themselves identity-comparable).
function isNoOpPatch(existing, partial) {
  if (!existing || !partial) return false;
  for (const k of Object.keys(partial)) {
    const a = existing[k], b = partial[k];
    if (a === b) continue;
    if (a == null || b == null) return false;
    if (typeof a !== 'object' || typeof b !== 'object') return false;
    try {
      if (JSON.stringify(a) !== JSON.stringify(b)) return false;
    } catch { return false; }
  }
  return true;
}

// ── Path helpers ─────────────────────────────────────────────────────

function normalize(path) {
  if (!path) return '/';
  if (path === '/') return '/';
  return path.replace(/\/+$/, '') || '/';
}

function dirname(path) {
  if (path === '/') return '/';
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

function basename(path) {
  if (path === '/') return '';
  return path.slice(path.lastIndexOf('/') + 1);
}

// Backend mount that contains `path` (path is at-or-below the mount).
function backendFor(path) {
  for (const m of MOUNTS) {
    if (!m.fs) continue;
    if (path === m.path || path.startsWith(m.path + '/')) return m;
  }
  return null;
}

// Exact listing-mount match.
function listingFor(path) {
  for (const m of MOUNTS) {
    if (m.list && m.path === path) return m;
  }
  return null;
}

// Mounts (of either kind) whose path starts with `prefix` but isn't
// `prefix` itself. Used to derive synthetic subfolders.
function mountsUnder(path) {
  const prefix = path === '/' ? '/' : path + '/';
  const out = [];
  for (const m of MOUNTS) {
    if (m.path === path) continue;
    if (m.path.startsWith(prefix)) out.push(m);
  }
  return out;
}

// Curated glyphs for synthetic folders that exist only as mount points
// (no backend record carries an icon for them). Keyed by full path.
// Some entries are composed { base, inside } specs — base is a folder
// shape, inside is the app icon centered in the body — so subfolders
// of /Home/Library read as "folder containing the X app".
const FOLDER_ICONS = {
  '/':               'px-computer',
  '/Home':           'px-home',
  '/Home/Desktop':   { base: 'px-folder', inside: 'px-grid-2x2' },
  '/Home/Documents': { base: 'px-folder', inside: 'px-file-text' },
  '/Home/Documents/Paintings': { base: 'px-folder', inside: 'px-paint-brush' },
  '/Home/Shared':    { base: 'px-folder', inside: 'px-users' },
  '/Home/Library':   'px-library',
  '/Home/Library/Mail':     { base: 'px-folder', inside: 'px-mail' },
  '/Home/Library/Calendar': { base: 'px-folder', inside: 'px-calendar-2' },
  '/Home/Library/Cards':    { base: 'px-folder', inside: 'px-contact' },
  '/Home/Library/Launcher': { base: 'px-folder', inside: 'px-zap' },
  '/Home/Library/Stickies': { base: 'px-folder', inside: 'px-sticker' },
  '/Home/Library/Startup':  { base: 'px-folder', inside: 'px-power' },
  '/Home/Trash':     'px-trash',
  '/Apps':           'px-blocks',
  '/Apps/Games':     'px-gamepad',
  '/Apps/Internet':  'px-cloud',
  '/Apps/Media':     'px-media',
  '/Apps/Tools':     'px-toolcase',
  '/Apps/Work':      'px-briefcase',
  '/System':         'px-toolcase',
  '/System/Settings': 'px-settings-cog',
  '/Network':        'px-server',
};

function derivedFolders(path) {
  const prefix = path === '/' ? '/' : path + '/';
  const seen = new Map();
  for (const m of mountsUnder(path)) {
    const firstSeg = m.path.slice(prefix.length).split('/')[0];
    if (!seen.has(firstSeg)) {
      const full = prefix + firstSeg;
      seen.set(firstSeg, {
        type: 'folder',
        name: firstSeg,
        path: full,
        ...(FOLDER_ICONS[full] ? { icon: FOLDER_ICONS[full] } : {}),
      });
    }
  }
  return [...seen.values()];
}

function mergeDerived(path, ownChildren) {
  const subs = derivedFolders(path);
  if (subs.length === 0) return ownChildren;
  const names = new Set(ownChildren.map((e) => e.name));
  return [...ownChildren, ...subs.filter((s) => !names.has(s.name))];
}

function isReadOnly(path) {
  return !backendFor(path);
}

function erofs(op, path) {
  const err = new Error('EROFS: cannot ' + op + ' ' + path + ' (read-only mount)');
  err.code = 'EROFS';
  throw err;
}

// Resolve a path to its writable backend, or throw EROFS. The shared
// gate for write/mkdir/patch/remove/move — short-circuits before we hit
// the backend so error reporting is uniform.
function writableBackend(op, path) {
  const backend = backendFor(path);
  if (!backend) erofs(op, path);
  const sub = subPathFor(backend, path);
  if (typeof backend.fs.isWritablePath === 'function' && !backend.fs.isWritablePath(sub)) {
    erofs(op, path);
  }
  return backend;
}

// Re-shape userFS sub-path records into full-path VFS entries. Backend
// records already carry their persistent `id`; listing-mount entries
// get a synthesized id stamped onto them in their respective mount
// list fns. The dispatcher never invents ids.
//
// `writable` is stamped per entry: true by default for backend-owned
// records, false for listing-mount records. A backend may declare
// finer-grained policy by implementing `isWritablePath(subPath)` —
// netFS uses this to mark one-segment-deep files inside any peer's
// shared folder (e.g. `/Network/<peer>/Shared/foo.txt`) as writable
// while everything else under `/Network` is read-only.
function reshape(backend, records) {
  if (!Array.isArray(records)) return records;
  const checker = backend.fs && typeof backend.fs.isWritablePath === 'function'
    ? backend.fs.isWritablePath
    : null;
  return records.map((r) => {
    const sub = r.path;
    const writable = checker ? !!checker(sub) : true;
    const fullPath = backend.path + (r.path === '/' ? '' : r.path);
    // Curated FOLDER_ICONS overlay also applies to backend-stored
    // folders (e.g. /Home/Library, /Home/Trash) — those records don't
    // carry an icon in IDB, so the well-known path map is the only
    // source. Don't override an icon the record already declares.
    const folderIcon = r.type === 'folder' && !r.icon && FOLDER_ICONS[fullPath];
    return {
      ...r,
      path: fullPath,
      parent: r.parent != null ? backend.path + (r.parent === '/' ? '' : r.parent) : undefined,
      writable,
      ...(folderIcon ? { icon: folderIcon } : {}),
    };
  });
}

// Listing-mount and synthetic entries never carry a persistent id —
// stamp one. They're also read-only by definition (a listing mount has
// no write methods); set writable:false unless an upstream caller
// already provided it.
function withListingId(e) {
  if (!e) return e;
  const next = e.id ? e : { ...e, id: listingId(e.path) };
  return next.writable === undefined ? { ...next, writable: false } : next;
}

function subPathFor(backend, path) {
  const sub = path.slice(backend.path.length);
  return sub === '' ? '/' : sub;
}

// ── Public API: read ─────────────────────────────────────────────────

export async function list(path) {
  path = normalize(path);
  const backend = backendFor(path);
  const listing = listingFor(path);
  let items = [];
  // Backend contributions first — backend records win on name collision
  // (a user-created note shadows a same-named listing entry).
  if (backend) {
    const sub = subPathFor(backend, path);
    items = reshape(backend, await backend.fs.list(sub));
  }
  // Overlay any listing-mount entries at this same path.
  if (listing) {
    const own = await listing.list();
    const seen = new Set(items.map((e) => e.name));
    items = items.concat(own.filter((e) => !seen.has(e.name)));
  }
  // If nothing matched, treat path as an intermediate folder synthesized
  // from sub-mount prefixes.
  if (!backend && !listing) return derivedFolders(path).map(withListingId);
  return mergeDerived(path, items).map(withListingId);
}

export async function stat(path) {
  path = normalize(path);
  if (path === '/') {
    return {
      id: listingId('/'), type: 'folder', name: '', path: '/', writable: false,
      ...(FOLDER_ICONS['/'] ? { icon: FOLDER_ICONS['/'] } : {}),
    };
  }
  // Backend first; fall through to listing-mount overlays when the
  // backend doesn't know about this path (e.g. /Home/Documents/Work
  // exists as a listing mount even though /Home backend has no folder
  // record for it).
  const backend = backendFor(path);
  if (backend) {
    const sub = subPathFor(backend, path);
    const rec = await backend.fs.stat(sub);
    if (rec) return reshape(backend, [rec])[0];
  }
  // Exact listing mount?
  const listing = listingFor(path);
  if (listing) {
    return withListingId({
      type: 'folder', name: basename(path), path,
      ...(FOLDER_ICONS[path] ? { icon: FOLDER_ICONS[path] } : {}),
    });
  }
  // A child of a listing mount?
  const parent = dirname(path);
  const parentListing = listingFor(parent);
  if (parentListing) {
    const items = await parentListing.list();
    const hit = items.find((e) => e.name === basename(path));
    return hit ? withListingId(hit) : null;
  }
  // An intermediate folder synthesized from mounts beneath it?
  if (mountsUnder(path).length > 0) {
    return withListingId({
      type: 'folder', name: basename(path), path,
      ...(FOLDER_ICONS[path] ? { icon: FOLDER_ICONS[path] } : {}),
    });
  }
  return null;
}

// System-managed subtrees the user must not edit directly through the
// shell (Filer/Desktop). Apps internal to grid (Mail, Calendar, Cards,
// the Trash machinery) write here via the raw VFS API — that path is
// unaffected. Only the user-facing surfaces (context menus, drag-drop)
// consult isUserReadOnly() and refuse the action.
const USER_READONLY_PREFIXES = ['/Home/Library', '/Home/Trash'];
// Carve-outs under USER_READONLY_PREFIXES that the user IS allowed to
// edit through the shell — these are app-managed locations whose
// "drop a file in" semantics we want to expose. /Home/Library/Startup
// is the only one today: the boot orchestrator opens every entry it
// finds there, so the user (or an app) can drop an alias in to make
// something auto-launch.
const USER_WRITABLE_EXCEPTIONS = ['/Home/Library/Startup'];
export function isUserReadOnly(path) {
  if (typeof path !== 'string') return false;
  if (USER_WRITABLE_EXCEPTIONS.some((p) => path === p || path.startsWith(p + '/'))) return false;
  return USER_READONLY_PREFIXES.some((p) => path === p || path.startsWith(p + '/'));
}

// True iff `path` can be written to (i.e. some backend mount covers it).
// Listing-mount-only paths (and intermediate synthetic folders) return
// false. Used by context menus to decide whether to show Rename / Move
// to Trash / New Folder / New Note.
//
// A backend can declare finer-grained policy via `isWritablePath(subPath)`
// — netFS declares only one-segment-deep files inside a peer's shared
// folder writable, for example.
export function isWritablePath(path) {
  const p = normalize(path);
  const backend = backendFor(p);
  if (!backend) return false;
  if (typeof backend.fs.isWritablePath === 'function') {
    return !!backend.fs.isWritablePath(subPathFor(backend, p));
  }
  return true;
}

// True iff `path` is one of the locally-shared folders the user exposes
// to peers over net-fs. Shared paths are stored as /Home-relative strings
// (e.g. '/Shared', '/Photos'); a VFS folder path matches if it equals
// '/Home<shared>'. Used by desktop + filer to overlay the "shared"
// glyph treatment. Sync — uses the bus property's cached value.
export function isSharedPath(path) {
  if (!path) return false;
  const p = normalize(path);
  for (const rel of getSharedPathsSync()) {
    if (p === '/Home' + rel) return true;
  }
  return false;
}

export async function read(path) {
  const s = await stat(path);
  if (!s) throw new Error('ENOENT: ' + path);
  return s;
}

// ── Public API: write ────────────────────────────────────────────────

export async function write(path, record) {
  path = normalize(path);
  const backend = writableBackend('write', path);
  const sub = subPathFor(backend, path);
  const result = await backend.fs.write(sub, record);
  const entry = reshape(backend, [result])[0];
  notifyChange(path, { id: entry.id });
  return entry;
}

export async function mkdir(path) {
  path = normalize(path);
  const backend = writableBackend('mkdir', path);
  const sub = subPathFor(backend, path);
  const result = await backend.fs.mkdir(sub);
  const entry = reshape(backend, [result])[0];
  notifyChange(path, { id: entry.id });
  return entry;
}

export async function patch(path, partial) {
  path = normalize(path);
  const backend = writableBackend('patch', path);
  const sub = subPathFor(backend, path);
  // Skip the write + watcher tick when every patched field already
  // matches. Avoids spurious dir-watch fires from callers that flush
  // on focus loss / lifecycle events even when nothing changed.
  if (backend.fs.read) {
    try {
      const existing = await backend.fs.read(sub);
      if (existing && isNoOpPatch(existing, partial)) {
        return reshape(backend, [existing])[0];
      }
    } catch { /* fall through to the write */ }
  }
  const result = await backend.fs.patch(sub, partial);
  const entry = reshape(backend, [result])[0];
  notifyChange(path, { id: entry.id });
  return entry;
}

export async function rename(srcPath, dstPath) {
  return move(srcPath, dstPath);
}

// Copy a single file from src to dst. Unlike move, copy works across
// mount boundaries — e.g. dragging a local file into /Network/<peer>/Drop
// Box. Source need not be writable (read-only mounts are valid sources);
// destination must be writable.
export async function copy(srcPath, dstPath) {
  srcPath = normalize(srcPath);
  dstPath = normalize(dstPath);
  const rec = await stat(srcPath);
  if (!rec) {
    const err = new Error('ENOENT: ' + srcPath);
    err.code = 'ENOENT';
    throw err;
  }
  if (rec.type === 'folder') {
    // Folder copy would require recursion. Not in scope yet.
    const err = new Error('EISDIR: cannot copy folders');
    err.code = 'EISDIR';
    throw err;
  }
  // Strip dispatcher-stamped + inode-specific fields. Keep the actual
  // payload (body, type, creator, icon, etc.).
  const payload = { ...rec };
  for (const k of ['id', 'path', 'parent', 'parentId', 'writable', 'modifiedAt', 'name']) {
    delete payload[k];
  }
  return write(dstPath, payload);
}

export async function move(srcPath, dstPath) {
  srcPath = normalize(srcPath);
  dstPath = normalize(dstPath);
  const srcBackend = writableBackend('move from', srcPath);
  const dstBackend = writableBackend('move to', dstPath);
  if (srcBackend !== dstBackend) {
    // Cross-mount move would require copying the payload across backends.
    // Not needed by anything in scope (Trash + Notes live in the same
    // backend); failing loud is better than silently doing the wrong thing.
    throw new Error('EXDEV: cross-mount move not supported (' + srcPath + ' → ' + dstPath + ')');
  }
  const srcSub = subPathFor(srcBackend, srcPath);
  const dstSub = subPathFor(dstBackend, dstPath);
  const result = await srcBackend.fs.move(srcSub, dstSub);
  const entry = reshape(dstBackend, [result])[0];
  // Enriched move event so editor apps can follow the file. id is the
  // *same* inode on both sides (the whole point of the inode model);
  // fromId/toId are aliases for legacy bandaid handlers.
  const moveEvt = {
    kind: 'move', from: srcPath, to: dstPath,
    id: entry.id, fromId: entry.id, toId: entry.id,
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

function bodyToBlob(record) {
  const body = record.body || '';
  if (typeof body !== 'string') return new Blob([]);
  if (body.startsWith('data:')) {
    // Parse "data:<mime>[;base64],<payload>" — base64 path covers
    // images (Paint stores PNG as data URL); plain payload covers
    // anything else we choose to inline later.
    const comma = body.indexOf(',');
    if (comma < 0) return new Blob([]);
    const header = body.slice(5, comma);
    const payload = body.slice(comma + 1);
    const semi = header.lastIndexOf(';');
    const isB64 = semi >= 0 && header.slice(semi + 1) === 'base64';
    const mime = (isB64 ? header.slice(0, semi) : header) || 'application/octet-stream';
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
  return new Blob([body], { type: record.mime || 'text/plain' });
}

// Try to read fresh bytes from a FileSystemFileHandle (Chromium drag-
// import path). Returns null on any failure so callers fall back to
// the IDB Blob snapshot.
async function tryHandleRead(handle) {
  if (!handle || typeof handle.queryPermission !== 'function') return null;
  try {
    let state = await handle.queryPermission({ mode: 'read' });
    if (state === 'prompt' && typeof handle.requestPermission === 'function') {
      state = await handle.requestPermission({ mode: 'read' });
    }
    if (state !== 'granted') return null;
    return await handle.getFile();
  } catch (err) {
    console.warn('[vfs] live handle read failed, using snapshot:', err);
    return null;
  }
}

// Return the bytes of `path` as a Blob, regardless of how the record
// stores them. Throws ENOENT if the path doesn't resolve.
export async function readBlob(path) {
  const rec = await read(path);
  if (rec.handle) {
    const live = await tryHandleRead(rec.handle);
    if (live) return live;
  }
  if (rec.blob instanceof Blob) return rec.blob;
  if (rec.file) {
    const res = await fetch(rec.file);
    if (!res.ok) throw new Error('fetch ' + rec.file + ' → HTTP ' + res.status);
    return res.blob();
  }
  return bodyToBlob(rec);
}

// Cache of live object URLs we've minted for blob-backed records, so
// repeated readURL(path) calls reuse the same URL until it's revoked.
// Keyed by record id (which survives renames). The TTL keeps memory
// from drifting upward when callers forget to revoke — 5 minutes is
// long enough for a song to play through and short enough that no
// reasonable workflow holds an URL longer.
const URL_TTL_MS = 5 * 60 * 1000;
const liveUrls = new Map(); // id → { url, timer }

function scheduleRevoke(id) {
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
export async function readURL(path) {
  const rec = await read(path);
  if (rec.file) return rec.file;
  // Inline data URLs (Paint) are themselves a valid src — return as-is.
  if (typeof rec.body === 'string' && rec.body.startsWith('data:')) return rec.body;
  const id = rec.id || path;
  const cached = liveUrls.get(id);
  if (cached) {
    scheduleRevoke(id);
    return cached.url;
  }
  const blob = rec.blob instanceof Blob ? rec.blob : bodyToBlob(rec);
  const url = URL.createObjectURL(blob);
  liveUrls.set(id, { url, timer: null });
  scheduleRevoke(id);
  return url;
}

export async function remove(path) {
  path = normalize(path);
  const backend = writableBackend('remove', path);
  const sub = subPathFor(backend, path);
  // Capture id before delete so subscribers can identify the gone record.
  const rec = await backend.fs.stat(sub);
  const id = rec?.id;
  await backend.fs.remove(sub);
  notifyChange(path, { kind: 'remove', id });
}

// ── Id-keyed facade ──────────────────────────────────────────────────
// Routes id-keyed ops to the right backend. Today only one backend
// exists (userFS, mounted at /Home), so we forward straight there.
// `listing:`-prefixed ids belong to read-only listing mounts and are
// not valid for write operations — those throw EROFS-equivalent.
//
// pathFor(id) returns the current full path (mount prefix + sub-path)
// for an id, or null if the id is gone.

function isListingId(id) { return typeof id === 'string' && id.startsWith('listing:'); }

// Find the backend that owns an id. Backends with an `ownsId(id)` method
// (e.g. netFS — ids prefixed `netfs:`) get first pick; a single backend
// without `ownsId` (userFS, whose ids are bare UUIDs) is the fallback.
function backendForId(id) {
  if (isListingId(id)) return null;
  for (const m of MOUNTS) {
    if (!m.fs) continue;
    if (typeof m.fs.ownsId === 'function' && m.fs.ownsId(id)) return m;
  }
  for (const m of MOUNTS) {
    if (!m.fs) continue;
    if (typeof m.fs.ownsId !== 'function') return m;
  }
  return null;
}

export async function statById(id) {
  if (isListingId(id)) {
    const path = id.slice('listing:'.length);
    return stat(path);
  }
  const backend = backendForId(id);
  if (!backend) return null;
  const rec = await backend.fs.statById(id);
  return rec ? reshape(backend, [rec])[0] : null;
}

export async function readById(id) {
  const r = await statById(id);
  if (!r) throw new Error('ENOENT: id ' + id);
  return r;
}

export async function writeById(id, record) {
  if (isListingId(id)) erofs('writeById', id);
  const backend = backendForId(id);
  if (!backend) throw new Error('ENOENT: id ' + id);
  const result = await backend.fs.writeById(id, record);
  const entry = reshape(backend, [result])[0];
  notifyChange(entry.path, { id });
  return entry;
}

export async function patchById(id, partial) {
  if (isListingId(id)) erofs('patchById', id);
  const backend = backendForId(id);
  if (!backend) throw new Error('ENOENT: id ' + id);
  // Skip the write + watcher tick when every patched field already
  // matches. Saves an IDB transaction and (more importantly) keeps
  // subscribers from re-running on no-op flushes — e.g. textarea
  // blur firing a save with the same body it loaded with.
  if (backend.fs.readById) {
    try {
      const existing = await backend.fs.readById(id);
      if (existing && isNoOpPatch(existing, partial)) {
        return reshape(backend, [existing])[0];
      }
    } catch { /* fall through to the write */ }
  }
  const result = await backend.fs.patchById(id, partial);
  const entry = reshape(backend, [result])[0];
  notifyChange(entry.path, { id });
  return entry;
}

export async function removeById(id) {
  if (isListingId(id)) erofs('removeById', id);
  const backend = backendForId(id);
  if (!backend) return;
  // Capture path before delete so subscribers know what's gone.
  const rec = await backend.fs.statById(id);
  if (!rec) return;
  const path = backend.path + (rec.path === '/' ? '' : rec.path);
  await backend.fs.removeById(id);
  notifyChange(path, { kind: 'remove', id });
}

// Rename or move within the same backend by id. `name` (and optionally
// `parentId`) override the existing values. Id stays the same.
/**
 * @param {any} id
 * @param {{ name?: any, parentId?: any }} [opts]
 */
export async function renameById(id, { name, parentId } = {}) {
  if (isListingId(id)) erofs('renameById', id);
  const backend = backendForId(id);
  if (!backend) throw new Error('ENOENT: id ' + id);
  const before = await backend.fs.statById(id);
  if (!before) throw new Error('ENOENT: id ' + id);
  const beforePath = backend.path + (before.path === '/' ? '' : before.path);
  const after = await backend.fs.renameById(id, { name, parentId });
  const entry = reshape(backend, [after])[0];
  const moveEvt = {
    kind: 'move', from: beforePath, to: entry.path,
    id, fromId: id, toId: id,
  };
  notifyChange(beforePath, moveEvt);
  notifyChange(entry.path, moveEvt);
  return entry;
}

// Path lookup for a held id. Returns the full path (with mount prefix)
// or null if the id is gone.
export async function pathFor(id) {
  if (isListingId(id)) return id.slice('listing:'.length);
  const backend = backendForId(id);
  if (!backend) return null;
  const sub = await backend.fs.pathFor(id);
  if (sub == null) return null;
  return backend.path + (sub === '/' ? '' : sub);
}

// ── Aliases ──────────────────────────────────────────────────────────

export async function mkAlias(path, target, extra = {}) {
  path = normalize(path);
  if (!backendFor(path)) erofs('create alias at', path);
  return write(path, { type: 'alias', target, ...extra });
}

// Walk an alias chain. Returns the final non-alias entry, or null if
// any link in the chain is missing.
export async function resolveAlias(path, limit = 8) {
  let cur = await stat(path);
  while (cur && cur.type === 'alias' && limit-- > 0) {
    cur = await stat(cur.target);
  }
  return cur;
}

// ── Trash ────────────────────────────────────────────────────────────
// Trashing preserves the original path inside the trash entry so restore
// works. Naming under /Home/Trash uses the original basename; if a
// collision occurs we suffix " (N)".

const TRASH = '/Home/Trash';

export async function uniqueName(parent, base) {
  let candidate = base;
  let n = 1;
  while (await stat(parent + '/' + candidate)) {
    n++;
    candidate = base.includes('.')
      ? base.replace(/(\.[^.]+)$/, ` (${n})$1`)
      : base + ` (${n})`;
  }
  return candidate;
}

export async function moveToTrash(path) {
  path = normalize(path);
  const rec = await read(path);
  const base = basename(path);
  const name = await uniqueName(TRASH, base);
  const dst = TRASH + '/' + name;
  // For aliases, resolve the target's icon once at trash-time and bake
  // it into the trash record. Filer's renderer doesn't follow aliases
  // at display time (the desktop does); without this, trashed aliases
  // render as the generic mini-window glyph instead of their proper
  // icon. We also drop the desktop {x, y} since they're meaningless
  // inside the trash listing.
  let icon = rec.icon;
  if (!icon && rec.type === 'alias' && rec.target) {
    try {
      const target = await stat(rec.target);
      icon = target?.icon || null;
    } catch { /* keep null */ }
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

export async function restoreFromTrash(trashPath) {
  const rec = await read(trashPath);
  const dst = rec.originalPath || ('/Home/Desktop/' + basename(trashPath));
  // If something already exists at the original path, restore alongside.
  let target = dst;
  if (await stat(target)) {
    const parent = dirname(target);
    const name = await uniqueName(parent, basename(target));
    target = parent + '/' + name;
  }
  const restored = { ...rec };
  delete restored.originalPath;
  await write(target, restored);
  await remove(trashPath);
  return target;
}

export async function emptyTrash() {
  const items = await list(TRASH);
  for (const it of items) await remove(it.path);
}

// ── Init / default seed ──────────────────────────────────────────────
// Idempotent: ensures the user folders exist + seeds /Home/Desktop on
// first boot. Subsequent boots leave the desktop alone, even if the
// registry changed (new apps surface only via the Start menu).

// Always go through mkdir (which routes to the backend's idempotent
// mkdir) rather than gating on stat(). stat() merges in listing-mount
// overlays — /Home/Documents has a pages-manifest listing mount, so
// stat would report it as a folder on a fresh IDB even though the
// backend has no record. ensureFolder would skip mkdir, then the next
// ensureFolder('/Home/Documents/Paintings') would ENOENT on the missing
// parent in the backend.
async function ensureFolder(path) {
  await mkdir(path);
}

export async function init() {
  await userFS.init();
  await ensureFolder('/Home/Desktop');
  await ensureFolder('/Home/Documents');
  await ensureFolder('/Home/Documents/Paintings');
  await ensureFolder('/Home/Shared');
  await ensureFolder('/Home/Trash');
  // /Home/Library — system-owned subfolders for apps that persist data
  // the user doesn't edit directly (Mail/Calendar/Cards), plus the
  // taskbar's pinned-app list. Lives under /Home so it shares the
  // userFS backend; conventionally hidden from PC's top-level view.
  await ensureFolder('/Home/Library');
  // Migrate legacy top-level system folders into /Home/Library. This
  // runs before the per-folder ensure calls below so the data hops
  // into place first; the ensure calls then no-op against the
  // already-moved folders. Skipped if the destination already exists
  // (e.g. a second boot after migration).
  for (const [legacy, modern] of [
    ['/Home/Mail',         '/Home/Library/Mail'],
    ['/Home/Calendar',     '/Home/Library/Calendar'],
    ['/Home/Cards',        '/Home/Library/Cards'],
    ['/Home/Quick Launch', '/Home/Library/Launcher'],
  ]) {
    try {
      const src = await stat(legacy);
      if (!src) continue;
      const dst = await stat(modern);
      if (dst) continue;
      await move(legacy, modern);
    } catch (err) {
      console.warn('[vfs] /Home/Library migration failed:', legacy, '→', modern, err);
    }
  }
  await ensureFolder('/Home/Library/Launcher');
  await ensureFolder('/Home/Library/Stickies');
  await ensureFolder('/Home/Library/Startup');
  // One-time cleanup: the original net-fs model exposed a single hard-
  // coded `/Home/Drop Box` as the writable inbox. The current model
  // (per-host sharedPaths, default `/Shared`) has replaced it. If the
  // legacy folder exists and is empty, drop it. Non-empty Drop Boxes
  // are left alone so the user can rescue anything inside.
  try {
    const items = await list('/Home/Drop Box');
    if (items.length === 0) await remove('/Home/Drop Box');
  } catch { /* never existed — fine */ }
}

// Convenience aggregate for callers that want the whole API as one object.
export const vfs = {
  init, list, stat, read, isWritablePath,
  write, mkdir, patch, move, rename, remove, copy,
  mkAlias, resolveAlias,
  moveToTrash, restoreFromTrash, emptyTrash,
  subscribe, invalidate,
  // Id-keyed: editors hold these across renames.
  statById, readById, writeById, patchById, removeById, renameById, pathFor,
};

// Dev convenience: window.vfs in the browser console.
if (typeof window !== 'undefined') window.vfs = vfs;
