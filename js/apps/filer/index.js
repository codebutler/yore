// Filer — single-pane icon grid for browsing the VFS. openFiler(path)
// reuses an existing window already showing that path (restoring it
// if minimized, activating it either way); otherwise mounts a new one
// and cascades it via app-mount's built-in offset.

import { mountApp } from '../../app-mount.js';
import { subscribe as vfsSubscribe, stat as vfsStat, moveToTrash } from '../../vfs/index.js';
import { activateWindow } from '../../window-manager/index.js';
import { showWindowGroup } from '../../window-actions.js';
import { openEntry as openFileEntry } from '../../file-opener.js';
import { arrowKeyTileNav } from '../../icon-tile.js';
import { isTextInput } from '../../keyboard.js';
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
    // Stub body — refresh() fills it after history + nav are wired,
    // so the initial render's `navigate` reference can't run inside
    // mountApp before const-declared `navigate` exists (TDZ).
    body: () => document.createElement('div'),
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

  await refresh(win, path);

  // Arrow keys move the selection through this window's grid. The
  // handler is set once per window; it queries the tiles fresh each
  // invocation so it picks up post-refresh DOM.
  const navHandler = arrowKeyTileNav({
    getTiles: () => [...win.querySelectorAll('.cb-filer-tile:not(.cb-filer-hide)')],
  });
  win.setKeyHandler((e) => {
    if (isTextInput(e)) return false;
    return navHandler(e);
  });

  // React to VFS changes that touch the visible folder OR any ancestor.
  // If the current folder has been moved/renamed/trashed/deleted out
  // from under the window, walk up to the nearest still-existing
  // ancestor and navigate there (replace, so history doesn't grow).
  const nav = buildNav(win);
  const unsub = vfsSubscribe('/', async (evt) => {
    const current = win._filerCurrentPath;
    // If the current folder (or any ancestor) was renamed/moved,
    // follow it to the new path — no need to walk up to a parent.
    if (evt.kind === 'move' && evt.from && evt.to) {
      if (current === evt.from || current.startsWith(evt.from + '/')) {
        const next = evt.to + current.slice(evt.from.length);
        // Rewrite history entries that referenced the old path so
        // Back/Forward stay coherent.
        win._filerHistory = win._filerHistory.map((h) =>
          (h === evt.from || h.startsWith(evt.from + '/'))
            ? evt.to + h.slice(evt.from.length)
            : h);
        nav(next, { replace: true });
        return;
      }
    }
    if (!evt.path.startsWith(current) && !current.startsWith(evt.path)) return;
    const recovered = await recoverIfMissing(win, nav);
    if (!recovered) refresh(win, current);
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
  body.appendChild(await renderFiler(path, buildNav(win)));
  // Update both the displayed title text AND the `label` attribute on
  // cb-window — the taskbar's MutationObserver in window-manager watches
  // the attribute, so without this the task button stays stale.
  const newLabel = pathLabel(path).toUpperCase();
  const title = win.querySelector('.cb-title');
  if (title) title.firstChild.nodeValue = newLabel;
  win.setAttribute('label', newLabel);
}

// Per-window nav helper: returns a `navigate(path, opts)` function with
// goBack / goForward / goUp methods (and matching can* predicates)
// attached so the toolbar can wire them directly without reaching into
// _filerHistory itself.
function buildNav(win) {
  function navigate(newPath, opts = {}) {
    newPath = normalizePath(newPath);
    const history = win._filerHistory;
    if (opts.replace) {
      history[win._filerIndex] = newPath;
    } else if (!opts.fromBack) {
      // Drop any forward history beyond current index.
      history.length = win._filerIndex + 1;
      history.push(newPath);
      win._filerIndex = history.length - 1;
    }
    refresh(win, newPath);
  }
  navigate.goBack = () => {
    if (win._filerIndex <= 0) return;
    win._filerIndex -= 1;
    refresh(win, win._filerHistory[win._filerIndex]);
  };
  navigate.goForward = () => {
    if (win._filerIndex >= win._filerHistory.length - 1) return;
    win._filerIndex += 1;
    refresh(win, win._filerHistory[win._filerIndex]);
  };
  navigate.goUp = () => {
    const p = win._filerCurrentPath;
    if (!p || p === '/') return;
    navigate(parentOf(p));
  };
  navigate.canGoBack    = () => win._filerIndex > 0;
  navigate.canGoForward = () => win._filerIndex < win._filerHistory.length - 1;
  navigate.canGoUp      = () => win._filerCurrentPath && win._filerCurrentPath !== '/';
  return navigate;
}

function parentOf(path) {
  if (path === '/') return '/';
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

// True if `path` exists and is a folder. '/' is always a folder.
async function isExistingFolder(path) {
  if (!path || path === '/') return true;
  const s = await vfsStat(path).catch(() => null);
  return !!(s && s.type === 'folder');
}

// If the window's current folder no longer exists (got moved, renamed,
// trashed, or deleted), navigate to the nearest still-existing
// ancestor. Returns true if it had to recover.
async function recoverIfMissing(win, nav) {
  const cur = win._filerCurrentPath;
  if (await isExistingFolder(cur)) return false;
  // Walk up until we find a real folder. '/' is always valid.
  let p = cur;
  while (p && p !== '/') {
    p = parentOf(p);
    if (await isExistingFolder(p)) break;
  }
  // Drop any history entry that's also missing — they'd just re-trigger
  // recovery on Back. Cheap to filter; size is bounded by user clicks.
  const keep = [];
  for (const h of win._filerHistory) {
    if (await isExistingFolder(h)) keep.push(h);
  }
  if (keep.length === 0) keep.push('/');
  win._filerHistory = keep;
  win._filerIndex = keep.length - 1;
  nav(p, { replace: true });
  return true;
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
