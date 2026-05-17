// Notes — one editable textarea per file, autosaved to the VFS. Opens
// a separate window per file; reopening a file that's already open
// focuses the existing window instead of duplicating it. The default
// "Notes" entry in the dock / start menu shows the scratch note at
// /Home/Documents/Notes/Scratch.
//
// Files are tracked by their VFS inode id, not by path. Saves go
// through writeById, so renaming / moving the file underneath an open
// editor just keeps working — followById updates the window's
// titlebar to reflect the new path.
//
// Save is debounced, plus flushed on blur, on the X-button close,
// and on pagehide.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { stat as vfsStat, readById, writeById, write as vfsWrite, isWritablePath } from '../../vfs/index.js';
import { followById } from '../../follow-by-id.js';
import { on as busOn } from '../../bus.js';

const DEFAULT_PATH = '/Home/Documents/Notes/Scratch';
const SAVE_DEBOUNCE_MS = 400;

// First-open welcome content for the scratch note. Bumping the version
// re-seeds on next open, but only if the file is missing or empty —
// existing user content is never clobbered.
const SCRATCH_SEED_VERSION = 1;
const SCRATCH_SEED_VERSION_KEY = 'cb.notes-scratch-seed-version';
const DEFAULT_SCRATCH_BODY = `hi!

scratch pad — type whatever. autosaves as you go.

a few things to try:
  · right-click the desktop → new folder / new note
  · space on a desktop icon = quick look
  · drag files into Drop Box to share over the network
  · taskbar bottom-left has Quick Launch — one-click to your pinned apps

clear this whenever. it won't come back unless you delete the file itself.
`;

// Seed the scratch note's welcome body. Runs on first show(DEFAULT_PATH)
// per browser. Idempotent + version-gated — seed when missing OR empty
// (empty is the bare-create shape from a prior open-without-typing).
async function ensureScratchSeeded() {
  const stored = parseInt(localStorage.getItem(SCRATCH_SEED_VERSION_KEY) || '0', 10);
  if (stored === SCRATCH_SEED_VERSION) return;
  const existing = await vfsStat(DEFAULT_PATH).catch(() => null);
  let body = '';
  if (existing) {
    try {
      const rec = await readById(existing.id);
      body = rec?.body || '';
    } catch { /* unreadable — treat as empty */ }
  }
  if (!existing || !body) {
    await vfsWrite(DEFAULT_PATH, { type: 'doc', creator: 'notes', body: DEFAULT_SCRATCH_BODY });
  }
  try { localStorage.setItem(SCRATCH_SEED_VERSION_KEY, String(SCRATCH_SEED_VERSION)); }
  catch { /* private mode */ }
}

// Map<id, { win, area, saveTimer, id, path, mountPromise }>. id is the
// stable inode (survives renames); path is the latest known path
// (display only, updated via followById).
const noteWindows = new Map();

// The scratch note is special — kept open by id once we've seen it,
// so the dock/menu toggle and isVisible() can answer without scanning
// for a path that might have moved.
let scratchId = null;

function isWinVisible(win) {
  return !win.classList.contains('minimized') && !win.dataset.closed;
}

export function isVisible() {
  if (!scratchId) return false;
  const entry = noteWindows.get(scratchId);
  return !!(entry && entry.win && isWinVisible(entry.win));
}

// show(path) — opens (or focuses) the note at `path`. Path is resolved
// to an inode once; from then on everything is id-keyed.
export async function show(path) {
  const target = path || DEFAULT_PATH;
  // Scratch gets a welcome body on first ever open; ensureScratchSeeded
  // is a no-op after the seed-version has been stored.
  if (target === DEFAULT_PATH) await ensureScratchSeeded();
  // Resolve path → id (creating the file lazily for the scratch note
  // if it's missing). This sometimes races a freshly-mkdir'd parent
  // folder — fall back to write() which auto-creates if missing.
  let entryStat = await vfsStat(target).catch(() => null);
  if (!entryStat) {
    if (!isWritablePath(target)) {
      // Read-only target that doesn't exist (e.g. a stale /Network alias).
      // Nothing to display.
      console.warn('[notes] cannot open missing read-only file:', target);
      return;
    }
    const created = await vfsWrite(target, { type: 'doc', creator: 'notes', body: '' });
    entryStat = created;
  }
  const id = entryStat.id;
  if (target === DEFAULT_PATH) scratchId = id;
  const noteEntry = await ensureNoteWindow(id, entryStat.path);
  showWindowGroup(noteEntry.win);
  setTimeout(() => {
    const area = noteEntry.area;
    if (!area) return;
    area.focus();
    // focus() scrolls the caret into view, which puts us at the bottom
    // for any note that overflows; reset to top on launch.
    area.setSelectionRange(0, 0);
    area.scrollTop = 0;
  }, 80);
}

export function hide() {
  if (!scratchId) return;
  const entry = noteWindows.get(scratchId);
  if (entry && entry.win) {
    flushSave(entry);
    hideWindowGroup(entry.win);
  }
}

async function ensureNoteWindow(id, path) {
  const existing = noteWindows.get(id);
  if (existing) return existing.mountPromise;
  const entry = { win: null, area: null, saveTimer: null, id, path };
  entry.mountPromise = buildNoteWindow(entry).then(() => entry);
  noteWindows.set(id, entry);
  return entry.mountPromise;
}

async function buildNoteWindow(entry) {
  entry.win = await mountApp({
    app: 'notes',
    // Use the id as the underlying title so cb-window's queries by
    // title can find this exact window; label is the user-facing name
    // and updates on rename.
    title: 'note:' + entry.id,
    label: pathLabel(entry.path).toUpperCase(),
    minimized: true,
    noMaximize: true,
    body: () => loadTemplate('js/apps/notes/template.html', 'tpl-notes'),
  });
  entry.area = entry.win.querySelector('#notes-text');
  entry.banner = entry.win.querySelector('.notes-banner');
  applyWritability(entry);
  await loadInto(entry);
  entry.area.addEventListener('input', () => scheduleSave(entry));
  entry.area.addEventListener('blur', () => flushSave(entry));
  // Follow the file: rename → titlebar label updates; remove → close.
  entry.unfollow = followById(entry.id, /** @type {any} */ ({
    onPath: (newPath) => {
      entry.path = newPath;
      updateTitle(entry);
      applyWritability(entry);
    },
    onGone: () => {
      // File deleted underneath us — close the window quietly.
      hideWindowGroup(entry.win);
      noteWindows.delete(entry.id);
      entry.unfollow?.();
    },
  }));
}

// Sync the textarea's readonly state + banner visibility to the path's
// current writability. Called at mount and on rename (a file moving into
// or out of a read-only mount).
function applyWritability(entry) {
  if (!entry.area) return;
  const writable = isWritablePath(entry.path);
  entry.writable = writable;
  entry.area.readOnly = !writable;
  if (entry.banner) entry.banner.hidden = writable;
}

function updateTitle(entry) {
  if (!entry.win) return;
  const newLabel = pathLabel(entry.path).toUpperCase();
  entry.win.setAttribute('label', newLabel);
  const titleEl = entry.win.querySelector('.cb-title');
  if (titleEl?.firstChild) titleEl.firstChild.nodeValue = newLabel;
}

async function loadInto(entry) {
  let body = '';
  try {
    const rec = await readById(entry.id);
    body = rec.body || '';
  } catch {
    body = '';
  }
  if (entry.area) entry.area.value = body;
}

function flushSave(entry) {
  if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
  if (!entry.area || !entry.id) return;
  if (entry.writable === false) return;
  writeById(entry.id, { type: 'doc', creator: 'notes', body: entry.area.value })
    .catch((err) => {
      console.error('[notes] save failed:', err);
      showSaveErrorToast(entry, err);
    });
}

function showSaveErrorToast(entry, err) {
  const toast = document.createElement('div');
  toast.className = 'cb-toast cb-selectable';
  const msg = err && err.code === 'EROFS'
    ? `"${pathLabel(entry.path)}" is read-only — changes not saved.`
    : `Could not save "${pathLabel(entry.path)}".`;
  toast.textContent = msg;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 5000);
}

function scheduleSave(entry) {
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

function pathLabel(path) {
  if (!path) return 'Notes';
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base || 'Notes';
}

// Save on close so unsaved keystrokes survive the user clicking X.
busOn(TOPIC_BEFORE_CLOSE, (win) => {
  for (const entry of noteWindows.values()) {
    if (entry.win === win) { flushSave(entry); return; }
  }
});

// Save every open note on page hide.
window.addEventListener('pagehide', () => {
  for (const entry of noteWindows.values()) flushSave(entry);
});

// File-opener entry point. Called by file-opener.js when a `doc` type
// (or a file with creator='notes') is double-clicked. Entry carries
// the id from the VFS list/stat call that sourced it.
export function openFile(entry) {
  if (entry?.path) show(entry.path);
}
