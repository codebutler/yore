// System-level "Document window" helper. Owns:
//   - draft path/name allocation under /Home/Library/<AppLabel>/Drafts/
//   - the click-the-title menu (New / Open / Rename / Move / Duplicate)
//
// Wired in by app-mount.js when a mountWindow manifest carries a
// `document: { type, appLabel, fileIcon, draftBody, open }` field:
//   - type      file-record type code (e.g. 'doc', 'sheet', 'txt', 'image')
//   - appLabel  human-cased dir segment ('Doc', 'Sheet', 'Text', 'Paint')
//   - fileIcon  px-icon class for the title-bar file glyph
//   - draftBody record body to write for a freshly-created draft
//                (object — type/creator/body fields, same shape an app
//                 normally writes via vfs.write)
//   - open(path) called for New (with no arg) and Open/Duplicate (with
//                the path of the file to open). Returns whatever the
//                app's show() returns; the menu doesn't await it.
//
// The current path of a document window is resolved at action time via
// vfs.pathFor(win.dataset.instanceKey), so renames + moves don't need
// the app to push updates here — followById on the app side keeps the
// label fresh, and pathFor keeps menu actions correct.

import {
  mkdir as vfsMkdir,
  write as vfsWrite,
  move as vfsMove,
  copy as vfsCopy,
  pathFor as vfsPathFor,
  list as vfsList,
} from './vfs/index.js';

const LIBRARY_ROOT = '/Home/Library';

function draftsDir(appLabel) {
  return `${LIBRARY_ROOT}/${appLabel}/Drafts`;
}

// mkdir each segment of /Home/Library/<appLabel>/Drafts/. mkdir returns
// silently when the path already exists as a folder; the catch is the
// project-wide idiom (matches ensureParentFolders in doc/sheet/text) for
// the rare case a backend signals already-exists via err.code.
async function ensureDraftsDir(appLabel) {
  const segments = ['Home', 'Library', appLabel, 'Drafts'];
  let cur = '';
  for (const seg of segments) {
    cur += '/' + seg;
    if (cur === '/Home') continue;
    try { await vfsMkdir(cur); }
    catch (err) {
      if (err?.code !== 'EEXIST' && err?.code !== 'EISDIR') throw err;
    }
  }
  return draftsDir(appLabel);
}

// Next unused "Draft" / "Draft 2" / "Draft 3" basename in the drafts dir.
// Walks the directory listing once; picks the smallest N ≥ 1 such that
// "Draft" (N=1) or "Draft N" (N≥2) is unused. Skipped names (user
// deleted Draft 3 while Draft 2 and 4 remain) get reclaimed.
export async function nextDraftName(appLabel) {
  const dir = draftsDir(appLabel);
  let entries = [];
  try { entries = await vfsList(dir); } catch { entries = []; }
  const used = new Set(entries.map((e) => e.name));
  if (!used.has('Draft')) return 'Draft';
  for (let n = 2; n < 10000; n++) {
    const candidate = `Draft ${n}`;
    if (!used.has(candidate)) return candidate;
  }
  // Cosmically unreachable.
  return `Draft ${Date.now()}`;
}

// Allocate a draft path + write the initial record. Returns the
// absolute path of the newly-created draft.
export async function createDraft(documentCfg) {
  await ensureDraftsDir(documentCfg.appLabel);
  const dir = draftsDir(documentCfg.appLabel);
  const name = await nextDraftName(documentCfg.appLabel);
  const path = `${dir}/${name}`;
  const body = typeof documentCfg.draftBody === 'function'
    ? documentCfg.draftBody()
    : documentCfg.draftBody;
  await vfsWrite(path, body);
  return path;
}

// Returns the current absolute path of the document this cb-window is
// showing. Reads dataset.instanceKey (the inode) and resolves to a
// path via vfs.pathFor — survives renames/moves without callbacks.
// Returns null if the window has no instanceKey or the inode is gone.
export async function currentPath(win) {
  const id = win?.dataset?.instanceKey;
  if (!id) return null;
  try { return await vfsPathFor(id); }
  catch { return null; }
}

// Opens the document-window menu anchored to the clicked title region.
// Implementation lives in this module; this is the entry point app-mount
// dispatches to from a title click. Currently a stub — a follow-up commit
// fills it in.
export async function openDocumentMenu(_win, _documentCfg, _anchorEl) {
}
