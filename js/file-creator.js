// File creator — the create-side mirror of file-opener.js.
//
// Apps declare their creatable types via the registry's `creates:`
// field. createFile(spec, parentPath) is the single entry point that
// turns that declaration into a real VFS record:
//
//   1. Allocate a unique name in `parentPath` (defaults to spec.defaultName).
//   2. Either run spec.create(parentPath) — full override — or write
//      spec.defaultRecord at `parentPath/<unique-name>`.
//
// The desktop "New" submenu (and any future folder-empty-area menu)
// builds its items from creatableFiles() and calls createFile() per
// click. No app-specific code in the menu surface.

import {
  list as vfsList,
  write as vfsWrite,
  mkdir as vfsMkdir,
} from './vfs/index.js';

async function uniqueName(parentPath, base) {
  const items = await vfsList(parentPath);
  const names = new Set(items.map((i) => i.name));
  if (!names.has(base)) return base;
  const ext = base.includes('.') ? base.match(/(\.[^.]+)?$/)[0] : '';
  const stem = base.replace(/(\.[^.]+)?$/, '');
  let n = 2;
  while (names.has(`${stem} ${n}${ext}`)) n++;
  return `${stem} ${n}${ext}`;
}

// Returns the full path of the newly-created entry.
export async function createFile(spec, parentPath) {
  if (typeof spec.create === 'function') {
    return spec.create(parentPath);
  }
  const name = await uniqueName(parentPath, spec.defaultName || 'New File');
  const path = parentPath.replace(/\/+$/, '') + '/' + name;
  if (spec.type === 'folder') {
    // Folders go through mkdir so the VFS gets a proper folder record
    // (no extra fields).
    await vfsMkdir(path);
  } else {
    await vfsWrite(path, spec.defaultRecord || { type: spec.type });
  }
  return path;
}
