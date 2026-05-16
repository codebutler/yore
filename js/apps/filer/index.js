// Filer — single-pane icon grid for browsing the VFS. openFiler(path)
// reuses an existing window already showing that path (restoring it
// if minimized, activating it either way); otherwise mounts a new one
// and cascades it via app-mount's built-in offset.

import { mountApp } from '../../app-mount.js';
import { subscribe as vfsSubscribe, moveToTrash } from '../../vfs/index.js';
import { activateWindow } from '../../window-manager/index.js';
import { showWindowGroup } from '../../window-actions.js';
import { openEntry as openFileEntry } from '../../file-opener.js';
import { renderFiler } from './render.js';

function normalizePath(p) {
  if (!p) return '/';
  if (p === '/') return '/';
  return p.replace(/\/+$/, '') || '/';
}

// Find an open filer window currently displaying `path`, or null.
// Closed windows (data-closed=1) are skipped so the next open creates
// a fresh instance.
function findFilerForPath(path) {
  for (const win of document.querySelectorAll('cb-window[app="filer"]')) {
    if (win.dataset.closed) continue;
    if (win._filerCurrentPath === path) return win;
  }
  return null;
}

// Open `path` in Filer. Re-uses an existing window for the same path
// (focuses + restores if minimized) instead of stacking duplicates.
export async function openFiler(path = '/') {
  path = normalizePath(path);

  const existing = findFilerForPath(path);
  if (existing) {
    if (existing.classList.contains('minimized')) {
      showWindowGroup(existing);
    } else {
      activateWindow(existing);
    }
    return existing;
  }

  const win = await mountApp({
    app: 'filer',
    title: 'Filer',
    label: pathLabel(path),
    // Address bar + status bar + at least one icon row of grid have to
    // fit, so the user can't shrink the window past where they'd clip.
    minWidth:  200,
    minHeight: 180,
    body: () => renderFiler(path, navigate),
  });
  // Reasonable default size — without this the window stretches to
  // a single icon column. cb-filer-grid's auto-fill min 80px needs
  // breathing room.
  if (!win.style.width)  win.style.width  = '420px';
  if (!win.style.height) win.style.height = '320px';
  if (typeof win.applyHeight === 'function') win.applyHeight(320);

  // History per instance — pushed on navigate, popped on back.
  win._filerHistory = [path];
  win._filerIndex = 0;
  win._filerCurrentPath = path;

  function navigate(newPath, opts = {}) {
    const idx = win._filerIndex;
    const history = win._filerHistory;
    if (opts.replace) {
      history[idx] = newPath;
    } else if (!opts.fromBack) {
      // Drop any forward history beyond current index.
      history.length = idx + 1;
      history.push(newPath);
      win._filerIndex = history.length - 1;
    }
    refresh(win, newPath);
  }

  // Track navigation so the address bar + body re-render on subscribe
  // change for the current path only.
  const unsub = vfsSubscribe('/', (evt) => {
    const current = win._filerHistory[win._filerIndex];
    if (!evt.path.startsWith(current) && !current.startsWith(evt.path)) return;
    refresh(win, current);
  });
  // Cleanup on close (window removal).
  const obs = new MutationObserver(() => {
    if (!document.body.contains(win)) {
      unsub();
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });

  activateWindow(win);
  return win;
}

async function refresh(win, path) {
  path = normalizePath(path);
  win._filerCurrentPath = path;
  const body = win.querySelector('cb-body');
  if (!body) return;
  while (body.firstChild) body.removeChild(body.firstChild);
  body.appendChild(await renderFiler(path, (p, opts) => {
    win._filerHistory[win._filerIndex] = win._filerHistory[win._filerIndex]; // no-op
    if (opts && opts.fromBack) {
      win._filerIndex = Math.max(0, win._filerIndex - 1);
    } else {
      win._filerHistory.length = win._filerIndex + 1;
      win._filerHistory.push(p);
      win._filerIndex = win._filerHistory.length - 1;
    }
    refresh(win, p);
  }));
  // Update both the displayed title text AND the `label` attribute on
  // cb-window — the taskbar's MutationObserver in window-manager watches
  // the attribute, so without this the task button stays stale.
  const newLabel = pathLabel(path).toUpperCase();
  const title = win.querySelector('.cb-title');
  if (title) title.firstChild.nodeValue = newLabel;
  win.setAttribute('label', newLabel);
}

function pathLabel(path) {
  if (path === '/') return 'PC';
  const i = path.lastIndexOf('/');
  return i < 0 ? path : (path.slice(i + 1) || '/');
}

// Open an entry (called by render.js on double-click of a row).
// All dispatch logic lives in file-opener.js — Filer just forwards.
export const openEntry = openFileEntry;

// Standardized registry surface. Filer is multi-instance — show()
// always opens a new window at /. hide() / isVisible() are no-ops
// because the launcher's "toggle" semantics don't fit a multi-instance
// app; closing happens per-window via the titlebar X.
export function show()       { return openFiler('/'); }
export function hide()       { /* no-op — multi-instance */ }
export function isVisible()  { return false; }

// File-opener entry point. Called by file-opener.js when a `folder`
// entry is double-clicked.
export function openFile(entry) {
  openFiler(entry?.path || '/');
}

export { moveToTrash };
