// Notes — one editable textarea, autosaved to the VFS. The app now
// supports being pointed at a specific file: showNotes() opens the
// default scratch note (/Home/User/Documents/Notes/Scratch.txt), and
// showNotes(path) opens any other note (e.g. when the user double-
// clicks a Note on the desktop or in Finder).
//
// Save is debounced so we don't write on every keystroke, plus flushed
// on blur and pagehide so the latest text survives a crash/reload.

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { stat as vfsStat, read as vfsRead, write as vfsWrite } from '../../vfs/index.js';

const DEFAULT_PATH = '/Home/User/Documents/Notes/Scratch.txt';
const SAVE_DEBOUNCE_MS = 400;

let saveTimer = null;
let win = null;
let currentPath = DEFAULT_PATH;

function notesWin()  { return win; }
function notesArea() { return win && win.querySelector('#notes-text'); }

export function isNotesVisible() {
  const w = notesWin();
  return !!(w && !w.classList.contains('minimized'));
}

let mountPromise = null;
function ensureMounted() {
  if (!mountPromise) mountPromise = initNotes();
  return mountPromise;
}

export async function showNotes(path) {
  await ensureMounted();
  if (path && path !== currentPath) await openPath(path);
  else await openPath(currentPath);
  showWindowGroup(notesWin());
  setTimeout(() => { const a = notesArea(); if (a) a.focus(); }, 80);
}

export function hideNotes() {
  flushSave();
  const w = notesWin();
  if (w) hideWindowGroup(w);
}

async function openPath(path) {
  flushSave();
  currentPath = path;
  const area = notesArea();
  if (!area) return;
  // Load existing content; create the file lazily on first save.
  let body = '';
  try {
    const rec = await vfsRead(path);
    body = rec.body || '';
  } catch (e) {
    body = '';
  }
  area.value = body;
  if (win) {
    const title = win.querySelector('.cb-title');
    if (title) title.firstChild.nodeValue = pathLabel(path).toUpperCase();
  }
}

function pathLabel(path) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base.replace(/\.txt$/i, '') || 'Notes';
}

function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const a = notesArea();
  if (!a || !currentPath) return;
  vfsWrite(currentPath, { type: 'doc', body: a.value }).catch((err) => {
    console.error('[notes] save failed:', err);
  });
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
}

export async function initNotes() {
  win = await mountApp({
    title: 'Notes',
    minimized: true,
    resizeY: true,
    body: () => loadTemplate('templates/notes.html', 'tpl-notes'),
  });
  const area = notesArea();
  await openPath(DEFAULT_PATH);
  area.addEventListener('input', scheduleSave);
  area.addEventListener('blur', flushSave);
  window.addEventListener('pagehide', flushSave);
}

// Desktop / finder double-click on a doc routes here.
document.addEventListener('cb-open-doc', (e) => {
  const path = e.detail?.path;
  if (path) showNotes(path);
});
