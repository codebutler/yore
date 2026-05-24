// Build the filer body: address bar + body (icon grid OR cb-table list)
// + status footer. Async because vfs.list is async.
//
// View modes: 'icons' (default) and 'list'. Toggle via toolbar buttons;
// choice persists globally in localStorage ('filer.viewMode').

import { createFolderView } from '../../folder-view.js';
import { createPathBar } from '../../path-bar.js';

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

  // Toolbar: shared hybrid path bar (Back/Forward/Up + breadcrumb/type-a-
  // path frame — see js/path-bar.js) + view-mode toggle. Built on
  // <cb-toolbar> so mobile touch-target sizing applies automatically.
  // Filer owns its history (by inode id), so we hand the bar navigate's
  // go*/canGo* methods and route crumb clicks / typed paths back through
  // navigate().
  const toolbar = document.createElement('cb-toolbar');
  toolbar.className = 'cb-filer-toolbar';

  const pathBar = createPathBar({
    path,
    onNavigate: (p) => navigate(p),
    goBack: navigate.goBack,
    goForward: navigate.goForward,
    goUp: navigate.goUp,
    canGoBack: navigate.canGoBack,
    canGoForward: navigate.canGoForward,
    canGoUp: navigate.canGoUp,
  });
  toolbar.appendChild(pathBar.el);
  // Exposed so index.js can destroy it (pop its path-edit keyboard
  // handler) when the body is rebuilt on the next refresh.
  /** @type {any} */ (root)._pathBar = pathBar;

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
