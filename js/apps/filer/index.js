// Filer — single-pane icon grid for browsing the VFS. openFiler(path)
// reuses an existing window already showing that path (restoring it
// if minimized, activating it either way); otherwise mounts a new one
// and cascades it via app-mount's built-in offset.
//
// Multi-instance: one cb-window per folder, keyed by VFS inode id
// (instanceKey: <inode>). Each window's "current folder" is tracked by
// id; when the folder is renamed / moved / trashed by some other
// surface, followById fires and the window's title + body re-render
// against the new path automatically. Recovery (walk up to a surviving
// ancestor) only kicks in when the folder is actually deleted.
//
// Real pc-ui port:
//   - Per-window state lives in a Solid createMutable inside the
//     openFiler() closure — NO module-level mutable state and NO
//     per-window state on the cb-window element. Closure capture keeps
//     it scoped, GCs cleanly when the window goes away.
//   - The body chrome (Statusbar + count + sidebar toggle button) is
//     declarative via the pc-ui widget catalog; the inner toolbar / path-bar
//     / folder-view / tree-sidebar are imperative builder factories
//     (high-volume listing, custom keyboard wiring, persistent across
//     refreshes) mounted into ref-captured host divs.
//   - The registry calls create() lazily; create() returns the
//     show/hide/isVisible/openFile surface. show() opens a new window
//     at /; hide() / isVisible() are no-ops because filer is
//     multi-instance.

import { createMutable, onCleanup } from "solid-js";
import { VStack, Statusbar, Box, Button, Icon, Label } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { desktopIconSheet as buildDesktopIconSheet } from "../../lib/pc-ui-dom/widgets/desktop.js";
// Adopted into each window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated. The Desktop widget
// supplies .cb-marquee + .cb-tile-rename via desktopIconSheet() (was
// css/cb-desktop-icon.css). Both mount inside the grid (shadow), so the
// sheet adoption is required here.
const desktopIconSheet = buildDesktopIconSheet();

// Inline style objects for the JSX-level chrome. The `.cb-filer-sidebar`
// has a tricky `[hidden]` rule (the inline display: flex outweighs UA
// [hidden] { display: none }) — we apply the hide flip as a reactive
// `style.display` instead of relying on the attribute.
const filerOuterStyle = { display: "flex", flexDirection: "column", height: "100%" };
const filerRootStyle = {
  flex: "1 1 auto",
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
};
const filerToolbarStyle = {
  flex: "0 0 auto",
  display: "flex",
  alignItems: "stretch",
  gap: 6,
  padding: 6,
};
const filerBodyStyle = {
  flex: "1 1 auto",
  minHeight: 0,
  display: "flex",
  flexDirection: "row",
};
const filerSidebarBaseStyle = {
  flex: "0 0 var(--cb-filer-sidebar-w, 168px)",
  minWidth: 0,
  minHeight: 0,
  display: "flex",
  borderRight: "1px solid rgb(var(--c-accent) / 0.3)",
  background: "rgb(var(--c-accent) / 0.03)",
};
const filerViewHostStyle = {
  flex: "1 1 auto",
  minWidth: 0,
  display: "flex",
  // The folder view child needs flex too — was `.cb-filer-view-host >
  // .cb-folder-view { flex: 1 1 auto; min-width: 0 }`.
  "& > .cb-folder-view": { flex: "1 1 auto", minWidth: 0 },
};
const filerStatusStyle = {
  flex: "0 0 auto",
  fontVariantNumeric: "tabular-nums",
};
const filerSidebarToggleStyle = {
  flex: "0 0 auto",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  marginRight: 6,
  padding: "1px 3px",
  border: 0,
  background: "transparent",
  color: "inherit",
  cursor: "var(--cursor-pointer)",
  "&:hover": { color: "rgb(var(--c-fg) / 0.85)" },
  '&[aria-pressed="true"]': { color: "rgb(var(--c-accent))" },
  "& .px-icon": { width: 15, height: 15 },
};
const filerTreeStyle = {
  flex: "1 1 auto",
  minWidth: 0,
  minHeight: 0,
  padding: "4px 0",
  // The Tree widget's branch labels resolve --cb-tree-branch-weight via
  // var(), so this custom property still flows in after absorption.
  "--cb-tree-branch-weight": "normal",
};

import { mountWindow, getInstanceWindow, clearInstanceCache } from "../../app-mount.js";
import { appWindows } from "../../app-registry.js";
import {
  subscribe as vfsSubscribe,
  stat as vfsStat,
  statById,
  pathFor,
  moveToTrash,
} from "../../vfs/index.js";
import { activateWindow } from "../../window-manager/index.js";
import { showWindowGroup } from "../../window-actions.js";
import { openEntry as openFileEntry } from "../../file-opener.js";
import { isTextInput } from "../../keyboard.js";
import { followById } from "../../follow-by-id.js";
import { openQuickLook, closeQuickLook, isQuickLookOpen } from "../../quick-look.js";
import { createFolderView, folderViewSheet } from "../../folder-view.js";
import { createPathBar, pathBarSheet } from "../../path-bar.js";
import { viewToggleSheet } from "../../view-toggle.js";
import { tooltip } from "../../tooltip.js";
import { applyIconMaskStyle } from "../../lib/pc-ui-recipes/icon.js";
import { createFilerTree } from "./tree-sidebar.js";
import { glyphForPath } from "../../icon-glyph.js";

// View-mode + sidebar-visibility prefs persist globally in localStorage
// (every filer window shares the same default; flipping in one window
// flips for the next-opened window). Per-window override happens via
// the local mutable; the persisted value seeds it on mount.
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

function normalizePath(p) {
  if (!p) return "/";
  if (p === "/") return "/";
  return p.replace(/\/+$/, "") || "/";
}

function parentOf(path) {
  if (path === "/") return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function pathLabel(path) {
  if (path === "/") return "PC";
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1) || "/";
}

// Find an open filer window currently displaying the inode at `id`,
// or null. Closed windows are filtered by appWindows() so the next
// open creates a fresh instance.
function findFilerForId(id) {
  for (const win of appWindows("filer")) {
    if (/** @type {any} */ (win)._filerCurrentId === id) return win;
  }
  return null;
}

// Open `path` in Filer. Re-uses an existing window showing the same
// folder (matched by inode id, so renames don't fork into duplicates).
export async function openFiler(path = "/") {
  path = normalizePath(path);
  const start = await vfsStat(path).catch(() => null);
  if (!start || start.type !== "folder") {
    // Path doesn't resolve — bail to root.
    if (path !== "/") return openFiler("/");
    return null;
  }

  const existing = findFilerForId(start.id);
  if (existing) {
    if (existing.classList.contains("minimized")) {
      showWindowGroup(existing);
    } else {
      activateWindow(existing);
    }
    return existing;
  }

  // findFilerForId already confirmed no live window currently shows
  // this folder. If the system cache still has an entry under this id
  // (a window that opened here but has since navigated elsewhere),
  // drop it so we mount fresh — otherwise mountWindow's cache hit
  // would hand back the window currently viewing some other folder.
  if (getInstanceWindow("filer", start.id)) {
    clearInstanceCache("filer", start.id);
  }

  // Per-window reactive state — lives in this closure for the lifetime
  // of the window. No module-level state. No `win._filer*` mutables on
  // the DOM node — the window only needs the discriminator
  // `_filerCurrentId` (for findFilerForId / the broad VFS subscribe
  // filter) and `_filerInstance` (so the closure can be reached from
  // outside helpers).
  const state = createMutable({
    /** @type {string} */
    currentPath: start.path,
    /** @type {string|number} */
    currentId: start.id,
    /** @type {Array<string|number>} */
    history: [start.id],
    historyIndex: 0,
    viewMode: getViewMode(),
    sidebarVisible: getSidebarVisible(),
    /** @type {Set<string>} */
    selectedPaths: new Set(),
    itemCount: 0,
  });

  // Imperative widget handles captured by ref callbacks. The folder view
  // + path bar are rebuilt by refresh() and need explicit destroy(); the
  // tree-sidebar is one element re-parented across rebuilds so its
  // expansion state survives.
  /** @type {{ el: HTMLElement, destroy?: () => void, handleArrowKey?: (e: KeyboardEvent) => boolean } | null} */
  let folderView = null;
  /** @type {{ el: HTMLElement, destroy?: () => void } | null} */
  let pathBar = null;
  /** @type {HTMLElement | null} */
  let toolbarHost = null;
  /** @type {HTMLElement | null} */
  let viewBodyHost = null;
  /** @type {HTMLElement | null} */

  // Tree sidebar — persists across refresh()es (the expansion state
  // would otherwise reset). Created up-front so the body row can adopt
  // it on every refresh.
  /** @type {any} */
  let nav = null;
  const tree = createFilerTree({ onNavigate: (p) => nav(p) });

  const win = await mountWindow({
    app: "filer",
    title: "Filer",
    // Per-folder identity: engages the system's geom persistence
    // (last-used size/position remembered per folder) and lets the
    // cache short-circuit when reopening the same folder. The
    // findFilerForId check above still handles the navigation case
    // where a window's current folder differs from its mount key.
    instanceKey: start.id,
    label: pathLabel(start.path),
    // Address bar + status bar + at least one icon row of grid have to
    // fit, so the user can't shrink the window past where they'd clip.
    minWidth: 200,
    minHeight: 180,
    width: 420,
    height: 320,
    isolated: true,
    styles: [
      ...(pathBarSheet() ? [pathBarSheet()] : []),
      ...(folderViewSheet() ? [folderViewSheet()] : []),
      ...(viewToggleSheet() ? [viewToggleSheet()] : []),
      ...(desktopIconSheet ? [desktopIconSheet] : []),
    ],
    // Solid renders the declarative shell into this container; refresh()
    // rebuilds the imperative bits (path bar / folder view) into the
    // captured hosts. setup runs after the body lands in the shadow
    // root and we have `$root`. The flex-column rules (was `.cb-filer`
    // in style.css) are applied inline so this outer host gives the
    // VStack root a determined-height flex slot to fill.
    body: () => {
      const container = document.createElement("div");
      // Retain the `cb-filer` anchor — the setup() callback queries for
      // it below via `win.$root.querySelector(".cb-filer")` to locate the
      // Solid mount point. The flex-column styling (was `.cb-filer` in
      // style.css) is applied inline so it doesn't depend on a sheet.
      container.className = "cb-filer";
      Object.assign(container.style, {
        display: "flex",
        flexDirection: "column",
        height: "100%",
      });
      return container;
    },
  });

  if (typeof /** @type {any} */ (win).applyHeight === "function") {
    /** @type {any} */ (win).applyHeight(320);
  }

  // Mark the window with its current folder for findFilerForId() and for
  // the broad VFS subscribe filter below. _filerInstance lets external
  // hooks (the registry-level helpers) reach the per-window closure.
  /** @type {any} */ (win)._filerCurrentId = start.id;
  /** @type {any} */ (win)._geomKey = `filer:${start.id}`;

  // Render the declarative shell. The Solid root captures `state` from
  // closure; widgets read activeCss for their per-window emotion sheet.
  // activeWin is needed by any future widget that uses useKeyHandler;
  // the filer's own key handler is wired directly on `win.setKeyHandler`
  // (see below) since it predates the hook.
  const container = win.$root.querySelector(".cb-filer");
  if (!container) throw new Error("[filer] body container missing after mount");
  const prevWin = activeWin.current;
  const prevCss = activeCss.current;
  activeWin.current = /** @type {any} */ (win);
  activeCss.current = makeEmotionInstance(/** @type {any} */ (win).$root);
  let dispose = null;
  try {
    dispose = render(() => FilerBody(state, {
      onMountToolbar: (el) => {
        toolbarHost = el;
      },
      onMountBody: (el) => {
        viewBodyHost = el;
      },
      treeEl: tree.el,
      onToggleSidebar: () => {
        state.sidebarVisible = !state.sidebarVisible;
        setSidebarVisible(state.sidebarVisible);
      },
    }), container);
  } finally {
    activeWin.current = prevWin;
    activeCss.current = prevCss;
  }
  /** @type {any} */ (win)._filerInstance = { state, dispose };

  // ── Navigation closure (history by inode id) ────────────────────────
  // Per-window — captures `state`. Returned function is invoked by
  // the path bar / tree sidebar / folder double-click.
  async function navigate(newPath, opts = {}) {
    newPath = normalizePath(newPath);
    const stat = await vfsStat(newPath).catch(() => null);
    if (!stat) return;
    const id = stat.id;
    if (opts.replace) {
      state.history[state.historyIndex] = id;
    } else if (!opts.fromBack) {
      state.history.length = state.historyIndex + 1;
      state.history.push(id);
      state.historyIndex = state.history.length - 1;
    }
    state.currentId = id;
    rebindFollow(newPath, id);
    await refresh(newPath, id);
  }
  navigate.goBack = async () => {
    if (state.historyIndex <= 0) return;
    state.historyIndex -= 1;
    const id = state.history[state.historyIndex];
    const p = await pathFor(id);
    if (!p) return;
    state.currentId = id;
    rebindFollow(p, id);
    await refresh(p, id);
  };
  navigate.goForward = async () => {
    if (state.historyIndex >= state.history.length - 1) return;
    state.historyIndex += 1;
    const id = state.history[state.historyIndex];
    const p = await pathFor(id);
    if (!p) return;
    state.currentId = id;
    rebindFollow(p, id);
    await refresh(p, id);
  };
  navigate.goUp = () => {
    const p = state.currentPath;
    if (!p || p === "/") return;
    navigate(parentOf(p));
  };
  navigate.canGoBack = () => state.historyIndex > 0;
  navigate.canGoForward = () => state.historyIndex < state.history.length - 1;
  navigate.canGoUp = () => state.currentPath && state.currentPath !== "/";
  nav = navigate;

  // Rebuild the imperative path bar + folder view into the captured
  // hosts. Called on initial mount, on navigate, and whenever the
  // broad VFS subscribe fires for a path that affects the current view.
  async function refresh(path, idOverride) {
    path = normalizePath(path);
    // Snapshot the current selection so refreshes triggered by an
    // in-folder change (rename, drop) don't drop selection. Selection
    // is held in `state.selectedPaths` — the folder-view's
    // onSelectionChange writes back to it.
    const selectedPaths = new Set(state.selectedPaths);
    state.currentPath = path;
    if (idOverride != null) {
      state.currentId = idOverride;
      // Re-target geom persistence at the folder now being viewed so a
      // resize while here is saved against this folder, not the one the
      // window was originally opened with. See app-mount.js geom notes.
      /** @type {any} */ (win)._filerCurrentId = idOverride;
      /** @type {any} */ (win)._geomKey = `filer:${idOverride}`;
    }

    // Destroy prior view (unwires its marquee listener) and prior path
    // bar (pops a pending path-edit keyboard handler) before replacing.
    folderView?.destroy?.();
    pathBar?.destroy?.();
    folderView = null;
    pathBar = null;

    // Rebuild toolbar host (path bar + view-toggle).
    if (toolbarHost) {
      while (toolbarHost.firstChild) toolbarHost.removeChild(toolbarHost.firstChild);
      pathBar = createPathBar({
        path,
        onNavigate: (p) => navigate(p),
        goBack: navigate.goBack,
        goForward: navigate.goForward,
        goUp: navigate.goUp,
        canGoBack: navigate.canGoBack,
        canGoForward: navigate.canGoForward,
        canGoUp: navigate.canGoUp,
      });
      toolbarHost.appendChild(pathBar.el);

      // View-mode segmented control — same shape the file picker uses.
      const views = document.createElement("div");
      views.className = "cb-view-toggle";
      for (const v of /** @type {const} */ (["list", "icons"])) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cb-view-toggle-btn";
        btn.dataset.view = v;
        if (v === state.viewMode) btn.classList.add("is-selected");
        const glyph = document.createElement("span");
        applyIconMaskStyle(glyph, v === "list" ? "bulletlist" : "grid-2x2");
        btn.appendChild(glyph);
        const viewLabel = v === "list" ? "List view" : "Icon view";
        tooltip(btn, viewLabel);
        btn.setAttribute("aria-label", viewLabel);
        btn.addEventListener("click", () => {
          if (state.viewMode === v) return;
          state.viewMode = v;
          setViewMode(v);
          navigate(path, { replace: true });
        });
        views.appendChild(btn);
      }
      toolbarHost.appendChild(views);
    }

    // Rebuild folder-view body. The aside (tree sidebar) is re-parented
    // each refresh so its expansion state survives — Solid owns its
    // outer `<aside>` wrapper, we just appendChild the persistent tree.
    if (viewBodyHost) {
      while (viewBodyHost.firstChild) viewBodyHost.removeChild(viewBodyHost.firstChild);
      folderView = createFolderView({
        path,
        viewMode: /** @type {"icons" | "list"} */ (state.viewMode),
        multi: true,
        selection: selectedPaths,
        onOpen: async (entry) => {
          if (entry.type === "folder") return navigate(entry.path);
          openFileEntry(entry);
        },
        onSelectionChange: (paths) => {
          state.selectedPaths = new Set(paths);
        },
        onListChange: (entries) => {
          state.itemCount = entries.length;
        },
      });
      viewBodyHost.appendChild(folderView.el);
    }

    // Reveal + highlight the current folder in the tree sidebar.
    tree.setCurrentPath(path);

    // Retitle through the window helper — the titlebar lives in light
    // DOM, and setTitle reflows the rendered label + keeps the attr in
    // sync.
    /** @type {any} */ (win).setTitle(pathLabel(path));
    // Taskbar reflects the current view. Root → computer glyph (no
    // entry exists for '/'); every other path goes through the shared
    // resolver so curated synthetic folders (/Apps/Games → px-gamepad,
    // /Network → px-server, …) come through as-is. glyphForPath returns
    // string|object|null; for the attribute we only set a string.
    const winIcon = path === "/" ? "px-computer" : (await glyphForPath(path)) || "px-folder";
    win.setAttribute("icon", typeof winIcon === "string" ? winIcon : "px-folder");
  }

  // Follow the current folder by id — renames / moves update the path
  // automatically; remove closes / walks-up via recovery. Rebind when
  // the user navigates.
  let unfollow = /** @type {(() => void) | null} */ (null);
  function rebindFollow(newPath, newId) {
    try {
      unfollow?.();
    } catch {}
    unfollow = followById(
      newId,
      /** @type {any} */ ({
        onPath: (np) => {
          state.currentPath = np;
          refresh(np);
        },
        onGone: () => recoverFromGone(),
      }),
    );
  }
  rebindFollow(start.path, start.id);

  // Broad VFS subscription for child updates (a file inside the visible
  // folder was added/removed/modified). Move events whose subject is
  // the current folder are handled by followById above.
  const unsub = vfsSubscribe("/", async (evt) => {
    const current = state.currentPath;
    if (!current) return;
    if (!evt.path.startsWith(current) && !current.startsWith(evt.path)) return;
    if (evt.kind === "move" && evt.id === state.currentId) return;
    refresh(current);
  });

  async function recoverFromGone() {
    const cur = state.currentPath;
    let p = cur;
    while (p && p !== "/") {
      p = parentOf(p);
      const s = await vfsStat(p).catch(() => null);
      if (s && s.type === "folder") break;
    }
    // Prune dead ids from history.
    const keep = [];
    for (const hid of state.history) {
      if (await statById(hid).catch(() => null)) keep.push(hid);
    }
    state.history = keep;
    state.historyIndex = Math.max(0, keep.length - 1);
    navigate(p || "/", { replace: true });
  }

  // Arrow keys move the selection through this window's grid. Body
  // lives in the shadow root — query tiles through win.$root, not `win`.
  // Quick Look is dismissed via its own pushHandler once it's open.
  /** @type {any} */ (win).setKeyHandler((e) => {
    if (isTextInput(e)) return false;
    const root = win.$root;
    // Enter: open the selected tile (same as double-click).
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const sel = /** @type {any} */ (root.querySelector(".cb-folder-view-tile.is-selected"));
      if (sel?._tileOpen) {
        sel._tileOpen();
        return true;
      }
      return false;
    }
    // Space: Quick Look for the selected tile. Falls through to nav if
    // nothing is selected (so a sweep of empty Filer doesn't trap the
    // key).
    if (
      (e.key === " " || e.code === "Space") &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey
    ) {
      if (isQuickLookOpen()) {
        closeQuickLook();
        return true;
      }
      const selected = /** @type {HTMLElement | null} */ (
        root.querySelector(".cb-folder-view-tile.is-selected")
      );
      if (!selected) return false;
      const path = selected.dataset.path;
      if (!path) return false;
      vfsStat(path)
        .then((entry) => {
          if (entry) openQuickLook(entry);
        })
        .catch(() => {});
      return true;
    }
    const consumed = folderView?.handleArrowKey?.(e) ?? false;
    // When Quick Look is up, arrow keys move the underlying selection
    // AND re-target the preview — matches macOS Quick Look's "browse
    // through files" behavior.
    if (consumed && isQuickLookOpen()) {
      const sel = /** @type {HTMLElement | null} */ (
        root.querySelector(".cb-folder-view-tile.is-selected")
      );
      const p = sel?.dataset.path;
      if (p)
        vfsStat(p)
          .then((entry) => {
            if (entry) openQuickLook(entry);
          })
          .catch(() => {});
    }
    return consumed;
  });

  // Initial refresh — populates toolbar + folder-view + tree highlight.
  await refresh(start.path, start.id);

  // Tear-down: the cb-window can disappear via the registry sweep (no
  // explicit lifecycle hook for that path), so observe document removal
  // and release closure-held resources when it happens. Solid's onCleanup
  // fires when dispose() runs.
  const obs = new MutationObserver(() => {
    if (!document.body.contains(win)) {
      try {
        unfollow?.();
      } catch {}
      try {
        unsub();
      } catch {}
      try {
        folderView?.destroy?.();
      } catch {}
      try {
        pathBar?.destroy?.();
      } catch {}
      try {
        tree.destroy();
      } catch {}
      try {
        dispose?.();
      } catch {}
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });

  activateWindow(win);
  return win;
}

// ── Declarative body (pc-ui widgets) ──────────────────────────────────
// Builds the outer column: toolbar host (top), body row (aside + view
// host), statusbar (sidebar-toggle + reactive item count). The toolbar
// + folder view + tree are imperative — Solid just owns their wrappers
// + reactively flips the aside `hidden` attribute.
function FilerBody(state, hooks) {
  // onCleanup runs when render()'s dispose fires (on window teardown).
  // Nothing per-component to release here — outer closure owns subs.
  onCleanup(() => {});

  return VStack(
    { style: filerRootStyle },
    Box({
      style: filerToolbarStyle,
      ref: hooks.onMountToolbar,
    }),
    Box(
      { style: filerBodyStyle },
      // Sidebar wrapper. Solid owns it; the persistent tree element is
      // appended on mount via this aside's ref. The aside is owned by
      // Solid and persists across refresh()es; we use a reactive `display`
      // (not `hidden:`) because the inline `display: flex` outweighs the
      // UA `[hidden] { display: none }` rule.
      Box({
        style: () => ({
          ...filerSidebarBaseStyle,
          display: state.sidebarVisible ? "flex" : "none",
        }),
        ref: (el) => {
          if (hooks.treeEl && hooks.treeEl.parentNode !== el) {
            el.appendChild(hooks.treeEl);
          }
        },
      }),
      Box({
        // Carries the legacy `cb-filer-view-host` anchor as a JS-set class
        // — necessary because the shared cb-folder-view sheet has rules
        // keyed on this descendant relationship. The `class:` field on Box
        // wipes our emotion class, so re-add the layout via inline style
        // (filerViewHostStyle above carries the same flex rules + the
        // descendant `& > .cb-folder-view` matcher).
        style: filerViewHostStyle,
        ref: hooks.onMountBody,
      }),
    ),
    Statusbar(
      { style: filerStatusStyle },
      Button({
        style: filerSidebarToggleStyle,
        "aria-pressed": () => (state.sidebarVisible ? "true" : "false"),
        ariaLabel: () => (state.sidebarVisible ? "Hide sidebar" : "Show sidebar"),
        // Per-element tooltip — the global data-tooltip scraper can't
        // see into the window's shadow root. Tooltip text reads off
        // state.sidebarVisible at ref time AND when the aria-label
        // function re-runs; the tooltip itself doesn't follow state
        // (it's read on hover from the live aria-label).
        ref: (el) => tooltip(el, state.sidebarVisible ? "Hide sidebar" : "Show sidebar"),
        onClick: hooks.onToggleSidebar,
        label: Icon({ name: "pixelarticons/v1:layout-sidebar-left", size: 15 }),
      }),
      Label({
        text: () => state.itemCount + " item" + (state.itemCount === 1 ? "" : "s"),
      }),
    ),
  );
}

// Open an entry (called by render-like consumers on double-click).
export const openEntry = openFileEntry;

export { moveToTrash };

// ── Standardized registry surface ─────────────────────────────────────
// Filer is multi-instance — show() always opens a new window at /
// (which will reuse an existing one for the same folder). hide() /
// isVisible() are no-ops because there is no single canonical window.
//
// Registry calls module.create() lazily on first launch and holds the
// returned object on the process record; releases on quit so closure
// state is GC-eligible. Each create() is a fresh instance.
export function create() {
  function show() {
    return openFiler("/");
  }
  function hide() {
    /* no-op — multi-instance */
  }
  function isVisible() {
    return false;
  }
  function openFile(entry) {
    openFiler(entry?.path || "/");
  }
  return { show, hide, isVisible, openFile };
}
