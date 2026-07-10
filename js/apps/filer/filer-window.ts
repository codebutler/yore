// filer-window.ts — Filer's DOM-side orchestration, the toolkit port's
// counterpart to the classic index.js (and the typed successor to the
// retired dom-host.js — the last plain-.js dom-host in the codebase). Owns
// everything that touches real elements: mounting via
// mountToolkitInstanceWindow (instanceKey = folder inode id, reuse-by-
// content across windows exactly like the classic openFiler), adopting the
// shared js/path-bar.js and js/folder-view.js elements into the view's host
// boxes, followById/vfsSubscribe wiring, the window key handler (arrow nav /
// Enter / Space / Quick Look / Ctrl-F), and the recursive Find walk driving
// the toolkit SearchField. view.ts builds the reactive chrome; this file is
// the only place that creates/destroys the adopted DOM-owning children.
//
// Note the no-DOM app gate (tsconfig.nodom.json via check-app-nodom.mjs)
// still type-checks this file: it's reached transitively from index.ts, so
// the file not being named in the "files" list does not exempt it (see
// machines' screen-host.ts / viewer's render-engine.ts for the established
// precedent). This file survives that gate the same way those do — by never
// spelling a DOM lib type/global by name (`document`, `Element`,
// `MutationObserver`, …). Every DOM value crossing the `.hostEl()` boundary
// (or reached off `globalThis`) is `any` from there on, so the file degrades
// to `any`-typed plumbing under the no-dom lib and resolves to real DOM
// behavior under the root tsconfig.json (which has the "dom" lib) — both
// configs type-check it clean.

import { importCss } from "../../css-import.js";
// Adopted into this window's shadow root (mountToolkitInstanceWindow's
// `styles` passthrough — see js/gui-app.ts). cb-path-bar/cb-folder-view/
// cb-desktop-icon style the adopted path-bar.js / folder-view.js DOM.
// cb-table.css: folder-view.js's list mode embeds a raw <cb-table> (the
// element the toolkit DataTable wraps; DataTable self-adopts this sheet, but
// a classic component hosting the raw element adopts it here instead). The
// classic filer never adopted it, so its list view rendered as an unstyled
// grid (no header band, no row/column separators, headers colliding). That
// was a pre-existing bug, NOT a look worth preserving — adopting the sheet
// converges filer's detail/column list onto the SAME table chrome internals
// and every other cb-table consumer already use (header band, sort/resize
// affordances, proper cell padding).
const pathBarSheet = importCss(import.meta.url, "../../../css/cb-path-bar.css");
const folderSheet = importCss(import.meta.url, "../../../css/cb-folder-view.css");
const desktopIconSheet = importCss(import.meta.url, "../../../css/cb-desktop-icon.css");
const tableSheet = importCss(import.meta.url, "../../../css/cb-table.css");

import { mountToolkitInstanceWindow } from "../../gui-app.ts";
import { appWindows } from "../../app-registry.js";
import {
  subscribe as vfsSubscribe,
  stat as vfsStat,
  moveToTrash as vfsMoveToTrash,
} from "../../vfs/index.js";
import { activateWindow } from "../../window-manager/index.js";
import { showWindowGroup } from "../../window-actions.js";
import { openEntry as openFileEntry } from "../../file-opener.js";
import { isTextInput } from "../../keyboard.js";
import { followById } from "../../follow-by-id.js";
import { openQuickLook, closeQuickLook, isQuickLookOpen } from "../../quick-look.js";
import { glyphForPath } from "../../icon-glyph.js";
import { createFolderView } from "../../folder-view.js";
import { createPathBar } from "../../path-bar.js";
import { effect } from "../../../sdk/gui/toolkit.ts";
import { buildFilerView, refreshTreeWidget } from "./view.ts";
import {
  createNav,
  createTreeStore,
  recoverPath,
  normalizePath,
  pathLabel,
  walkFind,
} from "./store.ts";

// Never spell `document`/`MutationObserver` as bare globals (they don't
// exist under the no-DOM lib) — reach them off `globalThis` cast to `any`.
const g: any = globalThis;

const FIND_DEBOUNCE_MS = 180;

function findFilerForId(id: string): any {
  for (const win of appWindows("filer") as any[]) {
    if (win._filerCurrentId === id) return win;
  }
  return null;
}

function countLabel(n: number, capped: boolean): string {
  if (n === 0) return "No matches";
  return String(n) + (capped ? "+" : "") + (n === 1 ? " match" : " matches");
}

// Open `path` in Filer. Re-uses an existing window showing the same folder
// (matched by inode id, so renames don't fork into duplicates) — the exact
// contract the classic openFiler had.
export async function openFiler(path = "/"): Promise<any> {
  path = normalizePath(path);
  const start: any = await vfsStat(path).catch(() => null);
  if (!start || start.type !== "folder") {
    if (path !== "/") return openFiler("/");
    return null;
  }

  const existing = findFilerForId(start.id);
  if (existing) {
    if (existing.classList.contains("minimized")) showWindowGroup(existing);
    else activateWindow(existing);
    return existing;
  }

  // `win`/`view` are populated once mountToolkitInstanceWindow resolves
  // below, but createTreeStore's initial populate (and any followById
  // callback registered before then) can fire before that `await` returns —
  // guard every callback that touches them.
  let win: any = null;
  let view: any = null;

  const tree = createTreeStore({ onChange: () => refreshTree() });

  // followById tracks the CURRENT folder's inode; rebound on every
  // navigation that lands on a new id (onNavigate's `changed` flag).
  let unfollow: (() => void) | null = null;
  function bindFollow(id: string): void {
    unfollow?.();
    unfollow = followById(id, {
      onPath: (newPath: string) => {
        if (!win) return;
        win._filerCurrentPath = newPath;
        refresh(newPath, win._filerCurrentId);
      },
      onGone: () => recoverFromGone(),
    });
  }

  const nav = createNav(start.id, start.path, {
    onNavigate: (p: string, id: string, changed: boolean) => {
      if (!win) return; // navigate() called before the window finished mounting
      if (changed) {
        closeFind();
        bindFollow(id);
      }
      refresh(p, id);
    },
  });

  const handle = await mountToolkitInstanceWindow(
    {
      app: "filer",
      instanceKey: start.id,
      title: "Filer",
      label: pathLabel(start.path),
      // Roomier default than the classic 420×320 — the detail/list view is a
      // 4-column table (Name/Kind/Size/Modified) that needs width to breathe,
      // and the sidebar tree eats ~1/3 of it; 420 left only the Name column
      // visible on first open. 640×440 shows the full listing while staying a
      // compact single-pane browser (the sidebar/content split is resizable).
      width: 640,
      height: 440,
      styles: [pathBarSheet, folderSheet, desktopIconSheet, tableSheet],
    },
    (chrome: any) =>
      buildFilerView(chrome, {
        treeRoot: () => tree.root(),
        treeExpanded: () => tree.expanded(),
        onTreeSelect: (p: string) => nav.navigate(p),
        onTreeToggle: (p: string, expand: boolean) => tree.toggle(p, expand),
        initialPath: start.path,
      }),
  );
  // handle.win is strictly typed as `Element` by gui-app.ts; Filer, like
  // stickies' index.ts, hangs ad hoc per-window state off the raw element
  // (`_filerCurrentId` etc — the same pattern the classic index.js used on
  // mountWindow's return). `win`'s `any` declaration above carries through
  // this reassignment.
  win = handle.win;
  view = handle.value;

  win._filerCurrentId = start.id;
  win._filerCurrentPath = start.path;
  win._geomKey = `filer:${start.id}`;

  function refreshTree(): void {
    if (!view) return;
    refreshTreeWidget(view.tree, tree.root(), tree.expanded(), win._filerCurrentPath);
  }

  function closeFind(): void {
    if (!view.findVisible.get()) return;
    view.findVisible.set(false);
    view.findQuery.set("");
  }

  let pathBar: any = null;
  let folderView: any = null;
  let lastFindResults: any[] | null = null;

  async function refresh(path: string, id?: string): Promise<void> {
    path = normalizePath(path);
    const selectedPaths = new Set<string>(win._filerSelectedPaths || []);
    win._filerCurrentPath = path;
    if (id) {
      win._filerCurrentId = id;
      win._geomKey = `filer:${id}`;
    }

    pathBar?.destroy();
    pathBar = createPathBar({
      path,
      onNavigate: (p: string) => nav.navigate(p),
      goBack: nav.goBack,
      goForward: nav.goForward,
      goUp: nav.goUp,
      canGoBack: nav.canGoBack,
      canGoForward: nav.canGoForward,
      canGoUp: nav.canGoUp,
    });
    // pathBarHost/bodyHost are opaque `unknown` handles (Widget.hostEl) —
    // this is the one place they're cast back to a real Element.
    const pbHost: any = view.pathBarHost;
    while (pbHost.firstChild) pbHost.removeChild(pbHost.firstChild);
    pbHost.appendChild(pathBar.el);

    folderView?.destroy();
    const findOpen = view.findVisible.get() && !!view.findQuery.get().trim();
    const findEntries = findOpen ? lastFindResults || [] : null;
    folderView = createFolderView({
      path,
      viewMode: view.viewMode.get(),
      multi: true,
      selection: selectedPaths,
      entries: findEntries,
      onOpen: async (entry: any) => {
        if (entry.type === "folder") return nav.navigate(entry.path);
        openFileEntry(entry);
      },
      onSelectionChange: (paths: any) => {
        win._filerSelectedPaths = paths;
      },
      onListChange: (entries: any[]) => {
        const showingResults = view.findVisible.get() && !!view.findQuery.get().trim();
        const noun = showingResults ? "match" : "item";
        view.statusText.set(
          entries.length + " " + noun + (entries.length === 1 ? "" : noun === "match" ? "es" : "s"),
        );
      },
    });
    const bodyHost: any = view.bodyHost;
    while (bodyHost.firstChild) bodyHost.removeChild(bodyHost.firstChild);
    bodyHost.appendChild(folderView.el);

    view.root.title(pathLabel(path));
    view.findScopeText.set("in " + pathLabel(path));
    const winIcon = path === "/" ? "px-computer" : (await glyphForPath(path)) || "px-folder";
    win.setAttribute("icon", typeof winIcon === "string" ? winIcon : "px-folder");
    await tree.setCurrentPath(path);
    refreshTree();
  }

  // View-mode toggle re-renders the SAME folder-view in place (no full
  // path-bar/folder-view rebuild — matches the classic's cheap `setViewMode`).
  // Read the signal FIRST, unconditionally — `folderView?.setViewMode(x)`
  // short-circuits before evaluating `x` while folderView is still null
  // (true on the effect's first run, before refresh() below creates it),
  // so the signal read would never happen and the effect would never
  // re-track it, silently freezing the toggle forever.
  effect(() => {
    const mode = view.viewMode.get();
    folderView?.setViewMode(mode);
  });

  // Focus + select-all whenever the find bar opens (classic showFn()).
  effect(() => {
    if (view.findVisible.get()) view.findField?.focus();
  });

  // Recursive Find — debounced walk driving the folder-view's entries
  // override + the SearchField's trailing count. store.ts's walkFind is
  // the retired find.js walker, unchanged.
  let findTimer = 0;
  let findToken = 0;
  function runSearchNow(): void {
    if (findTimer) {
      g.clearTimeout(findTimer);
      findTimer = 0;
    }
    const q = view.findQuery.get().trim().toLowerCase();
    const open = view.findVisible.get();
    const token = ++findToken;
    if (!open || !q) {
      lastFindResults = null;
      view.findCountText.set("");
      folderView?.setEntries(null);
      return;
    }
    const root = win._filerCurrentPath;
    const active = () => token === findToken;
    walkFind(
      root,
      q,
      (batch: any[]) => {
        if (!active()) return;
        lastFindResults = batch;
        folderView?.setEntries(batch);
        view.findCountText.set(countLabel(batch.length, false));
      },
      active,
    )
      .then((capped: boolean) => {
        if (!active() || !lastFindResults) return;
        view.findCountText.set(countLabel(lastFindResults.length, capped));
      })
      .catch((err: unknown) => console.error("[filer/find] walk failed:", err));
  }
  effect(() => {
    const q = view.findQuery.get();
    const open = view.findVisible.get();
    if (findTimer) {
      g.clearTimeout(findTimer);
      findTimer = 0;
    }
    if (!open || !q.trim()) {
      findToken++; // invalidate any in-flight walk
      lastFindResults = null;
      view.findCountText.set("");
      folderView?.setEntries(null);
      return;
    }
    findTimer = g.setTimeout(runSearchNow, FIND_DEBOUNCE_MS);
  });
  view.findField?.onEnter(() => runSearchNow());

  await refresh(start.path, start.id);
  bindFollow(start.id);

  // Window key handler — arrow-key grid nav, Enter/Space (open / Quick
  // Look), Ctrl/Cmd+F. Ported from the classic index.js key handler,
  // querying the CURRENT folderView instance instead of a static root.
  win.setKeyHandler((e: any) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === "f" || e.key === "F")) {
      view.findVisible.set(true);
      return true;
    }
    if (isTextInput(e)) return false;
    const root = win.$root;
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const sel = root?.querySelector(".cb-folder-view-tile.is-selected");
      if (sel?._tileOpen) {
        sel._tileOpen();
        return true;
      }
      return false;
    }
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
      const selected = root?.querySelector(".cb-folder-view-tile.is-selected");
      if (!selected) return false;
      const p = selected.dataset.path;
      if (!p) return false;
      vfsStat(p)
        .then((entry: any) => {
          if (entry) openQuickLook(entry);
        })
        .catch(() => {});
      return true;
    }
    const consumed = folderView?.handleArrowKey(e) ?? false;
    if (consumed && isQuickLookOpen()) {
      const sel = root?.querySelector(".cb-folder-view-tile.is-selected");
      const p = sel?.dataset.path;
      if (p)
        vfsStat(p)
          .then((entry: any) => {
            if (entry) openQuickLook(entry);
          })
          .catch(() => {});
    }
    return consumed;
  });

  // When the current folder's inode is removed entirely, walk up to the
  // nearest still-existing ancestor and prune dead ids from history.
  async function recoverFromGone(): Promise<void> {
    const { path: p, history: keep } = await recoverPath(win._filerCurrentPath, nav.historyIds());
    nav.replaceHistory(keep.length ? keep : [win._filerCurrentId]);
    nav.navigate(p, { replace: true });
  }

  // Broad VFS subscription for child updates inside the visible folder —
  // move events on the current folder itself are handled by followById.
  const unsub = vfsSubscribe("/", async (evt: any) => {
    const current = win._filerCurrentPath;
    if (!current || !evt.path) return;
    if (!evt.path.startsWith(current) && !current.startsWith(evt.path)) return;
    if (evt.kind === "move" && evt.id === win._filerCurrentId) return;
    await refresh(current, win._filerCurrentId);
  });

  const obs = new g.MutationObserver(() => {
    if (!g.document.body.contains(win)) {
      unfollow?.();
      unsub();
      tree.destroy();
      obs.disconnect();
    }
  });
  obs.observe(g.document.body, { childList: true, subtree: true });

  showWindowGroup(win);
  activateWindow(win);
  return win;
}

export const moveToTrash = vfsMoveToTrash;

// "Filer.showDesktop()" scripting verb — minimise every visible window.
export async function showDesktop(): Promise<void> {
  const { minimizeWindow } = await import("../../window-actions.js");
  const wins = g.document.querySelectorAll("cb-window:not(.minimized)");
  for (const w of wins) minimizeWindow(w);
}
