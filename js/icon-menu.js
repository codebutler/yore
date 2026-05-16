// Shared context-menu builders for file/folder icons. Used by both the
// desktop (cb-desktop-icon right-click) and Filer (tile right-click +
// empty-area right-click). Same code path both places so behavior stays
// consistent.

import { openContextMenu } from './context-menu.js';
import {
  moveToTrash as vfsMoveToTrash,
  restoreFromTrash as vfsRestoreFromTrash,
  move as vfsMove,
  mkdir as vfsMkdir,
  write as vfsWrite,
  list as vfsList,
  stat as vfsStat,
  isWritablePath,
} from './vfs/index.js';
import { showProperties } from './properties-window.js';

const TRASH_PREFIX = '/Home/Trash/';
function isInTrash(path) {
  return typeof path === 'string' && path.startsWith(TRASH_PREFIX);
}

// Entry-level writability — listing-mount-served entries (pages,
// shortcuts, apps, music) are read-only regardless of the parent path.
// Backend-served records (folder/doc/alias) are writable.
const WRITABLE_TYPES = new Set(['folder', 'doc', 'alias']);
function isWritableEntry(entry) {
  return !!entry && WRITABLE_TYPES.has(entry.type) && isWritablePath(entry.path);
}

function basename(path) {
  if (!path || path === '/') return '';
  return path.slice(path.lastIndexOf('/') + 1);
}

function dirname(path) {
  if (path === '/') return '/';
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

async function uniqueName(parent, base) {
  const items = await vfsList(parent);
  const names = new Set(items.map((e) => e.name));
  if (!names.has(base)) return base;
  const m = base.match(/^(.*?)(\.[^.]+)?$/);
  const stem = m[1];
  const ext = m[2] || '';
  let n = 2;
  while (names.has(`${stem} ${n}${ext}`)) n++;
  return `${stem} ${n}${ext}`;
}

async function renameEntry(entry) {
  const oldName = entry.name;
  const next = prompt('Rename to:', oldName);
  if (!next || next === oldName) return;
  const parent = dirname(entry.path);
  const dst = parent + '/' + next;
  try {
    await vfsMove(entry.path, dst);
  } catch (e) {
    console.error('[icon-menu] rename failed:', e);
  }
}

async function newFolder(parentPath) {
  const name = await uniqueName(parentPath, 'New Folder');
  await vfsMkdir(parentPath + '/' + name);
}

async function newNote(parentPath) {
  const name = await uniqueName(parentPath, 'New Note.txt');
  await vfsWrite(parentPath + '/' + name, { type: 'doc', body: '' });
}

// onOpen: callback that opens the entry (caller supplies — usually
// passes desktop's or Filer's openEntry).
export function openIconMenu(x, y, entry, { onOpen } = {}) {
  const writable = isWritableEntry(entry);
  const inTrash  = isInTrash(entry.path);
  // Items in the trash get Restore instead of Move to Trash.
  const items = [
    { label: 'Open',     action: () => onOpen?.(entry) },
    { separator: true },
    { label: 'Rename',   action: () => renameEntry(entry), disabled: !writable || inTrash },
    inTrash
      ? { label: 'Restore',        action: () => vfsRestoreFromTrash(entry.path) }
      : { label: 'Move to Trash',  action: () => vfsMoveToTrash(entry.path), disabled: !writable },
    { separator: true },
    { label: 'Info', action: () => showProperties(entry) },
  ];
  openContextMenu(x, y, items);
}

// Right-click on the empty area of a folder.
export function openFolderMenu(x, y, folderPath, { onRefresh } = {}) {
  const writable = isWritablePath(folderPath);
  const items = [
    { label: 'New Folder', action: () => newFolder(folderPath), disabled: !writable },
    { label: 'New Note',   action: () => newNote(folderPath),   disabled: !writable },
    { separator: true },
    { label: 'Refresh',    action: () => onRefresh?.() },
  ];
  openContextMenu(x, y, items);
}
