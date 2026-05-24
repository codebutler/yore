// Reusable file / directory picker dialog. Built on customDialog so it
// inherits the standard chrome (backdrop, Esc cancels, Enter accepts,
// only-one-open-at-a-time semantics).
//
//   const path = await pickPath({
//     title: 'Add Shared Folder',
//     mode: 'directory',     // 'directory' | 'file' | 'any'
//     startPath: '/Home',    // initial folder, default '/'
//     okLabel: 'Share',      // default 'Choose'
//   });
//
// Returns the selected absolute path (string), or null if the user
// cancelled (Esc, Cancel button, backdrop click, or Enter while no row
// is selected — see "Enter guard" below).
//
// UI:
// - Left sidebar: fixed shortcuts (PC, Home, Desktop, Documents,
//   Network). Click jumps `currentPath` to that location. Active
//   shortcut is the longest prefix of `currentPath`.
// - Top of right pane: breadcrumb row + list/icons view-mode toggle.
//   The view choice persists in localStorage under VIEW_KEY so the
//   user's last pick survives across picker invocations.
// - Listing pane renders entries returned by vfs `list(currentPath)`,
//   folders first (alphabetical), then files (alphabetical). Aliases
//   are listed but not navigable in v1 — they appear like files.
// - In `directory` mode only folders are selectable; in `file` mode
//   only non-folders are; in `any` mode everything is.
// - Double-click on a folder navigates into it in every mode. To
//   *pick* a folder in directory mode, single-click it (the status
//   line + OK button label reveal what will be returned).
// - Status line under the listing shows the selected path or a hint.
//
// Enter guard: customDialog's Enter handler resolves the dialog
// unconditionally, even when our primary button is disabled. We
// double-check `selectedEntry` after the dialog resolves and return
// null if there's no selection, so Enter-without-selection cancels.

import { customDialog } from './dialog.js';
import { list as vfsList } from './vfs/index.js';
import { createGlyph, glyphForEntry } from './icon-glyph.js';

const VIEW_KEY = 'cb.file-picker.view';

const SHORTCUTS = [
  { path: '/',                icon: 'px-pc-case',   label: 'PC' },
  { path: '/Home',            icon: 'px-home',      label: 'Home' },
  { path: '/Home/Desktop',    icon: 'px-grid-2x2',  label: 'Desktop' },
  { path: '/Home/Documents',  icon: 'px-file-text', label: 'Documents' },
  { path: '/Network',         icon: 'px-cloud',     label: 'Network' },
];

function joinPath(parent, name) {
  if (parent === '/') return '/' + name;
  return parent + '/' + name;
}

function splitPath(path) {
  // '/' → []; '/Home' → ['Home']; '/Home/Documents' → ['Home','Documents'].
  if (!path || path === '/') return [];
  return path.replace(/^\/+/, '').split('/').filter(Boolean);
}

function hintForMode(mode) {
  if (mode === 'directory') return 'Select a folder…';
  if (mode === 'file')      return 'Select a file…';
  return 'Select an item…';
}

function defaultTitleFor(mode) {
  if (mode === 'directory') return 'Choose Folder';
  return 'Open File';
}

function loadView() {
  const v = localStorage.getItem(VIEW_KEY);
  return v === 'list' ? 'list' : 'icons';
}
function saveView(v) {
  try { localStorage.setItem(VIEW_KEY, v); } catch {}
}

// Longest-prefix match — '/Home/Desktop' wins over '/Home' when path
// is '/Home/Desktop/Foo'. Returns the shortcut path or null.
function activeShortcut(currentPath) {
  let best = null;
  for (const sc of SHORTCUTS) {
    const matches = sc.path === '/'
      ? currentPath === '/'
      : currentPath === sc.path || currentPath.startsWith(sc.path + '/');
    if (matches && (!best || sc.path.length > best.length)) best = sc.path;
  }
  return best;
}

/** @param {{ title?: string, mode?: string, startPath?: string, okLabel?: string, accept?: string[] }} [opts] */
export async function pickPath({
  title,
  mode = 'any',
  startPath = '/',
  okLabel = 'Choose',
  accept,
} = {}) {
  let currentPath = startPath || '/';
  let viewMode = loadView();
  /** @type {{ name: string, type: string } | null} */
  let selectedEntry = null;

  const wrap = document.createElement('div');
  wrap.className = 'cb-file-picker';

  const body = document.createElement('div');
  body.className = 'cb-file-picker-body';
  wrap.appendChild(body);

  const sidebar = document.createElement('div');
  sidebar.className = 'cb-file-picker-sidebar';
  body.appendChild(sidebar);

  const pane = document.createElement('div');
  pane.className = 'cb-file-picker-pane';
  body.appendChild(pane);

  const topbar = document.createElement('div');
  topbar.className = 'cb-file-picker-topbar';
  pane.appendChild(topbar);

  const crumbs = document.createElement('div');
  crumbs.className = 'cb-file-picker-crumbs';
  topbar.appendChild(crumbs);

  const views = document.createElement('div');
  views.className = 'cb-file-picker-views';
  topbar.appendChild(views);

  const list = document.createElement('div');
  list.className = 'cb-file-picker-list';
  list.dataset.view = viewMode;
  pane.appendChild(list);

  const status = document.createElement('div');
  status.className = 'cb-file-picker-status';
  wrap.appendChild(status);

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function updatePrimary() {
    const btn = /** @type {HTMLButtonElement | null} */ (
      document.querySelector('.cb-dialog .cb-dialog-btn.primary')
    );
    if (!btn) return;
    if (selectedEntry) btn.removeAttribute('disabled');
    else               btn.setAttribute('disabled', '');
  }

  function updateStatus() {
    if (selectedEntry) {
      status.textContent = joinPath(currentPath, selectedEntry.name);
    } else {
      status.textContent = hintForMode(mode);
    }
  }

  function navigateTo(nextPath) {
    currentPath = nextPath || '/';
    selectedEntry = null;
    renderSidebar();
    renderCrumbs();
    updateStatus();
    updatePrimary();
    renderList();
  }

  function renderSidebar() {
    clear(sidebar);
    const active = activeShortcut(currentPath);
    for (const sc of SHORTCUTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cb-file-picker-place';
      if (sc.path === active) btn.classList.add('is-selected');
      const glyph = document.createElement('span');
      glyph.className = 'px-icon ' + sc.icon;
      btn.appendChild(glyph);
      const label = document.createElement('span');
      label.className = 'cb-file-picker-place-label';
      label.textContent = sc.label;
      btn.appendChild(label);
      btn.addEventListener('click', () => navigateTo(sc.path));
      sidebar.appendChild(btn);
    }
  }

  function renderViewToggle() {
    clear(views);
    for (const v of /** @type {const} */ (['list', 'icons'])) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cb-file-picker-view';
      btn.dataset.view = v;
      if (v === viewMode) btn.classList.add('is-selected');
      const glyph = document.createElement('span');
      glyph.className = 'px-icon ' + (v === 'list' ? 'px-list-box' : 'px-grid-2x2');
      btn.appendChild(glyph);
      btn.title = v === 'list' ? 'List view' : 'Icon view';
      btn.addEventListener('click', () => {
        if (viewMode === v) return;
        viewMode = v;
        saveView(v);
        list.dataset.view = v;
        renderViewToggle();
        renderList();
      });
      views.appendChild(btn);
    }
  }

  function renderCrumbs() {
    clear(crumbs);
    const segments = splitPath(currentPath);

    // Root segment ("/") is always present.
    const root = document.createElement('button');
    root.type = 'button';
    root.className = 'cb-file-picker-crumb';
    root.textContent = '/';
    root.dataset.path = '/';
    if (segments.length === 0) {
      root.disabled = true;
      root.dataset.current = 'true';
    } else {
      root.addEventListener('click', () => navigateTo('/'));
    }
    crumbs.appendChild(root);

    let acc = '';
    segments.forEach((seg, i) => {
      // No separator before the first segment — the root "/" button
      // already supplies that slash.
      if (i > 0) {
        const sep = document.createElement('span');
        sep.className = 'cb-file-picker-crumb-sep';
        sep.textContent = '/';
        crumbs.appendChild(sep);
      }

      acc = acc === '' ? '/' + seg : acc + '/' + seg;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cb-file-picker-crumb';
      btn.textContent = seg;
      btn.dataset.path = acc;
      if (i === segments.length - 1) {
        btn.disabled = true;
        btn.dataset.current = 'true';
      } else {
        const target = acc;
        btn.addEventListener('click', () => navigateTo(target));
      }
      crumbs.appendChild(btn);
    });
  }

  function isSelectable(entry) {
    if (mode === 'directory') return entry.type === 'folder';
    if (mode === 'file')      return entry.type !== 'folder';
    if (accept && entry.type !== 'folder') return accept.includes(entry.type);
    return true;
  }

  async function renderList() {
    clear(list);
    const renderToken = ++renderList._token;
    const entries = await vfsList(currentPath).catch(() => []);
    // Stale render guard: a quick double-nav could finish a later
    // navigation's listing first; drop this paint if so.
    if (renderToken !== renderList._token) return;
    clear(list);

    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cb-file-picker-empty';
      empty.textContent = 'Empty folder.';
      list.appendChild(empty);
      return;
    }

    const sorted = entries.slice().sort((a, b) => {
      const af = a.type === 'folder' ? 0 : 1;
      const bf = b.type === 'folder' ? 0 : 1;
      if (af !== bf) return af - bf;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    for (const entry of sorted) {
      const row = document.createElement('div');
      row.className = 'cb-file-picker-row';
      const selectable = isSelectable(entry);
      row.dataset.selectable = selectable ? 'true' : 'false';

      // Use createGlyph (not bare paintGlyph) so composite specs like
      // { base: 'px-folder', inside: 'px-mail' } get the .cb-glyph
      // position-relative wrap that overlays inside/overlay marks
      // correctly instead of stacking them inline.
      row.appendChild(createGlyph(glyphForEntry(entry), {
        className: 'cb-file-picker-row-glyph',
      }));

      const name = document.createElement('div');
      name.className = 'cb-file-picker-row-name';
      name.textContent = entry.name;
      row.appendChild(name);

      if (selectable) {
        row.addEventListener('click', () => {
          for (const sib of list.querySelectorAll('.cb-file-picker-row[data-active="true"]')) {
            sib.removeAttribute('data-active');
          }
          row.dataset.active = 'true';
          selectedEntry = entry;
          updateStatus();
          updatePrimary();
        });
      }
      if (entry.type === 'folder') {
        // Double-click always navigates, regardless of mode.
        row.addEventListener('dblclick', () => {
          navigateTo(joinPath(currentPath, entry.name));
        });
      }

      list.appendChild(row);
    }
  }
  renderList._token = 0;

  // Initial paint.
  renderSidebar();
  renderViewToggle();
  renderCrumbs();
  updateStatus();
  renderList();

  // The primary button doesn't exist until customDialog's setup rAF
  // fires (see js/dialog.js where it appends the box + rAFs the
  // open class). Defer our disabled toggle the same way.
  requestAnimationFrame(updatePrimary);

  const ok = await customDialog({
    title: title || defaultTitleFor(mode),
    body: wrap,
    okLabel,
    cancelLabel: 'Cancel',
  });

  // Enter guard: customDialog's Enter handler resolves true even when
  // our primary button is disabled. Treat no-selection as cancel.
  if (!ok || !selectedEntry) return null;
  return joinPath(currentPath, selectedEntry.name);
}
