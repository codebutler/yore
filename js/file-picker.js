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
// - Left sidebar: the shared "Locations" tree (js/places-tree.ts, the same
//   expandable toolkit Tree widget Filer uses) — PC / Network / mounted
//   volumes / a persistent Host slot. Selecting a folder navigates there;
//   expanding drills in; the Host slot picks + mounts a host folder;
//   right-click opens the folder's icon menu (Eject, Info, …). It inherits
//   the hierarchy + Host behavior from the shared store automatically.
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
import { createPathBar } from "./path-bar.js";
import { pushHandler, isTextInput } from "./keyboard.js";
import { importCss } from "./css-import.js";
import { iconTileSheet } from "./icon-tile.js";

// NOTE: the toolkit Tree + shared places store (both `.ts`) are imported
// LAZILY inside pickPath(), not statically here. file-picker.js sits in the
// static boot graph (main.js → run-dialog.js → file-picker.js), and a static
// `.ts` import is fetched during the first *uncontrolled* page load — before
// sw.js is claiming the page and transpiling `.ts` — so the raw `.ts` comes
// back as application/octet-stream and the whole boot chain fails to load
// ("Expected a JavaScript-or-Wasm module script"). A dynamic import() runs
// only when the user opens a picker, which is always post-boot with sw.js in
// control. See CLAUDE.md "A page must be SW-controlled before it imports .ts".

const VIEW_KEY = "cb.file-picker.view";

// The picker body renders inside the dialog's shadow root, so its styling must
// be adopted there (global stylesheets can't reach the shadow). It composes
// the same widgets Filer does — path bar, folder view (grid/list), view-toggle
// segmented buttons, icon-grid tiles — so it adopts the same sheet set plus
// its own cb-file-picker.css. Passed to customDialog's `styles` (the tile
// sheet — js/icon-tile.js's iconTileSheet() — and the folder-view sheet —
// js/folder-view.js's folderViewSheet() — are added lazily inside pickPath()
// below, NOT here: this array is built at module scope, and file-picker.js
// sits in main.js's static boot graph, so nothing here may construct a
// CSSStyleSheet before the page is guaranteed to be a real browser context.
// importCss()'s promises are fine at module scope — they only construct the
// sheet inside their own already-deferred async IIFE — but iconTileSheet()/
// folderViewSheet() construct synchronously on first call, so they're kept
// out of this literal on principle; see the desktop-icon split note in
// sdk/gui/desktop.ts (shell-migration epic #420 desktop phase D2 — this
// array used to include css/cb-desktop-icon.css, now split in two).
// cb-path-bar.css is retired (shell-migration epic #420, picker-family
// PR-A3) — js/path-bar.js now renders itself as sdk/gui toolkit widgets and
// needs no adopted sheet.
const pickerSheets = [
  importCss(import.meta.url, "../css/cb-file-picker.css"),
  importCss(import.meta.url, "../css/cb-view-toggle.css"),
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
  // Lazily pull in the `.ts` deps (see the import-section note above) — safe
  // here because pickPath only runs on user action, long after sw.js controls
  // the page and transpiles `.ts`.
  const [{ createTreeStore }, { Tree }] = await Promise.all([
    import("./places-tree.ts"),
    import("../sdk/gui/toolkit.ts"),
  ]);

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
    void treeStore.setCurrentPath(currentPath);
    syncTree();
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
  // The container clips (overflow:hidden); the Tree inside owns the scroll and
  // already carries the thin scrollbar (baked into the Tree widget), so the
  // container itself never shows one.
  sidebar.className = "cb-file-picker-sidebar";
  body.appendChild(sidebar);

  // Places rail = the shared "Locations" tree (same store Filer drives).
  // navigateTo is hoisted; the store's async rebuild fires onChange after
  // this synchronous setup, so `tree` is always assigned by then.
  const treeStore = createTreeStore({ onChange: () => syncTree() });
  const tree = new Tree()
    .grow()
    .minH(0)
    .value(currentPath)
    .onSelect(async (id) => {
      // Normal nodes resolve to themselves; the Host slot picks + mounts a
      // host folder and resolves to the new mount path.
      const dest = await treeStore.activate(id);
      if (dest) navigateTo(dest);
    })
    .onToggle((id, expanded) => treeStore.toggle(id, expanded))
    .onContext((d) => {
      if (d.kind !== "empty" && d.id) treeStore.openNodeMenu(d.x, d.y, d.id, (p) => navigateTo(p));
    });
  sidebar.appendChild(tree.el);

  function syncTree() {
    tree.nodes(treeStore.roots()).expanded(treeStore.expanded()).value(currentPath);
  }

  const pane = document.createElement("div");
  pane.className = "cb-file-picker-pane";
  body.appendChild(pane);

  const topbar = document.createElement("div");
  topbar.className = "cb-file-picker-topbar";
  pane.appendChild(topbar);

  // Nav buttons + breadcrumb/type-a-path hybrid (shared with Filer). The
  // picker owns history, so we hand the bar our go*/canGo* + navigateTo.
  // createPathBar is async (it lazy-loads sdk/gui toolkit widgets) — see
  // js/path-bar.js's header comment; pickPath is already an async function.
  const pathBar = await createPathBar({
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
    void treeStore.setCurrentPath(currentPath);
    syncTree();
    pathBar.setPath(currentPath);
    updatePrimary();
    view.navigate(currentPath);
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
      glyph.className = "px-icon " + (v === "list" ? "px-bulletlist" : "px-grid-2x2");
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

  // Initial paint. (Nav buttons + crumbs paint themselves in createPathBar;
  // the places tree paints from its store's async rebuild via syncTree.)
  syncTree();
  void treeStore.setCurrentPath(currentPath);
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
    styles: [...pickerSheets, iconTileSheet(), folderViewSheet()],
    windowClass: "cb-file-picker-dialog",
  });
  offKeyNav();
  pathBar.destroy(); // pop the path-edit handler if the dialog closed mid-edit
  view.destroy();
  treeStore.destroy();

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
