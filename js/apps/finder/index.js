// Finder — single-pane icon grid for browsing the VFS. Each call to
// openFinder(path) opens a NEW window at that path, cascading per
// instance via app-mount's built-in cascade.

import { mountApp } from '../../app-mount.js';
import { list as vfsList, stat as vfsStat, subscribe as vfsSubscribe, resolveAlias, moveToTrash } from '../../vfs/index.js';
import { launchApp } from '../../app-registry.js';
import { activateWindow } from '../../window-manager/index.js';
import { setWallpaper } from '../../desktop/wallpaper.js';
import { renderFinder } from './render.js';

// Open a finder window at `path`. Always creates a new instance —
// multiple finder windows can coexist (different paths, or revisiting).
export async function openFinder(path = '/') {
  const win = await mountApp({
    title: 'Finder',
    label: pathLabel(path),
    // Address bar + status bar + at least one icon row of grid have to
    // fit, so the user can't shrink the window past where they'd clip.
    minWidth:  200,
    minHeight: 180,
    body: () => renderFinder(path, navigate),
  });
  // Reasonable default size — without this the window stretches to
  // a single icon column. cb-finder-grid's auto-fill min 80px needs
  // breathing room.
  if (!win.style.width)  win.style.width  = '420px';
  if (!win.style.height) win.style.height = '320px';
  if (typeof win.applyHeight === 'function') win.applyHeight(320);

  // History per instance — pushed on navigate, popped on back.
  win._finderHistory = [path];
  win._finderIndex = 0;

  function navigate(newPath, opts = {}) {
    const idx = win._finderIndex;
    const history = win._finderHistory;
    if (opts.replace) {
      history[idx] = newPath;
    } else if (!opts.fromBack) {
      // Drop any forward history beyond current index.
      history.length = idx + 1;
      history.push(newPath);
      win._finderIndex = history.length - 1;
    }
    refresh(win, newPath);
  }

  // Track navigation so the address bar + body re-render on subscribe
  // change for the current path only.
  const unsub = vfsSubscribe('/', (evt) => {
    const current = win._finderHistory[win._finderIndex];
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
  const body = win.querySelector('cb-body');
  if (!body) return;
  while (body.firstChild) body.removeChild(body.firstChild);
  body.appendChild(await renderFinder(path, (p, opts) => {
    win._finderHistory[win._finderIndex] = win._finderHistory[win._finderIndex]; // no-op
    if (opts && opts.fromBack) {
      win._finderIndex = Math.max(0, win._finderIndex - 1);
    } else {
      win._finderHistory.length = win._finderIndex + 1;
      win._finderHistory.push(p);
      win._finderIndex = win._finderHistory.length - 1;
    }
    refresh(win, p);
  }));
  // Update title to reflect new path.
  const title = win.querySelector('.cb-title');
  if (title) title.firstChild.nodeValue = pathLabel(path).toUpperCase();
}

function pathLabel(path) {
  if (path === '/') return 'PC';
  const i = path.lastIndexOf('/');
  return i < 0 ? path : (path.slice(i + 1) || '/');
}

// Open an entry (called by render.js on double-click of a row).
export async function openEntry(entry) {
  let target = entry;
  if (entry.type === 'alias') {
    const resolved = await resolveAlias(entry.path);
    if (!resolved) return; // broken alias — caller could toast
    target = resolved;
  }
  if (target.type === 'folder') return openFinder(target.path);
  if (target.type === 'app' || target.type === 'game') {
    if (target.appId) launchApp(target.appId);
    return;
  }
  if (target.type === 'wallpaper') {
    if (target.appId) await setWallpaper(target.appId);
    return;
  }
  if (target.type === 'saver' && target.appId) {
    launchApp(target.appId);
    return;
  }
  if (target.type === 'doc') {
    document.dispatchEvent(new CustomEvent('cb-open-doc', { detail: { path: target.path } }));
    return;
  }
  if (target.type === 'music') {
    document.dispatchEvent(new CustomEvent('cb-open-music', { detail: target }));
    return;
  }
  if (target.type === 'shortcut') {
    if (!target.target) return;  // inert shortcut
    // External URL → open in a new tab. /Pages path → cb-open-page so
    // the Browser app handles it. /Applications/X.app → launch.
    if (/^https?:\/\//i.test(target.target)) {
      window.open(target.target, '_blank', 'noopener');
    } else if (target.target.startsWith('/Pages/')) {
      document.dispatchEvent(new CustomEvent('cb-open-page', { detail: { path: target.target } }));
    } else {
      // Treat as a VFS path to resolve.
      const resolved = await import('../../vfs/index.js').then((m) => m.stat(target.target));
      if (resolved) openEntry(resolved);
    }
    return;
  }
}

// Registry adapter — Finder registers as kind:'app' but skips the
// usual show/hide toggle. show() opens a new instance at /.
export function showFinder()       { return openFinder('/'); }
export function hideFinder()       { /* no-op — multi-instance, no toggle */ }
export function isFinderVisible()  { return false; }

// Wire desktop double-click events to open a Finder.
document.addEventListener('cb-open-folder', (e) => {
  openFinder(e.detail?.path || '/');
});

export { moveToTrash };
