// Build the filer body: address bar + body (icon grid OR cb-table list)
// + status footer. Async because vfs.list is async.
//
// View modes: 'icons' (default) and 'list'. Toggle via toolbar buttons;
// choice persists globally in localStorage ('filer.viewMode').

import { stat as vfsStat } from '../../vfs/index.js';
import { createFolderView } from '../../folder-view.js';

const VIEW_KEY = 'filer.viewMode';
function getViewMode() {
  try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'icons'; }
  catch { return 'icons'; }
}
function setViewMode(mode) {
  try { localStorage.setItem(VIEW_KEY, mode); } catch {}
}

/**
 * @param {string} path
 * @param {any} navigate
 * @param {{ selectedPaths?: Set<string> }} [opts]
 */
export async function renderFiler(path, navigate, opts = {}) {
  const selectedPaths = opts.selectedPaths || new Set();
  const root = document.createElement('div');
  root.className = 'cb-filer';

  // Toolbar: Back / Forward / Up + editable path. Nav buttons are
  // disabled when their action isn't valid. The path is an <input> that
  // looks flat until focused — Enter navigates, Escape (or blur)
  // reverts. Built on <cb-toolbar> so mobile touch-target sizing applies
  // automatically.
  const toolbar = document.createElement('cb-toolbar');
  toolbar.className = 'cb-filer-toolbar';

  toolbar.appendChild(iconBtn('px-arrow-left',  'Back',    navigate.goBack,    !navigate.canGoBack?.()));
  toolbar.appendChild(iconBtn('px-arrow-right', 'Forward', navigate.goForward, !navigate.canGoForward?.()));
  toolbar.appendChild(iconBtn('px-arrow-up',    'Up',      navigate.goUp,      !navigate.canGoUp?.()));

  const addr = document.createElement('input');
  addr.type = 'text';
  addr.className = 'cb-input-flat cb-filer-path';
  addr.value = path;
  addr.spellcheck = false;
  addr.autocapitalize = 'off';
  addr.autocomplete = 'off';
  addr.addEventListener('focus', () => addr.select());
  addr.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const raw = addr.value.trim();
      if (!raw) { addr.value = path; addr.blur(); return; }
      // Normalize before validating so trailing slashes don't trip stat.
      const target = raw === '/' ? '/' : raw.replace(/\/+$/, '') || '/';
      if (target === path) { addr.blur(); return; }
      if (target !== '/') {
        const s = await vfsStat(target).catch(() => null);
        if (!s || s.type !== 'folder') {
          // Bad path — flash a revert + reselect so the user can retry.
          addr.value = path;
          addr.select();
          return;
        }
      }
      navigate(target);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      addr.value = path;
      addr.blur();
    }
  });
  // Silent revert if the user clicks away without committing — keeps the
  // displayed path in sync with the actual current folder.
  addr.addEventListener('blur', () => { addr.value = path; });
  toolbar.appendChild(addr);

  // View-mode toggle (icons | list). Default = icons. Single button —
  // its icon shows the OTHER mode (i.e., what the click will switch to),
  // matching the "click here to do X" affordance. Tooltip names the
  // destination too.
  const mode = getViewMode();
  const other = mode === 'icons' ? 'list' : 'icons';
  const otherIcon  = other === 'list' ? 'px-bulletlist' : 'px-grid-2x2';
  const otherLabel = other === 'list' ? 'List view' : 'Icon view';
  toolbar.appendChild(viewBtn(otherIcon, 'Switch to ' + otherLabel, false, () => {
    setViewMode(other);
    navigate(path, { replace: true });
  }));

  root.appendChild(toolbar);

  // Status footer — the count is filled by the folder-view's onListChange
  // (it does the single directory fetch; we don't fetch again here).
  const status = document.createElement('cb-statusbar');
  status.className = 'cb-filer-status';
  root.appendChild(status);

  const view = createFolderView({
    path,
    viewMode: mode,
    multi: true,
    selection: selectedPaths,
    onOpen: async (entry) => {
      if (entry.type === 'folder') return navigate(entry.path);
      const { openEntry } = await import('./index.js');
      openEntry(entry);
    },
    onSelectionChange: (paths) => {
      const win = root.closest('cb-window');
      if (win) /** @type {any} */ (win)._filerSelectedPaths = paths;
    },
    onListChange: (entries) => {
      status.textContent = entries.length + ' item' + (entries.length === 1 ? '' : 's');
    },
  });
  root.insertBefore(view.el, status);
  // Expose the view handle so the window's key handler can delegate
  // arrow-key navigation (and so refresh can destroy the prior view).
  /** @type {any} */ (root)._folderView = view;

  return root;
}

function viewBtn(iconClass, title, active, onClick) {
  const b = document.createElement('button');
  b.className = 'cb-toolbar-btn cb-toolbar-btn--icon';
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', title);
  if (active) b.dataset.active = '1';
  const icon = document.createElement('span');
  icon.className = 'px-icon ' + iconClass;
  b.appendChild(icon);
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

function iconBtn(iconClass, title, onClick, disabled) {
  const b = document.createElement('button');
  b.className = 'cb-toolbar-btn cb-toolbar-btn--icon';
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', title);
  if (disabled) b.disabled = true;
  const icon = document.createElement('span');
  icon.className = 'px-icon ' + iconClass;
  b.appendChild(icon);
  if (!disabled && onClick) b.addEventListener('click', onClick);
  return b;
}
