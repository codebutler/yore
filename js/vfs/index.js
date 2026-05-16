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
import { appEntry, wpEntry, saverEntry, musicEntry, pageEntry, shortcutEntry } from './entries.js';

// ── Music manifest (loaded once, cached) ─────────────────────────────

let musicPromise = null;
function musicManifest() {
  if (!musicPromise) {
    musicPromise = fetch('/music/manifest.json')
      .then((r) => r.ok ? r.json() : [])
      .catch(() => []);
  }
  return musicPromise;
}

let pagesPromise = null;
function pagesManifest() {
  if (!pagesPromise) {
    pagesPromise = fetch('/pages/manifest.json')
      .then((r) => r.ok ? r.json() : [])
      .catch(() => []);
  }
  return pagesPromise;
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
    iconImg: row.img ? '/' + row.img : null,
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
  { path: '/Home/Documents/Work',             list: () => shortcutsMount('/content/work.json',             '/Home/Documents/Work') },
  { path: '/Home/Documents/Work/Archive',     list: () => shortcutsMount('/content/work-archive.json',     '/Home/Documents/Work/Archive') },
  { path: '/Home/Documents/Projects',         list: () => shortcutsMount('/content/projects.json',         '/Home/Documents/Projects') },
  { path: '/Home/Documents/Projects/Archive', list: () => shortcutsMount('/content/projects-archive.json', '/Home/Documents/Projects/Archive') },
  { path: '/Home/Documents/Contact',          list: () => shortcutsMount('/content/contact.json',          '/Home/Documents/Contact') },

  // ── /Apps — apps split by `category` (defaults to `kind`).
  // Each category has its own folder mount. Apps default to 'app' and
  // live at /Apps. To group, set `category` in the registry —
  // see CATEGORY_PATHS in vfs/entries.js for the full list.
  { path: '/Apps',             list: () => appsByCategory('app').map(appEntry) },
  { path: '/Apps/Accessories', list: () => appsByCategory('accessory').map(appEntry) },
  { path: '/Apps/Games',       list: () => appsByCategory('game').map(appEntry) },
  { path: '/Apps/Internet',    list: () => appsByCategory('internet').map(appEntry) },
  { path: '/Apps/Multimedia',  list: () => appsByCategory('multimedia').map(appEntry) },

  // ── /System ───────────────────────────────────────────────────────
  { path: '/System/Wallpapers',  list: () => appsByCategory('wallpaper').map(wpEntry) },
  { path: '/System/Savers',      list: () => appsByCategory('saver').map(saverEntry) },
  { path: '/System/Settings',    list: () => appsByCategory('setting').map(appEntry) },

  // ── /Home/Music ───────────────────────────────────────────────────
  { path: '/Home/Music',         list: async () => (await musicManifest()).map(musicEntry) },
];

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

// Notify subscribers of a change. `extra` (optional) is merged into the
// event payload so callers can distinguish kinds — currently used by
// move() to emit { kind: 'move', from, to } so editor apps can follow
// a file when it's renamed underneath them.
function notifyChange(path, extra) {
  for (const s of subscribers) {
    if (path.startsWith(s.prefix)) {
      try { s.fn({ path, ...(extra || {}) }); }
      catch (e) { console.error('[vfs] subscriber:', e); }
    }
  }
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
const FOLDER_ICONS = {
  '/Home':   'px-home',
  '/Apps':   'px-blocks',
  '/System': 'px-toolcase',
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
  throw new Error('EROFS: cannot ' + op + ' ' + path + ' (read-only mount)');
}

// Re-shape userFS sub-path records into full-path VFS entries.
function reshape(backend, records) {
  if (!Array.isArray(records)) return records;
  return records.map((r) => ({
    ...r,
    path: backend.path + (r.path === '/' ? '' : r.path),
    parent: r.parent != null ? backend.path + (r.parent === '/' ? '' : r.parent) : undefined,
  }));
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
  if (!backend && !listing) return derivedFolders(path);
  return mergeDerived(path, items);
}

export async function stat(path) {
  path = normalize(path);
  if (path === '/') {
    return { type: 'folder', name: '', path: '/' };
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
    return {
      type: 'folder', name: basename(path), path,
      ...(FOLDER_ICONS[path] ? { icon: FOLDER_ICONS[path] } : {}),
    };
  }
  // A child of a listing mount?
  const parent = dirname(path);
  const parentListing = listingFor(parent);
  if (parentListing) {
    const items = await parentListing.list();
    return items.find((e) => e.name === basename(path)) || null;
  }
  // An intermediate folder synthesized from mounts beneath it?
  if (mountsUnder(path).length > 0) {
    return {
      type: 'folder', name: basename(path), path,
      ...(FOLDER_ICONS[path] ? { icon: FOLDER_ICONS[path] } : {}),
    };
  }
  return null;
}

// True iff `path` can be written to (i.e. some backend mount covers it).
// Listing-mount-only paths (and intermediate synthetic folders) return
// false. Used by context menus to decide whether to show Rename / Move
// to Trash / New Folder / New Note.
export function isWritablePath(path) {
  return !!backendFor(normalize(path));
}

export async function read(path) {
  const s = await stat(path);
  if (!s) throw new Error('ENOENT: ' + path);
  return s;
}

// ── Public API: write ────────────────────────────────────────────────

export async function write(path, record) {
  path = normalize(path);
  const backend = backendFor(path);
  if (!backend) erofs('write', path);
  const sub = subPathFor(backend, path);
  const result = await backend.fs.write(sub, record);
  notifyChange(path);
  return reshape(backend, [result])[0];
}

export async function mkdir(path) {
  path = normalize(path);
  const backend = backendFor(path);
  if (!backend) erofs('mkdir', path);
  const sub = subPathFor(backend, path);
  const result = await backend.fs.mkdir(sub);
  notifyChange(path);
  return reshape(backend, [result])[0];
}

export async function patch(path, partial) {
  path = normalize(path);
  const backend = backendFor(path);
  if (!backend) erofs('patch', path);
  const sub = subPathFor(backend, path);
  const result = await backend.fs.patch(sub, partial);
  notifyChange(path);
  return reshape(backend, [result])[0];
}

export async function rename(srcPath, dstPath) {
  return move(srcPath, dstPath);
}

export async function move(srcPath, dstPath) {
  srcPath = normalize(srcPath);
  dstPath = normalize(dstPath);
  const srcBackend = backendFor(srcPath);
  const dstBackend = backendFor(dstPath);
  if (!srcBackend) erofs('move from', srcPath);
  if (!dstBackend) erofs('move to', dstPath);
  if (srcBackend !== dstBackend) {
    // Cross-mount move would require copying the payload across backends.
    // Not needed by anything in scope (Trash + Notes live in the same
    // backend); failing loud is better than silently doing the wrong thing.
    throw new Error('EXDEV: cross-mount move not supported (' + srcPath + ' → ' + dstPath + ')');
  }
  const srcSub = subPathFor(srcBackend, srcPath);
  const dstSub = subPathFor(dstBackend, dstPath);
  const result = await srcBackend.fs.move(srcSub, dstSub);
  // Enriched move event so editor apps can follow a file they're
  // holding open — see Notes / Filer / Properties subscribers.
  const moveEvt = { kind: 'move', from: srcPath, to: dstPath };
  notifyChange(srcPath, moveEvt);
  notifyChange(dstPath, moveEvt);
  return reshape(dstBackend, [result])[0];
}

export async function remove(path) {
  path = normalize(path);
  const backend = backendFor(path);
  if (!backend) erofs('remove', path);
  const sub = subPathFor(backend, path);
  await backend.fs.remove(sub);
  notifyChange(path);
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

async function uniqueName(parent, base) {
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
  const trashRec = { ...rec, type: rec.type, icon, originalPath: path };
  delete trashRec.x;
  delete trashRec.y;
  await write(dst, trashRec);
  await remove(path);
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

async function ensureFolder(path) {
  const s = await stat(path);
  if (s && s.type === 'folder') return;
  await mkdir(path);
}

// Bump SEED_VERSION whenever the default desktop layout changes shape
// (icons added/removed, anchor side flipped, etc). Mismatched stored
// version → /Home/Desktop is wiped + re-seeded so users get the new
// layout on next boot. Within a stable version, user changes survive.
const SEED_VERSION = 12;
const SEED_VERSION_KEY = 'cb.desktop-seed-version';

async function seedDefaultDesktop() {
  const stored = parseInt(localStorage.getItem(SEED_VERSION_KEY) || '0', 10);
  // Version match → user owns the desktop, even if they've emptied it.
  // Re-seeding when the desktop is empty would resurrect icons the
  // user deliberately moved to the trash.
  if (stored === SEED_VERSION) return;
  // Version mismatch (or first boot) → wipe + re-seed with new defaults.
  const existing = await list('/Home/Desktop');
  for (const e of existing) {
    try { await remove(e.path); } catch (err) { /* keep going */ }
  }
  // Top-right anchor: x = pixels from the right edge, y = pixels from
  // the top. The renderer uses `right: x; top: y` so icons stick to the
  // right edge as the viewport resizes. PC and Trash are NOT seeded
  // here — the desktop renderer stamps them as built-in DOM-only icons
  // (no VFS entry, can't be trashed/renamed, no shortcut overlay).
  // Explicit `icon` on each seed alias — they otherwise inherit from
  // the resolved target, which is fragile (Home resolves to a folder
  // root that carries no icon; Egg's category may move under /Apps).
  const aliases = [
    { name: 'Home', target: '/Home',                 icon: 'px-home',   x: 40, y: 120 },
    { name: 'Egg',  target: '/Apps/Games/Egg.app',   icon: 'px-egg',    x: 40, y: 200 },
  ];
  for (const a of aliases) {
    await mkAlias('/Home/Desktop/' + a.name, a.target, { x: a.x, y: a.y, icon: a.icon });
  }
  try { localStorage.setItem(SEED_VERSION_KEY, String(SEED_VERSION)); }
  catch (e) { /* private mode — re-seed harmlessly each load */ }
}

export async function init() {
  await userFS.init();
  await ensureFolder('/Home/Desktop');
  await ensureFolder('/Home/Documents');
  await ensureFolder('/Home/Documents/Notes');
  await ensureFolder('/Home/Documents/Paintings');
  await ensureFolder('/Home/Trash');
  await seedDefaultDesktop();
}

// Convenience aggregate for callers that want the whole API as one object.
export const vfs = {
  init, list, stat, read,
  write, mkdir, patch, move, rename, remove,
  mkAlias, resolveAlias,
  moveToTrash, restoreFromTrash, emptyTrash,
  subscribe,
};

// Dev convenience: window.vfs in the browser console.
if (typeof window !== 'undefined') window.vfs = vfs;
