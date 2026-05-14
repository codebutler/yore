// Single sticky-note window. One textarea, autosaved to localStorage. Save
// is debounced so we don't write on every keystroke, but is also flushed on
// blur and pagehide so the latest text survives a crash/reload.

import { showWindowGroup, hideWindowGroup } from '../../dock.js';
import { mountApp } from '../../app-mount.js';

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

let _mounted = false;
function ensureMounted() {
  if (_mounted) return;
  _mounted = true;
  initNotes();
}

export function showNotes() {
  ensureMounted();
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
  try { localStorage.setItem(STORAGE_KEY, a.value); } catch (e) { /* quota / private mode */ }
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
}

function buildBody() {
  const root = document.createElement('div');
  root.className = 'notes-body';
  const area = document.createElement('textarea');
  area.className = 'notes-text';
  area.id = 'notes-text';
  area.spellcheck = false;
  area.placeholder = 'Notes…';
  root.appendChild(area);
  return root;
}

export function initNotes() {
  win = mountApp({
    title: 'Notes',
    minimized: true,
    resizeY: true,
    body: buildBody,
  });
  const area = notesArea();
  try { area.value = localStorage.getItem(STORAGE_KEY) || ''; } catch (e) {}
  area.addEventListener('input', scheduleSave);
  area.addEventListener('blur', flushSave);
  // pagehide fires reliably on tab close / navigation, including on iOS
  // where 'beforeunload' is unreliable.
  window.addEventListener('pagehide', flushSave);
}
