// Single sticky-note window. One textarea, autosaved to localStorage. Save
// is debounced so we don't write on every keystroke, but is also flushed on
// blur and pagehide so the latest text survives a crash/reload.

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { storage } from '../../app-state.js';
import { loadTemplate } from '../../template-loader.js';

const STORAGE_KEY = 'cb-notes-text';
const SAVE_DEBOUNCE_MS = 400;

let saveTimer = null;
let win = null;

function notesWin() { return win; }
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

export async function showNotes() {
  await ensureMounted();
  showWindowGroup(notesWin());
  // Defer focus until the show transition has the textarea on screen.
  setTimeout(() => { const a = notesArea(); if (a) a.focus(); }, 80);
}

export function hideNotes() {
  flushSave();
  const w = notesWin();
  if (w) hideWindowGroup(w);
}

function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const a = notesArea();
  if (!a) return;
  storage.set(STORAGE_KEY, a.value);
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
  area.value = storage.get(STORAGE_KEY, '');
  area.addEventListener('input', scheduleSave);
  area.addEventListener('blur', flushSave);
  // pagehide fires reliably on tab close / navigation, including on iOS
  // where 'beforeunload' is unreliable.
  window.addEventListener('pagehide', flushSave);
}
