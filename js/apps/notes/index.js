// Notes — one editable textarea per file, autosaved to the VFS. Opens
// a separate window per path; reopening a path that's already open
// focuses the existing window instead of duplicating it. The default
// "Notes" entry in the dock / start menu shows the scratch note at
// /Home/Documents/Notes/Scratch.txt.
//
// Save is debounced so we don't write on every keystroke, plus flushed
// on blur, on the X-button close, and on pagehide so the latest text
// survives a crash/reload.

import { showWindowGroup, hideWindowGroup, onBeforeClose } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { read as vfsRead, write as vfsWrite, subscribe as vfsSubscribe } from '../../vfs/index.js';

const DEFAULT_PATH = '/Home/Documents/Notes/Scratch.txt';
const SAVE_DEBOUNCE_MS = 400;

// Map<path, { win, area, saveTimer, path, mountPromise }>. mountPromise
// resolves to the entry itself once the window is built — handles the
// race where two near-simultaneous show(path) calls land before the
// first one finishes mounting.
const noteWindows = new Map();

// Only the scratch note counts for the dock/menu toggle. File-specific
// notes opened via Filer etc. are independent windows the toggle
// doesn't touch.
export function isVisible() {
  const entry = noteWindows.get(DEFAULT_PATH);
  return !!(entry && entry.win && isWinVisible(entry.win));
}

function isWinVisible(win) {
  return !win.classList.contains('minimized') && !win.dataset.closed;
}

export async function show(path) {
  const target = path || DEFAULT_PATH;
  const entry = await ensureNoteWindow(target);
  showWindowGroup(entry.win);
  setTimeout(() => entry.area?.focus(), 80);
}

export function hide() {
  const entry = noteWindows.get(DEFAULT_PATH);
  if (entry && entry.win) {
    flushSave(entry);
    hideWindowGroup(entry.win);
  }
}

async function ensureNoteWindow(path) {
  const existing = noteWindows.get(path);
  if (existing) return existing.mountPromise;
  const entry = { win: null, area: null, saveTimer: null, path };
  // Store the entry up front so a second concurrent call gets the
  // same promise and doesn't create a duplicate window.
  entry.mountPromise = buildNoteWindow(entry).then(() => entry);
  noteWindows.set(path, entry);
  return entry.mountPromise;
}

async function buildNoteWindow(entry) {
  entry.win = await mountApp({
    app: 'notes',
    title: entry.path,
    label: pathLabel(entry.path).toUpperCase(),
    minimized: true,
    resizeY: true,
    noMaximize: true,
    body: () => loadTemplate('templates/notes.html', 'tpl-notes'),
  });
  entry.area = entry.win.querySelector('#notes-text');
  await loadInto(entry);
  entry.area.addEventListener('input', () => scheduleSave(entry));
  entry.area.addEventListener('blur', () => flushSave(entry));
}

async function loadInto(entry) {
  let body = '';
  try {
    const rec = await vfsRead(entry.path);
    body = rec.body || '';
  } catch (e) {
    body = '';
  }
  if (entry.area) entry.area.value = body;
}

function flushSave(entry) {
  if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
  if (!entry.area || !entry.path) return;
  vfsWrite(entry.path, { type: 'doc', creator: 'notes', body: entry.area.value }).catch((err) => {
    console.error('[notes] save failed:', err);
  });
}

function scheduleSave(entry) {
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

function pathLabel(path) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base.replace(/\.txt$/i, '') || 'Notes';
}

// Save on close so unsaved keystrokes survive the user clicking X.
// Closed windows stay in the DOM (data-closed=1) — reopening the same
// path via show(path) restores it instead of building a fresh one.
onBeforeClose((win) => {
  for (const entry of noteWindows.values()) {
    if (entry.win === win) { flushSave(entry); return; }
  }
});

// Save every open note on page hide.
window.addEventListener('pagehide', () => {
  for (const entry of noteWindows.values()) flushSave(entry);
});

// Follow the file when it's renamed/moved elsewhere — re-key the map
// to the new path and update the window's title attribute + titlebar
// label so the next save lands at the new location.
vfsSubscribe('/', (evt) => {
  if (evt.kind !== 'move' || !evt.from || !evt.to) return;
  const entry = noteWindows.get(evt.from);
  if (!entry) return;
  noteWindows.delete(evt.from);
  entry.path = evt.to;
  noteWindows.set(evt.to, entry);
  if (entry.win) {
    entry.win.setAttribute('title', evt.to);
    const newLabel = pathLabel(evt.to).toUpperCase();
    entry.win.setAttribute('label', newLabel);
    const titleEl = entry.win.querySelector('.cb-title');
    if (titleEl?.firstChild) titleEl.firstChild.nodeValue = newLabel;
  }
});

// File-opener entry point. Called by file-opener.js when a `doc` type
// (or a file with creator='notes') is double-clicked.
export function openFile(entry) {
  if (entry?.path) show(entry.path);
}
