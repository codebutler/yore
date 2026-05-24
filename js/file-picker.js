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
//   Network) rendered as a single-column stack of square tiles. Click
//   jumps `currentPath` to that location. A shortcut highlights only
//   when `currentPath` is exactly that folder (not a descendant).
// - Top of right pane: Back/Forward/Up + breadcrumb row + list/icons
//   view-mode toggle. The view choice persists in localStorage under
//   VIEW_KEY so the user's last pick survives across picker invocations.
// - Listing pane is a shared folder-view component (see js/folder-view.js)
//   which handles sorting, icons/list toggle, drag, drop, context menus.
// - In `directory` mode only folders are selectable; in `file` mode
//   only non-folders are; in `any` mode everything is.
// - Double-click on a folder navigates into it in every mode. To
//   *pick* a folder in directory mode, single-click it (the OK button
//   enables to reveal that it will be returned).
//
// Enter guard: customDialog's Enter handler resolves the dialog
// unconditionally, even when our primary button is disabled. We
// double-check `selectedPaths` after the dialog resolves and return
// null if there's no selection, so Enter-without-selection cancels.

import { customDialog } from './dialog.js';
import { createFolderView } from './folder-view.js';
import { createGlyph } from './icon-glyph.js';
import { pushHandler, isTextInput } from './keyboard.js';
import { stat as vfsStat } from './vfs/index.js';

const VIEW_KEY = 'cb.file-picker.view';

const SHORTCUTS = [
  { path: '/',                icon: 'px-pc-case',   label: 'PC' },
  { path: '/Home',            icon: 'px-home',      label: 'Home' },
  { path: '/Home/Desktop',    icon: 'px-grid-2x2',  label: 'Desktop' },
  { path: '/Home/Documents',  icon: 'px-file-text', label: 'Documents' },
  { path: '/Network',         icon: 'px-cloud',     label: 'Network' },
];

function splitPath(path) {
  // '/' → []; '/Home' → ['Home']; '/Home/Documents' → ['Home','Documents'].
  if (!path || path === '/') return [];
  return path.replace(/^\/+/, '').split('/').filter(Boolean);
}

function defaultTitleFor(mode) {
  if (mode === 'directory') return 'Choose Folder';
  return 'Open File';
}

// Derive a positive-type filter for folder-view from the picker's mode + accept
// list. Returns an array of type strings to pass as selectableTypes, or null
// (meaning "no positive filter"). A separate acceptFolders flag handles the
// 'file' mode case (exclude folders) because selectableTypes is positive-only.
function selectableTypesFor(mode, accept) {
  if (accept && accept.length) return accept;
  if (mode === 'directory') return ['folder'];
  return null; // 'file' and 'any' with no accept list have no positive filter
}

function loadView() {
  const v = localStorage.getItem(VIEW_KEY);
  return /** @type {'list' | 'icons'} */ (v === 'list' ? 'list' : 'icons');
}
function saveView(v) {
  try { localStorage.setItem(VIEW_KEY, v); } catch {}
}

// Exact match only — a shortcut highlights when you're *at* that folder,
// not when you're somewhere inside it. Returns the shortcut path or null.
function activeShortcut(currentPath) {
  const hit = SHORTCUTS.find((sc) => sc.path === currentPath);
  return hit ? hit.path : null;
}

/** @param {{ title?: string, mode?: string, startPath?: string, okLabel?: string, accept?: string[], multi?: boolean }} [opts] */
export async function pickPath({
  title,
  mode = 'any',
  startPath = '/',
  okLabel = 'Choose',
  accept,
  multi = false,
} = {}) {
  let currentPath = startPath || '/';
  let viewMode = loadView();
  let selectedPaths = /** @type {Set<string>} */ (new Set());
  let lastSelectedEntry = /** @type {any} */ (null);

  // Path-bar text-entry mode: the breadcrumb frame swaps to a text input.
  // Enter/Escape are claimed via a keyboard-broker handler pushed ON TOP
  // of the dialog's (so they navigate / exit the field instead of
  // confirming / cancelling the whole dialog — the dialog handler doesn't
  // bail on text inputs).
  let pathEditMode = false;
  /** @type {(() => void) | null} */
  let offPathEdit = null;
  /** @type {HTMLInputElement | null} */
  let pathInput = null;

  /** @type {string[]} */
  const history = [currentPath];
  let cursor = 0;

  function canGoBack()    { return cursor > 0; }
  function canGoForward() { return cursor < history.length - 1; }
  function canGoUp()      { return currentPath !== '/'; }

  function pushHistory(next) {
    // Truncate forward stack, then push.
    history.length = cursor + 1;
    history.push(next);
    cursor = history.length - 1;
  }

  function goBack() {
    if (!canGoBack()) return;
    cursor -= 1;
    currentPath = history[cursor];
    applyHistoryNavigation();
  }
  function goForward() {
    if (!canGoForward()) return;
    cursor += 1;
    currentPath = history[cursor];
    applyHistoryNavigation();
  }
  function goUp() {
    if (!canGoUp()) return;
    const i = currentPath.lastIndexOf('/');
    const next = i <= 0 ? '/' : currentPath.slice(0, i);
    navigateTo(next); // navigateTo handles history push + view.navigate
  }

  function applyHistoryNavigation() {
    // Same as navigateTo but does NOT push history (we're moving the
    // cursor within an existing stack).
    selectedPaths = new Set();
    lastSelectedEntry = null;
    renderSidebar();
    renderCrumbs();
    renderNavButtons();
    updatePrimary();
    view.navigate(currentPath);
  }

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

  const navBtns = document.createElement('div');
  navBtns.className = 'cb-file-picker-nav';
  topbar.appendChild(navBtns);

  const crumbs = document.createElement('div');
  crumbs.className = 'cb-file-picker-crumbs';
  topbar.appendChild(crumbs);

  const views = document.createElement('div');
  views.className = 'cb-file-picker-views';
  topbar.appendChild(views);

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function makeNavBtn(iconClass, label, onClick, disabled) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cb-file-picker-nav-btn';
    b.dataset.tooltip = label;
    b.setAttribute('aria-label', label);
    if (disabled) b.setAttribute('disabled', '');
    const i = document.createElement('span');
    i.className = 'px-icon ' + iconClass;
    b.appendChild(i);
    if (!disabled) b.addEventListener('click', onClick);
    return b;
  }

  function renderNavButtons() {
    clear(navBtns);
    navBtns.appendChild(makeNavBtn('px-arrow-left',  'Back',    goBack,    !canGoBack()));
    navBtns.appendChild(makeNavBtn('px-arrow-right', 'Forward', goForward, !canGoForward()));
    navBtns.appendChild(makeNavBtn('px-arrow-up',    'Up',      goUp,      !canGoUp()));
  }

  function updatePrimary() {
    const btn = /** @type {HTMLButtonElement | null} */ (
      document.querySelector('.cb-dialog .cb-dialog-btn.primary')
    );
    if (!btn) return;
    if (selectedPaths.size > 0) btn.removeAttribute('disabled');
    else                         btn.setAttribute('disabled', '');
  }

  function isEntrySelectable(entry) {
    if (mode === 'directory') return entry.type === 'folder';
    if (mode === 'file')      return entry.type !== 'folder';
    if (accept && entry.type !== 'folder') return accept.includes(entry.type);
    return true;
  }

  const view = createFolderView({
    path: currentPath,
    viewMode,
    multi: !!multi,
    selectableTypes: selectableTypesFor(mode, accept),
    acceptFolders: mode !== 'file',
    onOpen: (entry) => {
      if (entry.type === 'folder') {
        navigateTo(entry.path);
        return;
      }
      if (!isEntrySelectable(entry)) return;
      // In multi mode, dblclick adds to the selection rather than auto-
      // confirming (the user finishes via OK once they've picked all
      // they want). In single mode, dblclick still confirms.
      if (multi) {
        const next = new Set(selectedPaths);
        next.add(entry.path);
        view.setSelection(next);
        return;
      }
      selectedPaths = new Set([entry.path]);
      lastSelectedEntry = entry;
      updatePrimary();
      const primary = document.querySelector('.cb-dialog .cb-dialog-btn.primary');
      if (primary && !primary.hasAttribute('disabled')) {
        /** @type {HTMLButtonElement} */ (primary).click();
      }
    },
    onSelectionChange: (paths) => {
      selectedPaths = paths;
      // Track the most-recently-added path so single-pick callers get a
      // sensible "the focused row" answer at Enter time.
      if (paths.size > 0) {
        let last = null;
        for (const p of paths) last = p;
        lastSelectedEntry = { path: last };
      } else {
        lastSelectedEntry = null;
      }
      updatePrimary();
    },
  });

  pane.appendChild(view.el);

  function navigateTo(nextPath) {
    const next = nextPath || '/';
    if (next === currentPath) return;
    currentPath = next;
    pushHistory(next);
    selectedPaths = new Set();
    lastSelectedEntry = null;
    renderSidebar();
    renderCrumbs();
    renderNavButtons();
    updatePrimary();
    view.navigate(currentPath);
  }

  function renderSidebar() {
    clear(sidebar);
    const active = activeShortcut(currentPath);
    for (const sc of SHORTCUTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cb-file-picker-place';
      if (sc.path === active) btn.classList.add('is-selected');
      // Same glyph rendering as the grid-view tiles so the places column
      // reads as a single-column variant of the icon view.
      btn.appendChild(createGlyph(sc.icon, { className: 'cb-file-picker-place-glyph' }));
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
      glyph.className = 'px-icon ' + (v === 'list' ? 'px-bulletlist' : 'px-grid-2x2');
      btn.appendChild(glyph);
      const viewLabel = v === 'list' ? 'List view' : 'Icon view';
      btn.dataset.tooltip = viewLabel;
      btn.setAttribute('aria-label', viewLabel);
      btn.addEventListener('click', () => {
        if (viewMode === v) return;
        viewMode = v;
        saveView(v);
        view.setViewMode(v);
        renderViewToggle();
      });
      views.appendChild(btn);
    }
  }

  function enterPathEdit() {
    if (pathEditMode) return;
    pathEditMode = true;
    renderCrumbs();
    // Pushed after the dialog's handler → on top → first crack at keys.
    offPathEdit = pushHandler('file-picker-path-edit', (e) => {
      if (e.key === 'Enter')  { commitPathInput(); return true; }
      if (e.key === 'Escape') { exitPathEdit();    return true; }
      return false;
    });
  }

  function exitPathEdit() {
    if (!pathEditMode) return;
    if (offPathEdit) { offPathEdit(); offPathEdit = null; }
    pathEditMode = false;
    pathInput = null;
    renderCrumbs();
  }

  async function commitPathInput() {
    if (!pathInput) return;
    const raw = pathInput.value.trim();
    const target = raw === '/' ? '/' : (raw.replace(/\/+$/, '') || '/');
    if (target !== '/') {
      const s = await vfsStat(target).catch(() => null);
      if (!s || s.type !== 'folder') { pathInput.select(); return; } // invalid — keep editing
    }
    if (offPathEdit) { offPathEdit(); offPathEdit = null; }
    pathEditMode = false;
    pathInput = null;
    if (target === currentPath) renderCrumbs();
    else navigateTo(target);
  }

  function makeEditToggle() {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cb-file-picker-crumb-edit';
    if (pathEditMode) b.classList.add('is-active');
    const label = pathEditMode ? 'Browse path' : 'Type a path';
    b.dataset.tooltip = label;
    b.setAttribute('aria-label', label);
    const i = document.createElement('span');
    i.className = 'px-icon px-text-box';
    b.appendChild(i);
    // Keep the input focused when clicking the toggle (so its blur — which
    // would exit edit mode — doesn't race our click).
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => pathEditMode ? exitPathEdit() : enterPathEdit());
    return b;
  }

  function renderCrumbs() {
    clear(crumbs);

    if (pathEditMode) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'cb-file-picker-path-input';
      input.value = currentPath;
      input.spellcheck = false;
      input.autocapitalize = 'off';
      input.autocomplete = 'off';
      input.addEventListener('blur', () => exitPathEdit());
      pathInput = input;
      crumbs.appendChild(input);
      crumbs.appendChild(makeEditToggle());
      requestAnimationFrame(() => {
        input.focus();
        const end = input.value.length;
        input.setSelectionRange(end, end); // cursor at end, no select-all
      });
      return;
    }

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

    crumbs.appendChild(makeEditToggle());
  }

  // Initial paint.
  renderNavButtons();
  renderSidebar();
  renderViewToggle();
  renderCrumbs();

  // The primary button doesn't exist until customDialog's setup rAF
  // fires (see js/dialog.js where it appends the box + rAFs the
  // open class). Defer our disabled toggle the same way.
  requestAnimationFrame(updatePrimary);

  // Arrow keys navigate tiles in the listing (icon mode). Pushed onto
  // the keyboard broker BEFORE customDialog opens, so the dialog's own
  // handler (Enter=confirm / Escape=cancel) sits above us and wins those
  // keys; we only claim the arrows it leaves unhandled.
  const offKeyNav = pushHandler('file-picker-nav', (e) => {
    if (isTextInput(e)) return false;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' &&
        e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return false;
    return view.handleArrowKey(e);
  });

  const ok = await customDialog({
    title: title || defaultTitleFor(mode),
    body: wrap,
    okLabel,
    cancelLabel: 'Cancel',
  });
  offKeyNav();
  offPathEdit?.(); // if the dialog closed mid-edit, pop the path-edit handler
  view.destroy();

  // Enter guard: customDialog's Enter handler resolves true even when
  // our primary button is disabled. Treat no-selection as cancel.
  if (!ok || selectedPaths.size === 0) return null;
  if (multi) return [...selectedPaths];
  const last = lastSelectedEntry?.path;
  return last || null;
}
