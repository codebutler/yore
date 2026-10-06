// filer-window.ts — Filer's window-orchestration seam, now DOM-free per
// #627/#807: mounting via mountToolkitInstanceWindow (instanceKey = folder
// inode id, reuse-by-content across windows exactly like the classic
// openFiler), adopting the shared shell/file-manager/path-bar.ts and shell/file-manager/folder-view.ts
// elements into the view's host boxes, followById/vfsWatch wiring, the
// window key handler (arrow nav / Enter / Space / Quick Look / Ctrl-F), and
// the recursive Find walk driving the toolkit SearchField. view.ts builds
// the reactive chrome; this file is the only place that creates/destroys
// the adopted DOM-owning children — but every DOM touch now goes through the
// `Host` handle's own methods (`.clear`) or the semantic Window's typed
// operations. Window-manager operations handle cross-window policy
// (`showWindowGroup`/`minimizeAllWindows`) —
// this file never names a DOM type, reads `.el`/`.raw`, or calls
// `wrapUnknown` itself. Checked with the no-DOM lib by tsconfig.nodom.json.
//
// Folder View and Path Bar are semantic toolkit trees, so this window needs
// no component-specific adopted stylesheet.

import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import {
  watch as vfsWatch,
  stat as vfsStat,
  moveToTrash as vfsMoveToTrash,
} from "../../sdk/system/files.ts";
import { showWindowGroup, minimizeAllWindows } from "../../sdk/system/windows.ts";
import { openEntry as openFileEntry } from "../../sdk/system/files/internal/file-opener.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import {
  openQuickLook,
  closeQuickLook,
  isQuickLookOpen,
} from "../../shell/file-manager/quick-look.ts";
import { glyphForPath } from "../../sdk/system/icons.ts";
import { createFolderView } from "../../shell/file-manager/folder-view.ts";
import type { FolderViewHandle } from "../../shell/file-manager/folder-view.ts";
import { PathBar } from "../../shell/file-manager/path-bar.ts";
import { effect, type Window } from "../../sdk/gui/toolkit.ts";
import { buildFilerView, refreshTreeWidget } from "./view.ts";
import { clearFilerWindowState, filerWindowState, type FilerWindowState } from "./window-state.ts";
import {
  createNav,
  createTreeStore,
  recoverPath,
  normalizePath,
  pathLabel,
  walkFind,
} from "./store.ts";

const FIND_DEBOUNCE_MS = 180;

// A recursive-Find/folder-listing row's structural slice (payload typing
// across Filer/VFS is a separate burn-down). The index signature matches
// sdk/system/files/internal/file-opener.ts's `OpenableEntry` (entries carry many more loosely-typed
// fields than this driver reads) so `openEntryTile` can hand one straight to
// `openFileEntry` without a cast.
interface FilerEntry {
  type?: string;
  path: string;
  [key: string]: unknown;
}

// PathBar is a Widget and composes directly into the view. FolderView remains
// the separate DOM-owned listing boundary.

function findFilerForId(id: string): Window | null {
  for (const win of getAllInstanceWindows("filer")) {
    if (filerWindowState(win).currentId === id) return win;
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
export async function openFiler(path = "/"): Promise<unknown> {
  path = normalizePath(path);
  const start = await vfsStat(path).catch(() => null);
  if (!start || start.type !== "folder" || start.id == null || start.path == null) {
    if (path !== "/") return openFiler("/");
    return null;
  }
  // Narrowed non-null aliases — a real folder record always carries both.
  const startId: string = start.id;
  const startPath: string = start.path;

  const existing = findFilerForId(startId);
  if (existing) {
    if (existing.isMinimized()) showWindowGroup(existing);
    else existing.activate();
    return existing;
  }

  // `win`/`view` are populated once mountToolkitInstanceWindow resolves
  // below, but createTreeStore's initial populate (and any followById
  // callback registered before then) can fire before that `await` returns —
  // guard every callback that touches them. `win` is the semantic Window
  // throughout (never a DOM element or native frame).
  let win: Window | null = null;
  let state: FilerWindowState | null = null;
  let view: ReturnType<typeof buildFilerView> | null = null;

  const tree = createTreeStore({ onChange: () => refreshTree(), parent: () => win });

  // followById tracks the CURRENT folder's inode; rebound on every
  // navigation that lands on a new id (onNavigate's `changed` flag).
  let unfollow: (() => void) | null = null;
  function bindFollow(id: string): void {
    unfollow?.();
    unfollow = followById(browserVfs, id, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        if (!win) return;
        const filer = state!;
        filer.currentPath = newPath;
        refresh(newPath, filer.currentId ?? undefined);
      },
      onGone: () => recoverFromGone(),
    });
  }

  const nav = createNav(startId, startPath, {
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
      instanceKey: startId,
      title: "Filer",
      label: pathLabel(startPath),
      // Roomier default than the classic 420×320 — the detail/list view is a
      // 4-column table (Name/Kind/Size/Modified) that needs width to breathe,
      // and the sidebar tree eats ~1/3 of it; 420 left only the Name column
      // visible on first open. 640×440 shows the full listing while staying a
      // compact single-pane browser (the sidebar/content split is resizable).
      width: 640,
      height: 440,
    },
    (window) =>
      buildFilerView(window, {
        treeRoots: () => tree.roots(),
        treeExpanded: () => tree.expanded(),
        onTreeSelect: async (id: string) => {
          // Normal nodes resolve to themselves; the Host slot runs the folder
          // picker and resolves to the new mount path.
          const dest = await tree.activate(id);
          if (dest && live()) nav.navigate(dest);
        },
        onTreeToggle: (p: string, expand: boolean) => tree.toggle(p, expand),
        onTreeContext: (id: string, x: number, y: number) =>
          void tree.openNodeMenu(x, y, id, (p) => nav.navigate(p)),
        initialPath: startPath,
      }),
  );
  win = handle.win;
  state = filerWindowState(win);
  view = handle.value;

  state.currentId = startId;
  state.currentPath = startPath;
  handle.win.setGeometryPersistenceKey(`filer:${start.id}`);

  function refreshTree(): void {
    if (!view) return;
    refreshTreeWidget(view.tree, tree.roots(), tree.expanded(), state?.currentPath ?? "");
  }

  function closeFind(): void {
    if (!view!.findVisible.get()) return;
    view!.findVisible.set(false);
    view!.findQuery.set("");
  }

  let pathBar: PathBar | null = null;
  let folderView: FolderViewHandle | null = null;
  let lastFindResults: FilerEntry[] | null = null;
  // Last-rendered listing (icon/list body OR find results) — the DOM-free
  // "which entry is this tile" lookup for the Enter/Space key handler
  // (replaces the classic `.yore-folder-view-tile.is-selected` DOM query).
  let lastEntries: FilerEntry[] = [];

  // Open a folder-view entry — navigate into a folder, else hand off to the
  // real file opener. Used both as folder-view's `onOpen` (double-click/tap)
  // and directly by the Enter key handler below (replacing the classic
  // `tile._tileOpen()` DOM expando call).
  async function openEntryTile(entry: FilerEntry): Promise<void> {
    if (entry.type === "folder") return nav.navigate(entry.path);
    // Pass this folder window so the "Open With" chooser and any can't-open
    // notice sheet onto it instead of blocking the desktop.
    openFileEntry(entry, win);
  }

  function selectedPath(): string | undefined {
    const sel = folderView?.getSelection();
    return sel && sel.size ? [...sel][0] : undefined;
  }
  function selectedEntry(): FilerEntry | undefined {
    const p = selectedPath();
    if (!p) return undefined;
    // Column mode selects below the current folder, outside lastEntries.
    return (
      (folderView?.getEntry(p) as FilerEntry | undefined) ?? lastEntries.find((e) => e.path === p)
    );
  }

  // refresh() is async and reachable from the VFS subscription, tree clicks
  // and navigation — any of which can resolve after the window was closed
  // or killed. Every widget touch past an await checks this first; a
  // disposed widget throws ("widget N is disposed") otherwise.
  const live = () => handle.win.lifecycle === "mounted";

  async function refresh(path: string, id?: string): Promise<void> {
    if (!live()) return;
    path = normalizePath(path);
    const v = view!;
    const filer = state!;
    const selectedPaths = new Set<string>(filer.selectedPaths);
    filer.currentPath = path;
    if (id) {
      filer.currentId = id;
      handle.win.setGeometryPersistenceKey(`filer:${id}`);
    }

    pathBar?.dispose();
    pathBar = new PathBar({
      path,
      onNavigate: (p: string) => nav.navigate(p),
      goBack: nav.goBack,
      goForward: nav.goForward,
      goUp: nav.goUp,
      canGoBack: nav.canGoBack,
      canGoForward: nav.canGoForward,
      canGoUp: nav.canGoUp,
    });
    v.pathBarBox.replaceChildren([pathBar]);

    // Same folder (a VFS change inside it): re-list in place, which keeps a
    // column view's drill and scroll offsets. A new folder rebuilds.
    if (folderView && folderView.currentPath() === path) {
      folderView.refresh();
    } else {
      // Opening a folder from the list keeps the keys in the list.
      const focusList = folderView?.listHasFocus() ?? false;
      folderView?.destroy();
      const findOpen = v.findVisible.get() && !!v.findQuery.get().trim();
      const findEntries = findOpen ? lastFindResults || [] : null;
      folderView = createFolderView({
        path,
        parent: win,
        viewMode: v.viewMode.get(),
        multi: true,
        focusList,
        selection: selectedPaths,
        entries: findEntries,
        onOpen: openEntryTile,
        onSelectionChange: (paths: Set<string>) => {
          filer.selectedPaths = paths;
        },
        onListChange: (entries: unknown[]) => {
          lastEntries = entries as FilerEntry[];
          const showingResults = v.findVisible.get() && !!v.findQuery.get().trim();
          const noun = showingResults ? "match" : "item";
          v.statusText.set(
            entries.length +
              " " +
              noun +
              (entries.length === 1 ? "" : noun === "match" ? "es" : "s"),
          );
        },
      });
      v.bodyHost.clearChildren();
      folderView.mountInto(v.bodyHost);
    }

    v.root.title(pathLabel(path));
    v.findScopeText.set("in " + pathLabel(path));
    const winIcon = path === "/" ? "px-computer" : (await glyphForPath(path)) || "px-folder";
    if (!live()) return;
    win!.setIcon(typeof winIcon === "string" ? winIcon : "px-folder");
    await tree.setCurrentPath(path);
    if (!live()) return;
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
    const mode = view!.viewMode.get();
    folderView?.setViewMode(mode);
  });

  // Focus + select-all whenever the find bar opens (classic showFn()).
  effect(() => {
    if (view!.findVisible.get()) view!.findField?.focus();
  });

  // Recursive Find — debounced walk driving the folder-view's entries
  // override + the SearchField's trailing count. store.ts's walkFind is
  // the retired find.js walker, unchanged.
  let findTimer: ReturnType<typeof setTimeout> | 0 = 0;
  let findToken = 0;
  function runSearchNow(): void {
    if (findTimer) {
      clearTimeout(findTimer);
      findTimer = 0;
    }
    const v = view!;
    const q = v.findQuery.get().trim().toLowerCase();
    const open = v.findVisible.get();
    const token = ++findToken;
    if (!open || !q) {
      lastFindResults = null;
      v.findCountText.set("");
      folderView?.setEntries(null);
      return;
    }
    const root = state?.currentPath ?? "";
    const active = () => token === findToken;
    walkFind(
      root,
      q,
      (batch) => {
        if (!active()) return;
        lastFindResults = batch as FilerEntry[];
        folderView?.setEntries(batch);
        v.findCountText.set(countLabel(batch.length, false));
      },
      active,
    )
      .then((capped: boolean) => {
        if (!active() || !lastFindResults) return;
        v.findCountText.set(countLabel(lastFindResults.length, capped));
      })
      .catch((err: unknown) => console.error("[filer/find] walk failed:", err));
  }
  effect(() => {
    const v = view!;
    const q = v.findQuery.get();
    const open = v.findVisible.get();
    if (findTimer) {
      clearTimeout(findTimer);
      findTimer = 0;
    }
    if (!open || !q.trim()) {
      findToken++; // invalidate any in-flight walk
      lastFindResults = null;
      v.findCountText.set("");
      folderView?.setEntries(null);
      return;
    }
    findTimer = setTimeout(runSearchNow, FIND_DEBOUNCE_MS);
  });
  view.findField?.onEnter(() => runSearchNow());

  await refresh(start.path, start.id);
  bindFollow(start.id);

  // Window key handler — arrow-key grid nav, Enter/Space (open / Quick
  // Look), Ctrl/Cmd+F. The semantic window key sample replaces
  // the classic index.js key handler's raw KeyboardEvent + DOM query: the
  // selected entry now comes from `folderView.getSelection()` +
  // `lastEntries` instead of `.yore-folder-view-tile.is-selected`.
  win.onKey((key) => {
    if ((key.meta || key.ctrl) && !key.shift && !key.alt && (key.key === "f" || key.key === "F")) {
      view!.findVisible.set(true);
      key.consume();
      return;
    }
    if (key.inText) return;
    if (key.key === "Enter" && !key.meta && !key.ctrl && !key.alt && !key.shift) {
      const entry = selectedEntry();
      if (entry) {
        void openEntryTile(entry);
        key.consume();
        return;
      }
      return;
    }
    if (key.key === " " && !key.meta && !key.ctrl && !key.alt && !key.shift) {
      if (isQuickLookOpen()) {
        closeQuickLook();
        key.consume();
        return;
      }
      const p = selectedPath();
      if (!p) return;
      vfsStat(p)
        .then((entry) => {
          if (entry) openQuickLook(entry);
        })
        .catch(() => {});
      key.consume();
      return;
    }
    const consumed =
      folderView?.handleArrowKey({
        metaKey: key.meta,
        ctrlKey: key.ctrl,
        altKey: key.alt,
        shiftKey: key.shift,
        key: key.key,
      }) ?? false;
    if (consumed && isQuickLookOpen()) {
      const p = selectedPath();
      if (p)
        vfsStat(p)
          .then((entry) => {
            if (entry) openQuickLook(entry);
          })
          .catch(() => {});
    }
    if (consumed) key.consume();
  });

  // When the current folder's inode is removed entirely, walk up to the
  // nearest still-existing ancestor and prune dead ids from history.
  async function recoverFromGone(): Promise<void> {
    const filer = state!;
    const { path: p, history: keep } = await recoverPath(filer.currentPath ?? "", nav.historyIds());
    if (!live()) return;
    nav.replaceHistory(keep.length ? keep : [filer.currentId!]);
    nav.navigate(p, { replace: true });
  }

  // Broad VFS subscription for child updates inside the visible folder —
  // move events on the current folder itself are handled by followById.
  const folderWatch = vfsWatch("/", async (evt) => {
    if (!live()) return;
    const filer = state!;
    const current = filer.currentPath;
    if (!current || !evt.path) return;
    if (!evt.path.startsWith(current) && !current.startsWith(evt.path)) return;
    if (evt.kind === "move" && evt.id === filer.currentId) return;
    await refresh(current, filer.currentId ?? undefined);
  });

  win.own(() => {
    unfollow?.();
    folderWatch.cancel();
    tree.destroy();
    clearFilerWindowState(win!);
  });

  showWindowGroup(win);
  win.activate();
  return win;
}

export const moveToTrash = vfsMoveToTrash;

// "Filer.showDesktop()" scripting verb — minimise every visible window.
export async function showDesktop(): Promise<void> {
  minimizeAllWindows();
}

import * as browserVfs from "../../sdk/system/files.ts";
