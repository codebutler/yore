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
// - Top of right pane: the shared hybrid path bar (Back/Forward/Up +
//   breadcrumb/type-a-path frame — see js/path-bar.js) plus a list/icons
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

import { customDialog } from "./dialog.js";
import { createFolderView, folderViewSheet } from "./folder-view.js";
import { createGlyph } from "./icon-glyph.js";
import { createPathBar, pathBarSheet } from "./path-bar.js";
import { viewToggleSheet } from "./view-toggle.js";
import { desktopIconSheet } from "./lib/pc-ui-dom/widgets/desktop.js";
import { pushHandler, isTextInput } from "./keyboard.js";
import { importCss } from "./css-import.js";
import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";
import { applyIconMaskStyle } from "./lib/pc-ui-recipes/icon.js";

const VIEW_KEY = "cb.file-picker.view";

// File-picker chrome — sizes the host dialog (light DOM, marker class
// `cb-file-picker-dialog`) and styles the sidebar + pane bodies inside the
// dialog's shadow root. We inject globally so the host-window rules match in
// light DOM, and also expose a constructable sheet for shadow adoption.
// Selectors unchanged from the former css/cb-file-picker.css.
const FILE_PICKER_CSS = `
/* The picker is a resizable dialog — the cb-window is tagged
   .cb-file-picker-dialog (customDialog's windowClass) so we can size it
   wider than the 440px default cap and let it resize. We target that marker
   class on the window (light DOM) rather than \`:has(.cb-file-picker)\`, because
   the picker body now lives in the window's shadow root and \`:has()\` can't
   pierce the shadow boundary. cb-window already lays out as a flex column
   (titlebar + cb-body, cb-body filling); we make cb-body a flex column too so
   the picker body grows with the button row pinned below it, and the whole
   thing reflows when the user drags the resize grip. \`resize\` shows its grip
   because cb-window has \`overflow: hidden\`; min-* are the resize floor. */
cb-window.cb-file-picker-dialog {
  width: 600px;
  height: 460px;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 32px);
  min-width: 480px;
  min-height: 340px;
  resize: both;
}
cb-window.cb-file-picker-dialog cb-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
/* The body grows to fill cb-body and the picker fills the body. Self-scoped
   via :has (both nodes are in the same shadow root, where :has works) so it
   only hits the picker's own dialog body wherever this sheet is adopted. */
.cb-dialog-body:has(.cb-file-picker) {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  white-space: normal;
}

.cb-file-picker {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-family: 'VT323', monospace;
  font-size: 15px;
  color: rgb(var(--c-fg) / 0.95);
}

.cb-file-picker-body {
  display: flex;
  gap: 8px;
  align-items: stretch;
  flex: 1 1 auto;
  min-height: 0;
}

/* ── Sidebar ─────────────────────────────────────────────────────── */
.cb-file-picker-sidebar {
  flex: 0 0 70px;
  display: flex;
  flex-direction: column;
  border: 1px solid rgb(var(--c-accent) / 0.35);
  background: rgb(var(--c-accent) / 0.06);
  overflow-y: auto;
}
/* Slim 10px scrollbar (same as Amp's clustered subordinates / Butler) instead
   of the default 16px — the narrow places rail can't spare the width. */
.cb-file-picker-sidebar::-webkit-scrollbar { width: 10px; height: 10px; }
.cb-file-picker-sidebar::-webkit-scrollbar-button:vertical:start:decrement,
.cb-file-picker-sidebar::-webkit-scrollbar-button:vertical:end:increment { height: 10px; }

/* Each place is a single-column variant of the grid-view tile: glyph
   stacked over a centered label (classic Windows "Places bar" look). */
.cb-file-picker-place {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  aspect-ratio: 1;
  gap: 4px;
  padding: 6px 4px;
  font: inherit;
  text-align: center;
  background: transparent;
  border: 0;
  color: rgb(var(--c-fg) / 0.85);
  cursor: var(--cursor-pointer);
  user-select: none;
}
.cb-file-picker-place:hover { background: rgb(var(--c-accent) / 0.10); }
.cb-file-picker-place.is-selected {
  background: rgb(var(--c-accent) / 0.18);
  outline: 1px dashed rgb(var(--c-accent) / 0.55);
  outline-offset: -1px;
}
/* One line, ellipsised — never wrap (a wrapped label blows up the tile and
   misaligns the rail). */
.cb-file-picker-place-label {
  width: 100%;
  font-size: 13px;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.1;
}

/* ── Pane (crumbs + listing) ─────────────────────────────────────── */
.cb-file-picker-pane {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* Topbar = shared path bar (.cb-path-bar) + the view toggle at the right
   edge. */
.cb-file-picker-topbar {
  display: flex;
  align-items: stretch;
  gap: 6px;
}

/* List/icon view toggle (.cb-view-toggle) sits at the right edge of the
   topbar — shared segmented control, styled in js/view-toggle.js. */

/* ── Listing ─────────────────────────────────────────────────────── */
/* The folder-view fills the pane below the topbar. Inner sizing (grid
   layout, list-wrap flex) comes from folder-view.js. The border frames
   the listing to match the bordered sidebar + topbar controls. */
.cb-file-picker-pane > .cb-folder-view {
  flex: 1 1 auto;
  min-height: 0;
  border: 1px solid rgb(var(--c-accent) / 0.35);
}

/* ── Save bar (mode: 'save') ─────────────────────────────────────── */
/* A filename field below the listing. Sits flush in the picker's flex
   column; the listing above takes the slack. */
.cb-file-picker-savebar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
}
.cb-file-picker-savebar-label {
  flex: 0 0 auto;
  color: rgb(var(--c-fg) / 0.85);
}
.cb-file-picker-name {
  flex: 1 1 auto;
  min-width: 0;
  font: inherit;
  padding: 4px 8px;
  color: rgb(var(--c-fg));
  background: var(--bg-input);
  border: 1px solid rgb(var(--c-accent) / 0.45);
}
.cb-file-picker-name:focus {
  outline: none;
  border-color: rgb(var(--c-accent) / 0.8);
}
`;

injectGlobalCss(FILE_PICKER_CSS);

let _filePickerShadowSheet = null;
function filePickerShadowSheet() {
  if (_filePickerShadowSheet) return _filePickerShadowSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(FILE_PICKER_CSS);
  } catch {
    sheet.replace(FILE_PICKER_CSS).catch(() => {});
  }
  _filePickerShadowSheet = sheet;
  return _filePickerShadowSheet;
}

// The picker body renders inside the dialog's shadow root, so its styling must
// be adopted there (global stylesheets can't reach the shadow). It composes
// the same widgets Filer does — path bar, folder view (grid/list), view-toggle
// segmented buttons, desktop-icon tiles — so it adopts the same sheet set
// plus its own file-picker rules. Passed to customDialog's `styles`.
const pickerSheets = [
  ...(filePickerShadowSheet() ? [filePickerShadowSheet()] : []),
  ...(pathBarSheet() ? [pathBarSheet()] : []),
  ...(folderViewSheet() ? [folderViewSheet()] : []),
  ...(viewToggleSheet() ? [viewToggleSheet()] : []),
  ...(desktopIconSheet() ? [desktopIconSheet()] : []),
];

const SHORTCUTS = [
  { path: "/", icon: "px-pc-case", label: "PC" },
  { path: "/Home", icon: "px-home", label: "Home" },
  { path: "/Home/Desktop", icon: "px-grid-2x2", label: "Desktop" },
  { path: "/Home/Documents", icon: "px-file-text", label: "Documents" },
  { path: "/Network", icon: "px-cloud", label: "Network" },
];

function defaultTitleFor(mode) {
  if (mode === "directory") return "Choose Folder";
  if (mode === "save") return "Save As";
  return "Open File";
}

function basename(p) {
  return p ? p.slice(p.lastIndexOf("/") + 1) : "";
}

// Derive a positive-type filter for folder-view from the picker's mode + accept
// list. Returns an array of type strings to pass as selectableTypes, or null
// (meaning "no positive filter"). A separate acceptFolders flag handles the
// 'file' mode case (exclude folders) because selectableTypes is positive-only.
function selectableTypesFor(mode, accept) {
  if (accept && accept.length) return accept;
  if (mode === "directory") return ["folder"];
  return null; // 'file' and 'any' with no accept list have no positive filter
}

function loadView() {
  const v = localStorage.getItem(VIEW_KEY);
  return /** @type {'list' | 'icons'} */ (v === "list" ? "list" : "icons");
}
function saveView(v) {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {}
}

// Exact match only — a shortcut highlights when you're *at* that folder,
// not when you're somewhere inside it. Returns the shortcut path or null.
function activeShortcut(currentPath) {
  const hit = SHORTCUTS.find((sc) => sc.path === currentPath);
  return hit ? hit.path : null;
}

/** @param {{ title?: string, mode?: string, startPath?: string, okLabel?: string, accept?: string[], multi?: boolean, defaultName?: string, parent?: any }} [opts] */
export async function pickPath({
  title,
  mode = "any",
  startPath = "/",
  okLabel = "Choose",
  accept,
  multi = false,
  defaultName = "",
  parent,
} = {}) {
  let currentPath = startPath || "/";
  let viewMode = loadView();
  let selectedPaths = /** @type {Set<string>} */ (new Set());
  let lastSelectedEntry = /** @type {any} */ (null);
  // In 'save' mode, the typed filename — the OK button keys off this
  // instead of a row selection, and the result is currentPath + name.
  let nameInput = /** @type {HTMLInputElement | null} */ (null);

  /** @type {string[]} */
  const history = [currentPath];
  let cursor = 0;

  function canGoBack() {
    return cursor > 0;
  }
  function canGoForward() {
    return cursor < history.length - 1;
  }
  function canGoUp() {
    return currentPath !== "/";
  }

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
    const i = currentPath.lastIndexOf("/");
    const next = i <= 0 ? "/" : currentPath.slice(0, i);
    navigateTo(next); // navigateTo handles history push + view.navigate
  }

  function applyHistoryNavigation() {
    // Same as navigateTo but does NOT push history (we're moving the
    // cursor within an existing stack).
    selectedPaths = new Set();
    lastSelectedEntry = null;
    renderSidebar();
    pathBar.setPath(currentPath);
    updatePrimary();
    view.navigate(currentPath);
  }

  const wrap = document.createElement("div");
  wrap.className = "cb-file-picker";

  const body = document.createElement("div");
  body.className = "cb-file-picker-body";
  wrap.appendChild(body);

  // Save mode: a filename field below the listing. Navigate folders to
  // pick a destination directory; clicking a file copies its name into
  // the field (for overwrite).
  if (mode === "save") {
    const savebar = document.createElement("div");
    savebar.className = "cb-file-picker-savebar";
    const label = document.createElement("span");
    label.className = "cb-file-picker-savebar-label";
    label.textContent = "Save As:";
    nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "cb-file-picker-name";
    nameInput.value = defaultName || "";
    nameInput.addEventListener("input", updatePrimary);
    savebar.append(label, nameInput);
    wrap.appendChild(savebar);
  }

  const sidebar = document.createElement("div");
  sidebar.className = "cb-file-picker-sidebar";
  body.appendChild(sidebar);

  const pane = document.createElement("div");
  pane.className = "cb-file-picker-pane";
  body.appendChild(pane);

  const topbar = document.createElement("div");
  topbar.className = "cb-file-picker-topbar";
  pane.appendChild(topbar);

  // Nav buttons + breadcrumb/type-a-path hybrid (shared with Filer). The
  // picker owns history, so we hand the bar our go*/canGo* + navigateTo.
  const pathBar = createPathBar({
    path: currentPath,
    onNavigate: navigateTo,
    goBack,
    goForward,
    goUp,
    canGoBack,
    canGoForward,
    canGoUp,
  });
  topbar.appendChild(pathBar.el);

  const views = document.createElement("div");
  views.className = "cb-view-toggle";
  topbar.appendChild(views);

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function updatePrimary() {
    const btn = /** @type {HTMLButtonElement | null} */ (
      document.querySelector(".cb-dialog .cb-dialog-btn.primary")
    );
    if (!btn) return;
    const enabled = mode === "save" ? !!nameInput?.value.trim() : selectedPaths.size > 0;
    if (enabled) btn.removeAttribute("disabled");
    else btn.setAttribute("disabled", "");
  }

  function isEntrySelectable(entry) {
    if (mode === "directory") return entry.type === "folder";
    if (mode === "file") return entry.type !== "folder";
    if (accept && entry.type !== "folder") return accept.includes(entry.type);
    return true;
  }

  const view = createFolderView({
    path: currentPath,
    viewMode,
    multi: !!multi,
    selectableTypes: selectableTypesFor(mode, accept),
    acceptFolders: mode !== "file",
    onOpen: (entry) => {
      if (entry.type === "folder") {
        navigateTo(entry.path);
        return;
      }
      if (mode === "save") {
        // Double-click an existing file → adopt its name + confirm (the
        // overwrite prompt is handled by the caller).
        if (nameInput) nameInput.value = basename(entry.path);
        updatePrimary();
        const primary = document.querySelector(".cb-dialog .cb-dialog-btn.primary");
        if (primary && !primary.hasAttribute("disabled")) {
          /** @type {HTMLButtonElement} */ (primary).click();
        }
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
      const primary = document.querySelector(".cb-dialog .cb-dialog-btn.primary");
      if (primary && !primary.hasAttribute("disabled")) {
        /** @type {HTMLButtonElement} */ (primary).click();
      }
    },
    onSelectionChange: (paths) => {
      selectedPaths = paths;
      if (mode === "save") {
        // Selecting a file copies its name into the field; the chosen
        // directory is just wherever the picker is currently parked.
        let last = null;
        for (const p of paths) last = p;
        if (last && nameInput) nameInput.value = basename(last);
        updatePrimary();
        return;
      }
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
    const next = nextPath || "/";
    if (next === currentPath) return;
    currentPath = next;
    pushHistory(next);
    selectedPaths = new Set();
    lastSelectedEntry = null;
    renderSidebar();
    pathBar.setPath(currentPath);
    updatePrimary();
    view.navigate(currentPath);
  }

  function renderSidebar() {
    clear(sidebar);
    const active = activeShortcut(currentPath);
    for (const sc of SHORTCUTS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cb-file-picker-place";
      if (sc.path === active) btn.classList.add("is-selected");
      // Same glyph rendering as the grid-view tiles so the places column
      // reads as a single-column variant of the icon view. 32×32 footprint
      // (the desktop-icon size) was the former .cb-file-picker-place-glyph
      // class — now inlined as CSS vars.
      const placeGlyph = createGlyph(sc.icon);
      placeGlyph.style.setProperty("--cb-glyph-size", "32px");
      placeGlyph.style.setProperty("--cb-glyph-icon", "28px");
      btn.appendChild(placeGlyph);
      const label = document.createElement("span");
      label.className = "cb-file-picker-place-label";
      label.textContent = sc.label;
      btn.appendChild(label);
      btn.addEventListener("click", () => navigateTo(sc.path));
      sidebar.appendChild(btn);
    }
  }

  function renderViewToggle() {
    clear(views);
    for (const v of /** @type {const} */ (["list", "icons"])) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cb-view-toggle-btn";
      btn.dataset.view = v;
      if (v === viewMode) btn.classList.add("is-selected");
      const glyph = document.createElement("span");
      applyIconMaskStyle(glyph, v === "list" ? "bulletlist" : "grid-2x2");
      btn.appendChild(glyph);
      const viewLabel = v === "list" ? "List view" : "Icon view";
      btn.dataset.tooltip = viewLabel;
      btn.setAttribute("aria-label", viewLabel);
      btn.addEventListener("click", () => {
        if (viewMode === v) return;
        viewMode = v;
        saveView(v);
        view.setViewMode(v);
        renderViewToggle();
      });
      views.appendChild(btn);
    }
  }

  // Initial paint. (Nav buttons + crumbs paint themselves in createPathBar.)
  renderSidebar();
  renderViewToggle();

  // The primary button doesn't exist until customDialog's setup rAF
  // fires (see js/dialog.js where it appends the box + rAFs the
  // open class). Defer our disabled toggle the same way.
  requestAnimationFrame(updatePrimary);

  // Arrow keys navigate tiles in the listing (icon mode). Pushed onto
  // the keyboard broker BEFORE customDialog opens, so the dialog's own
  // handler (Enter=confirm / Escape=cancel) sits above us and wins those
  // keys; we only claim the arrows it leaves unhandled.
  const offKeyNav = pushHandler("file-picker-nav", (e) => {
    if (isTextInput(e)) return false;
    if (
      e.key !== "ArrowUp" &&
      e.key !== "ArrowDown" &&
      e.key !== "ArrowLeft" &&
      e.key !== "ArrowRight"
    )
      return false;
    return view.handleArrowKey(e);
  });

  const ok = await customDialog({
    title: title || defaultTitleFor(mode),
    body: wrap,
    okLabel,
    cancelLabel: "Cancel",
    parent,
    styles: pickerSheets,
    windowClass: "cb-file-picker-dialog",
  });
  offKeyNav();
  pathBar.destroy(); // pop the path-edit handler if the dialog closed mid-edit
  view.destroy();

  // Enter guard: customDialog's Enter handler resolves true even when
  // our primary button is disabled. Treat no-selection as cancel.
  if (!ok) return null;
  if (mode === "save") {
    const fname = (nameInput?.value || "").trim();
    if (!fname || fname.includes("/")) return null;
    const dir = currentPath === "/" ? "" : currentPath;
    return `${dir}/${fname}`;
  }
  if (selectedPaths.size === 0) return null;
  if (multi) return [...selectedPaths];
  const last = lastSelectedEntry?.path;
  return last || null;
}
