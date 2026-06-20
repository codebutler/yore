// Build the filer body: address bar + body (icon grid OR cb-table list)
// + status footer. Async because vfs.list is async.
//
// View modes: 'icons' (default) and 'list'. Toggle via toolbar buttons;
// choice persists globally in localStorage ('filer.viewMode').

import { createFolderView } from "../../folder-view.js";
import { createPathBar } from "../../path-bar.js";
import { tooltip } from "../../tooltip.js";
import { wireSplitter } from "../../splitter.js";

const VIEW_KEY = "filer.viewMode";
function getViewMode() {
  try {
    return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "icons";
  } catch {
    return "icons";
  }
}
function setViewMode(mode) {
  try {
    localStorage.setItem(VIEW_KEY, mode);
  } catch {}
}

// Tree-sidebar visibility persists globally, like the view mode. Default
// on — only an explicit '0' (toggled off) hides it.
const SIDEBAR_KEY = "filer.sidebar";
function getSidebarVisible() {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== "0";
  } catch {
    return true;
  }
}
function setSidebarVisible(on) {
  try {
    localStorage.setItem(SIDEBAR_KEY, on ? "1" : "0");
  } catch {}
}

/**
 * @param {string} path
 * @param {any} navigate
 * @param {{
 *   win?: any,
 *   selectedPaths?: Set<string>,
 *   treeEl?: HTMLElement,
 *   findEl?: HTMLElement | null,
 *   findEntries?: any[] | null,
 * }} [opts]
 */
export async function renderFiler(path, navigate, opts = {}) {
  const selectedPaths = opts.selectedPaths || new Set();
  const treeEl = opts.treeEl || null;
  const findEl = opts.findEl || null;
  // When non-null, the folder-view renders these entries (Filer's Find
  // results) instead of listing `path`. The find element above the body
  // is the user surface; this is just the data side.
  const findEntries = opts.findEntries || null;
  // The host window. Passed explicitly because the body now lives in a
  // shadow root — root.closest('cb-window') can't cross the boundary, so
  // the selection callback would never reach the window otherwise.
  const win = opts.win || null;
  const root = document.createElement("div");
  root.className = "cb-filer";

  // Toolbar: shared hybrid path bar (Back/Forward/Up + breadcrumb/type-a-
  // path frame — see js/path-bar.js) + view-mode toggle. Bare flex row
  // (matches the file picker's .cb-file-picker-topbar) — using <cb-toolbar>
  // here adds chrome (background, border-bottom, min-height, padding) that
  // doesn't match the picker. Filer owns its history (by inode id), so we
  // hand the bar navigate's go*/canGo* methods and route crumb clicks /
  // typed paths back through navigate(). The toolbar spans the full width
  // above the sidebar + view.
  const toolbar = document.createElement("div");
  toolbar.className = "cb-filer-toolbar";

  // Tree sidebar — only when the host hands us its persistent <cb-tree>
  // element (re-parented across refreshes so expansion survives). Built
  // now so the body row + the right-edge toggle can reference it.
  let aside = null;
  if (treeEl) {
    aside = document.createElement("aside");
    aside.className = "cb-filer-sidebar";
    aside.hidden = !getSidebarVisible();
    aside.appendChild(treeEl);
  }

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

  // View-mode toggle — a segmented list|icons control (matches the file
  // picker). The current mode carries .is-selected; switching persists
  // the choice and re-navigates (replace), which repaints this control.
  const mode = getViewMode();
  const views = document.createElement("div");
  views.className = "cb-view-toggle";
  for (const v of /** @type {const} */ (["list", "icons"])) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cb-view-toggle-btn";
    btn.dataset.view = v;
    if (v === mode) btn.classList.add("is-selected");
    const glyph = document.createElement("span");
    glyph.className = "px-icon " + (v === "list" ? "px-bulletlist" : "px-grid-2x2");
    btn.appendChild(glyph);
    const viewLabel = v === "list" ? "List view" : "Icon view";
    // Direct per-element tooltip (the global data-tooltip delegate can't
    // see elements inside the window's shadow root).
    tooltip(btn, viewLabel);
    btn.setAttribute("aria-label", viewLabel);
    btn.addEventListener("click", () => {
      if (mode === v) return;
      setViewMode(v);
      navigate(path, { replace: true });
    });
    views.appendChild(btn);
  }
  toolbar.appendChild(views);

  // Find toggle — opens the search bar (also bound to Ctrl/Cmd+F via the
  // window's key handler). Live only when the host hands us the find
  // element from its persistent instance.
  if (findEl && win?._filerFind) {
    const findBtn = document.createElement("button");
    findBtn.type = "button";
    findBtn.className = "cb-filer-find-btn";
    const fg = document.createElement("span");
    fg.className = "px-icon px-search";
    fg.setAttribute("aria-hidden", "true");
    findBtn.appendChild(fg);
    tooltip(findBtn, "Find (Ctrl/⌘+F)");
    findBtn.setAttribute("aria-label", "Find");
    findBtn.addEventListener("click", () => {
      const f = /** @type {any} */ (win)._filerFind;
      if (f.isOpen()) f.close();
      else f.open();
    });
    toolbar.appendChild(findBtn);
  }

  root.appendChild(toolbar);

  // Persistent find bar (managed by index.js, re-parented across
  // refreshes). Sits flush under the toolbar; hidden when find is
  // inactive so it claims no vertical space.
  if (findEl) root.appendChild(findEl);

  // Status footer — the count is filled by the folder-view's onListChange
  // (it does the single directory fetch; we don't fetch again here). The
  // far-left button toggles the tree sidebar (matches Weave/Surf — see
  // js/apps/surf/template.html). Count goes into a span so the button
  // doesn't get clobbered.
  const status = document.createElement("cb-statusbar");
  status.className = "cb-filer-status";
  /** @type {HTMLButtonElement | null} */
  let sidebarBtn = null;
  // Forward-declared so the toggle handler can collapse the resize divider
  // along with the sidebar (the divider is built further down, once the
  // folder view exists). Without this a hidden sidebar leaves an orphaned
  // 1px divider — plus its invisible grab strip — floating at the body's
  // left edge.
  /** @type {HTMLDivElement | null} */
  let divider = null;
  if (treeEl && aside) {
    const sideAside = aside;
    let visible = getSidebarVisible();
    const label = () => (visible ? "Hide sidebar" : "Show sidebar");
    sidebarBtn = document.createElement("button");
    sidebarBtn.type = "button";
    sidebarBtn.className = "cb-filer-sidebar-toggle";
    sidebarBtn.classList.toggle("is-active", visible);
    sidebarBtn.setAttribute("aria-pressed", visible ? "true" : "false");
    const glyph = document.createElement("span");
    glyph.className = "px-icon px-sidebar";
    glyph.setAttribute("aria-hidden", "true");
    sidebarBtn.appendChild(glyph);
    // Direct per-element tooltip (shadow-root safe — see view toggle above).
    tooltip(sidebarBtn, label());
    sidebarBtn.setAttribute("aria-label", label());
    sidebarBtn.addEventListener("click", () => {
      visible = !visible;
      setSidebarVisible(visible);
      sideAside.hidden = !visible;
      if (divider) divider.hidden = !visible;
      sidebarBtn?.classList.toggle("is-active", visible);
      sidebarBtn?.setAttribute("aria-pressed", visible ? "true" : "false");
      tooltip(sidebarBtn, label());
      sidebarBtn?.setAttribute("aria-label", label());
    });
    status.appendChild(sidebarBtn);
  }
  const statusText = document.createElement("span");
  statusText.className = "cb-filer-status-text";
  status.appendChild(statusText);

  const view = createFolderView({
    path,
    viewMode: mode,
    multi: true,
    selection: selectedPaths,
    // When find is open we hand the view a pre-fetched result list;
    // null means use the normal vfsList(path) listing.
    entries: findEntries,
    onOpen: async (entry) => {
      if (entry.type === "folder") return navigate(entry.path);
      const { openEntry } = await import("./index.js");
      openEntry(entry);
    },
    onSelectionChange: (paths) => {
      if (win) /** @type {any} */ (win)._filerSelectedPaths = paths;
    },
    onListChange: (entries) => {
      // "Search-mode" tracks whether the view is showing override entries
      // — find can be open with an empty query (which falls back to a
      // normal listing), and in that case the foot-line should still say
      // "items", not "0 matches".
      const showingResults = !!(win && /** @type {any} */ (win)._filerFindResults);
      const noun = showingResults ? "match" : "item";
      statusText.textContent =
        entries.length + " " + noun + (entries.length === 1 ? "" : noun === "match" ? "es" : "s");
    },
  });

  // Body row sits between the full-width toolbar and status: optional tree
  // sidebar on the left, folder view filling the rest.
  const bodyRow = document.createElement("div");
  bodyRow.className = "cb-filer-body";
  if (aside) {
    bodyRow.appendChild(aside);
    // Draggable divider between the tree sidebar and folder view. Mirrors
    // the sidebar's collapsed state so it never lingers without a sidebar.
    divider = document.createElement("div");
    divider.className = "cb-filer-sidebar-divider";
    divider.hidden = aside.hidden;
    bodyRow.appendChild(divider);
    // Wire the splitter with localStorage persistence
    wireSplitter(divider, {
      axis: "x",
      getSize: () => aside.getBoundingClientRect().width,
      setSize: (px) => {
        aside.style.flex = `0 0 ${px}px`;
      },
      min: 80,
      max: 400,
      persistKey: "filer.sidebar.w",
    });
  }
  bodyRow.appendChild(view.el);
  root.appendChild(bodyRow);
  root.appendChild(status);

  // Expose the view handle so the window's key handler can delegate
  // arrow-key navigation (and so refresh can destroy the prior view).
  /** @type {any} */ (root)._folderView = view;

  return root;
}
