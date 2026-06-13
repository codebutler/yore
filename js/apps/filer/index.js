// Filer — single-pane icon grid for browsing the VFS. openFiler(path)
// reuses an existing window already showing that path (restoring it
// if minimized, activating it either way); otherwise mounts a new one
// and cascades it via app-mount's built-in offset.
//
// Each window's "current folder" is tracked by its VFS inode id
// (win._filerCurrentId). When the folder is renamed / moved /
// trashed by some other surface, followById fires and the window's
// title + body re-render against the new path automatically. Recovery
// (walk up to a surviving ancestor) only kicks in when the folder is
// actually deleted.

import { importCss } from "../../css-import.js";
// Adopted into each window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated, so the page's CSS can't
// leak in and ours can't leak out. Kept as promises; resolveAppSheets awaits
// them. Filer's body is the shared folder-view (grid/list) + path bar +
// view/sidebar toggles, so the sheets that style those shared widgets are
// adopted alongside Filer's own style.css:
//   cb-path-bar     — the Back/Forward/Up + breadcrumb toolbar
//   cb-folder-view  — the icon grid / list-table listing body
//   cb-view-toggle  — the list|icons + sidebar segmented buttons
//   cb-desktop-icon — supplies .cb-marquee (rubber-band) + .cb-tile-rename,
//                     both of which mount inside the grid (shadow). Its
//                     desktop-specific selectors simply don't match here.
const styleSheet = importCss(import.meta.url, "./style.css");
const pathBarSheet = importCss(import.meta.url, "../../../css/cb-path-bar.css");
const folderSheet = importCss(import.meta.url, "../../../css/cb-folder-view.css");
const viewToggleSheet = importCss(import.meta.url, "../../../css/cb-view-toggle.css");
const desktopIconSheet = importCss(import.meta.url, "../../../css/cb-desktop-icon.css");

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
import { renderFiler } from "./render.js";
import { createFilerTree } from "./tree-sidebar.js";
import { createFilerFind } from "./find.js";
import { glyphForPath } from "../../icon-glyph.js";

function normalizePath(p) {
  if (!p) return "/";
  if (p === "/") return "/";
  return p.replace(/\/+$/, "") || "/";
}

// Find an open filer window currently displaying the inode at `id`,
// or null. Closed windows are filtered by appWindows() so the next
// open creates a fresh instance.
function findFilerForId(id) {
  for (const win of appWindows("filer")) {
    if (win._filerCurrentId === id) return win;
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
    // Stub body — refresh() fills it after history + nav are wired.
    width: 420,
    height: 320,
    isolated: true,
    styles: [styleSheet, pathBarSheet, folderSheet, viewToggleSheet, desktopIconSheet],
    body: () => document.createElement("div"),
  });
  if (typeof win.applyHeight === "function") win.applyHeight(320);
  // Content root: the cb-body shadow root for this isolated window. All
  // body queries (grid tiles, path bar, sidebar) go through here; chrome
  // (titlebar, taskbar) stays on `win`.
  /** @type {any} */ (win)._filerRoot = win.$root;

  // History tracks inode ids; the current path is derived for display.
  win._filerHistory = [start.id];
  win._filerIndex = 0;
  win._filerCurrentId = start.id;
  win._filerCurrentPath = start.path;
  // Save geom against the folder currently being viewed (read by
  // app-mount's geom-changed listener). Initial mount restored from
  // start.id via instanceKey; navigation below keeps this in sync so
  // resizing while viewing folder X persists to X, Finder-style.
  win._geomKey = `filer:${start.id}`;

  // Per-window navigation closure (history tracked by inode id). Created
  // up front so the tree sidebar can route its clicks through it.
  const nav = buildNav(win);

  // The tree sidebar persists across refreshes: refresh() rebuilds the
  // toolbar + folder view, but renderFiler re-parents this same <cb-tree>
  // element into the new markup, so its expansion state survives.
  const tree = createFilerTree({ onNavigate: (p) => nav(p) });
  /** @type {any} */ (win)._filerTree = tree;

  // Find bar — recursive name search rooted at the current folder.
  // Same persistence shape as the tree: created here, re-parented across
  // refreshes by renderFiler so the input value + bar visibility survive.
  // Results land on the live folder-view via the entries override; when
  // closed, the view drops back to its normal listing.
  const find = createFilerFind({
    getCurrentPath: () => /** @type {any} */ (win)._filerCurrentPath,
    onResults: (entries) => {
      /** @type {any} */ (win)._filerFindResults = entries;
      /** @type {any} */ (win)._filerView?.setEntries?.(entries);
    },
    onClose: () => {
      /** @type {any} */ (win)._filerFindResults = null;
      /** @type {any} */ (win)._filerView?.setEntries?.(null);
    },
  });
  /** @type {any} */ (win)._filerFind = find;

  await refresh(win, start.path);

  // Arrow keys move the selection through this window's grid. The nav
  // logic + selection-sync lives in the folder-view handle (set on each
  // refresh); we just delegate so Filer and the file picker share it.
  win.setKeyHandler((e) => {
    // Ctrl/Cmd+F opens (or refocuses) Find. Runs ahead of the text-input
    // guard so it still triggers when focus is in the path bar or the
    // find input itself.
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === "f" || e.key === "F")) {
      find.open();
      return true;
    }
    if (isTextInput(e)) return false;
    // Body lives in the shadow root — query tiles through it, not `win`.
    const root = /** @type {any} */ (win)._filerRoot;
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
    // key). Quick Look's own pushHandler owns dismissal once it's open.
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
    const consumed = /** @type {any} */ (win)._filerView?.handleArrowKey(e) ?? false;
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

  // Follow the current folder by id — renames / moves update the
  // path automatically; remove closes / walks-up via recovery.
  let unfollow = followById(
    win._filerCurrentId,
    /** @type {any} */ ({
      onPath: (newPath) => {
        win._filerCurrentPath = newPath;
        refresh(win, newPath);
      },
      onGone: () => recoverFromGone(win, nav),
    }),
  );
  // Re-bind followById when the current id changes (navigate to a new
  // folder). buildNav doesn't know about followById; we hook the
  // refresh path here via a wrapper.
  win._filerRefresh = (path, id) =>
    refresh(win, path, id, (newId) => {
      unfollow?.();
      unfollow = followById(
        newId,
        /** @type {any} */ ({
          onPath: (np) => {
            win._filerCurrentPath = np;
            refresh(win, np);
          },
          onGone: () => recoverFromGone(win, nav),
        }),
      );
    });

  // Also subscribe to broad VFS changes for child updates (a file
  // inside the visible folder was added/removed/modified).
  const unsub = vfsSubscribe("/", async (evt) => {
    const current = win._filerCurrentPath;
    if (!current) return;
    if (!evt.path.startsWith(current) && !current.startsWith(evt.path)) return;
    // Move events whose subject is the current folder are handled by
    // followById above; skip them here.
    if (evt.kind === "move" && evt.id === win._filerCurrentId) return;
    // A change in/around the current folder only affects the listing. The
    // rest of the body is path-derived and the path hasn't changed: the
    // toolbar, path bar, and divider are static, and the tree sidebar
    // refreshes itself off its own VFS subscription (tree-sidebar.js). So
    // re-list just the folder view in place rather than tearing down and
    // rebuilding the whole body — a full rebuild rips out stateful chrome
    // mid-interaction (e.g. an in-flight splitter drag, see #227) and walks
    // the VFS more than needed. The folder view preserves selection and
    // updates the status count via its own onListChange. Fall back to a
    // full refresh only if the view handle isn't ready yet.
    const view = /** @type {any} */ (win)._filerView;
    if (view?.refresh) view.refresh();
    else refresh(win, current);
  });

  const obs = new MutationObserver(() => {
    if (!document.body.contains(win)) {
      unfollow?.();
      unsub();
      tree.destroy();
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });

  activateWindow(win);
  return win;
}

async function refresh(win, path, idOverride, onIdChange) {
  path = normalizePath(path);
  // Snapshot the current selection so refreshes triggered by an
  // in-folder change (rename, drop) — and view-mode toggles — don't
  // drop selection. Restored by path after rerender; entries that no
  // longer live in this folder naturally fall out of the set.
  // win._filerSelectedPaths is always authoritative — written by the
  // folder-view's onSelectionChange in both icon and list mode.
  const selectedPaths = new Set(/** @type {any} */ (win)._filerSelectedPaths || []);
  win._filerCurrentPath = path;
  if (idOverride) {
    win._filerCurrentId = idOverride;
    // Re-target geom persistence at the folder now being viewed so a
    // resize while here is saved against this folder, not the one the
    // window was originally opened with. See app-mount.js geom notes.
    win._geomKey = `filer:${idOverride}`;
  }
  // Body content lives in the shadow root for this isolated window — the
  // stub <div> from mount, then each render's .cb-filer, is appended here
  // (not into cb-body's light DOM).
  const root = /** @type {any} */ (win)._filerRoot || win.$root;
  if (!root) return;
  // Destroy the prior folder-view (unwires its marquee listener) and path
  // bar (pops a pending path-edit keyboard handler) before swapping in the
  // new render. The tree sidebar element is held by win._filerTree and
  // re-parented into the fresh markup, so clearing the body is safe.
  /** @type {any} */ (win)._filerView?.destroy?.();
  /** @type {any} */ (win)._filerPathBar?.destroy?.();
  while (root.firstChild) root.removeChild(root.firstChild);
  const find = /** @type {any} */ (win)._filerFind;
  // If find is still open at refresh time (e.g. an in-folder add/remove
  // triggered the refresh while the user is searching), keep its results
  // on the new view; if find is closed, hand the view a normal listing.
  const findEntries = find?.isOpen() ? /** @type {any} */ (win)._filerFindResults || [] : null;
  const rendered = await renderFiler(path, buildNav(win), {
    win,
    selectedPaths,
    treeEl: /** @type {any} */ (win)._filerTree?.el,
    findEl: find?.el,
    findEntries,
  });
  /** @type {any} */ (win)._filerView = /** @type {any} */ (rendered)._folderView || null;
  /** @type {any} */ (win)._filerPathBar = /** @type {any} */ (rendered)._pathBar || null;
  root.appendChild(rendered);
  // Refresh the find bar's "in <folder>" scope text against the new path.
  find?.refreshScope?.();
  const newLabel = pathLabel(path);
  // Retitle through the window helper — the titlebar lives in light DOM,
  // and setTitle reflows the rendered label + keeps the attribute in sync.
  win.setTitle(newLabel);
  // Taskbar reflects the current view, not just the launcher. The root
  // gets the computer glyph (no entry exists for '/' itself); every
  // other path goes through the shared resolver so curated synthetic
  // folders (/Apps/Games → px-gamepad, /Network → px-server, etc.) come
  // through as-is.
  const winIcon = path === "/" ? "px-computer" : (await glyphForPath(path)) || "px-folder";
  // glyphForPath returns string|object|null; for the taskbar attribute
  // we only set a string (composed specs don't round-trip through an
  // HTML attribute). Default to the folder glyph for anything that
  // resolves to a composed spec or to nothing at all.
  win.setAttribute("icon", typeof winIcon === "string" ? winIcon : "px-folder");
  // Mirror the current folder in the tree sidebar (reveal + highlight).
  /** @type {any} */ (win)._filerTree?.setCurrentPath(path);
  if (onIdChange) onIdChange(win._filerCurrentId);
}

// Per-window nav helper: returns a `navigate(path, opts)` function with
// goBack / goForward / goUp methods (and matching can* predicates).
// Internally tracks history by inode id, not path.
function buildNav(win) {
  // Close the find bar (if open) when the user moves to a different
  // folder — search results are scoped to the previous root and are
  // stale the moment we navigate away. In-place refreshes (opts.replace
  // for the view-mode toggle, or same-id back/forward no-ops) keep it.
  function closeFindOnNavigate(nextId) {
    if (nextId === win._filerCurrentId) return;
    /** @type {any} */ (win)._filerFind?.close?.();
  }
  async function navigate(newPath, opts = {}) {
    newPath = normalizePath(newPath);
    const stat = await vfsStat(newPath).catch(() => null);
    if (!stat) return;
    const id = stat.id;
    if (!opts.replace) closeFindOnNavigate(id);
    const history = win._filerHistory;
    if (opts.replace) {
      history[win._filerIndex] = id;
    } else if (!opts.fromBack) {
      history.length = win._filerIndex + 1;
      history.push(id);
      win._filerIndex = history.length - 1;
    }
    win._filerCurrentId = id;
    if (win._filerRefresh) win._filerRefresh(newPath, id);
    else await refresh(win, newPath, id);
  }
  navigate.goBack = async () => {
    if (win._filerIndex <= 0) return;
    win._filerIndex -= 1;
    const id = win._filerHistory[win._filerIndex];
    const path = await pathFor(id);
    if (!path) return;
    closeFindOnNavigate(id);
    win._filerCurrentId = id;
    if (win._filerRefresh) win._filerRefresh(path, id);
    else await refresh(win, path, id);
  };
  navigate.goForward = async () => {
    if (win._filerIndex >= win._filerHistory.length - 1) return;
    win._filerIndex += 1;
    const id = win._filerHistory[win._filerIndex];
    const path = await pathFor(id);
    if (!path) return;
    closeFindOnNavigate(id);
    win._filerCurrentId = id;
    if (win._filerRefresh) win._filerRefresh(path, id);
    else await refresh(win, path, id);
  };
  navigate.goUp = () => {
    const p = win._filerCurrentPath;
    if (!p || p === "/") return;
    navigate(parentOf(p));
  };
  navigate.canGoBack = () => win._filerIndex > 0;
  navigate.canGoForward = () => win._filerIndex < win._filerHistory.length - 1;
  navigate.canGoUp = () => win._filerCurrentPath && win._filerCurrentPath !== "/";
  return navigate;
}

function parentOf(path) {
  if (path === "/") return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

// When the current folder's inode is removed entirely, navigate to
// the nearest still-existing ancestor.
async function recoverFromGone(win, nav) {
  const cur = win._filerCurrentPath;
  let p = cur;
  while (p && p !== "/") {
    p = parentOf(p);
    const s = await vfsStat(p).catch(() => null);
    if (s && s.type === "folder") break;
  }
  // Prune dead ids from history.
  const keep = [];
  for (const hid of win._filerHistory) {
    if (await statById(hid).catch(() => null)) keep.push(hid);
  }
  win._filerHistory = keep;
  win._filerIndex = Math.max(0, keep.length - 1);
  nav(p || "/", { replace: true });
}

function pathLabel(path) {
  if (path === "/") return "PC";
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1) || "/";
}

// Open an entry (called by render.js on double-click of a row).
export const openEntry = openFileEntry;

// Standardized registry surface. Filer is multi-instance — show()
// always opens a new window at /. hide() / isVisible() are no-ops.
export function show() {
  return openFiler("/");
}
export function hide() {
  /* no-op — multi-instance */
}
export function isVisible() {
  return false;
}

// File-opener entry point. Called by file-opener.js when a `folder`
// entry is double-clicked.
export function openFile(entry) {
  openFiler(entry?.path || "/");
}

// "Filer.showDesktop()" verb — minimise every visible cb-window so the
// desktop is uncovered. Matches the macOS Finder behaviour from the
// cross-app scripting demos in docs/cross-app-scripting.md.
export async function showDesktop() {
  const { minimizeWindow } = await import("../../window-actions.js");
  const wins = document.querySelectorAll("cb-window:not(.minimized)");
  for (const win of wins) minimizeWindow(/** @type {any} */ (win));
}

export { moveToTrash };
