// The file picker's browse view, built from the file manager's own parts:
//
// - Left pane: the shared "Locations" tree (shell/file-manager/places-tree.ts, the same
//   expandable toolkit Tree widget Filer uses) — PC / Neighbors / mounted
//   volumes / a persistent Host slot. Selecting a folder navigates there;
//   expanding drills in; the Host slot picks + mounts a host folder;
//   right-click opens the folder's icon menu (Eject, Info, …). It inherits
//   the hierarchy + Host behavior from the shared store automatically. The
//   rail sits in a resizable `SplitView` (persisted width) alongside the
//   right pane — Eric's standing rule: any sidebar/rail is a real
//   `SplitView`, never a fixed-width Box.
// - Top of right pane: the shared hybrid path bar (Back/Forward/Up +
//   breadcrumb/type-a-path frame — see sdk/system/files/path-bar.ts) plus a list/icons/columns
//   view-mode toggle (the toolkit's `Segmented` icons toggle). The view choice
//   persists in localStorage under VIEW_KEY so the user's last pick
//   survives across picker invocations.
// - Listing pane is a shared folder-view component (see shell/file-manager/folder-view.ts)
//   which handles sorting, icons/list toggle, drag, drop, context menus.
//
// The picker (sdk/system/dialog/internal/file-picker.ts) never imports this file: the shell provides
// it at boot through sdk/system/dialog/internal/file-picker-browse.ts. Tree reorganization: this file
// becomes shell/file-manager/file-browse-view.ts (plan § 4.1 (7)).

import { desktopEnvironment } from "../../sdk/system/environment.ts";
import { createFolderView, type FolderViewMode } from "./folder-view.ts";
import { PathBar } from "../../sdk/system/files/path-bar.ts";
import { createTreeStore } from "./places-tree.ts";
import type {
  PickerBrowseOptions,
  PickerBrowseView,
} from "../../sdk/system/dialog/internal/file-picker-browse.ts";
import {
  Box,
  SplitView,
  Toolbar,
  Tree,
  signal,
  accentColor,
  Segmented,
} from "../../sdk/gui/toolkit.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/platform/storage.ts";

const VIEW_KEY = "yore.file-picker.view";

function loadView(): FolderViewMode {
  const v = readLocalStorage(VIEW_KEY);
  return v === "list" || v === "columns" ? v : "icons";
}
function saveView(v: string) {
  writeLocalStorage(VIEW_KEY, v);
}

export function createPickerBrowseView(opts: PickerBrowseOptions): PickerBrowseView {
  // The shell supplies this view after composing its desktop. Retain that
  // owner even when a picker callback closes its dialog before returning.
  const environment = desktopEnvironment();
  let destroyed = false;
  function ownAction(run: () => unknown): void {
    const result = run();
    if (result instanceof Promise) environment.retirement.own(result);
  }
  let currentPath = opts.startPath || "/";
  const viewModeSig = signal(loadView());

  const history: string[] = [currentPath];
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

  function pushHistory(next: string) {
    // Truncate forward stack, then push.
    history.length = cursor + 1;
    history.push(next);
    cursor = history.length - 1;
  }

  function goBack() {
    if (!canGoBack()) return;
    cursor -= 1;
    currentPath = history[cursor];
    showCurrent();
  }
  function goForward() {
    if (!canGoForward()) return;
    cursor += 1;
    currentPath = history[cursor];
    showCurrent();
  }
  function goUp() {
    if (!canGoUp()) return;
    const i = currentPath.lastIndexOf("/");
    const next = i <= 0 ? "/" : currentPath.slice(0, i);
    navigateTo(next); // navigateTo handles history push + view.navigate
  }

  function navigateTo(nextPath: string) {
    const next = nextPath || "/";
    if (next === currentPath) return;
    currentPath = next;
    pushHistory(next);
    showCurrent();
  }

  // Shared by navigateTo and Back/Forward (which move the cursor within the
  // existing stack instead of pushing).
  function showCurrent() {
    if (destroyed) return;
    opts.onNavigate(currentPath);
    ownAction(() => treeStore.setCurrentPath(currentPath));
    syncTree();
    pathBar.setPath(currentPath);
    view.navigate(currentPath);
  }

  // Places rail = the shared "Locations" tree (same store Filer drives).
  // navigateTo is hoisted; the store's async rebuild fires onChange after
  // this synchronous setup, so `tree` is always assigned by then.
  const treeStore = createTreeStore({
    onChange: () => {
      syncTree();
    },
  });
  const tree = new Tree()
    .grow()
    .minH(0)
    .value(currentPath)
    .onSelect((id) => {
      ownAction(async () => {
        // Normal nodes resolve to themselves; the Host slot picks + mounts a
        // host folder and resolves to the new mount path.
        const dest = await treeStore.activate(id);
        if (!destroyed && dest) navigateTo(dest);
      });
    })
    .onToggle((id, expanded) => {
      ownAction(() => treeStore.toggle(id, expanded));
    })
    .onContext((d) => {
      if (d.kind !== "root" && d.id) {
        const id = d.id;
        ownAction(() =>
          treeStore.openNodeMenu(d.x, d.y, id, (p) => {
            if (!destroyed) navigateTo(p);
          }),
        );
      }
    });

  function syncTree() {
    if (destroyed) return;
    tree
      .nodes(treeStore.roots())
      .expanded([...treeStore.expanded()])
      .value(currentPath);
  }

  // The sidebar carries its own default 168px basis (a SplitView with no
  // persisted width and no defaultPx falls back to whatever the pane
  // widget itself declares — same recipe as Filer's own places rail).
  const sidebarBox = new Box()
    .flexCol()
    .flex("0 0 168px")
    .minH(0)
    .background(accentColor(0.03))
    .clip()
    .child(tree);

  const paneBox = new Box().flexCol().growAuto().minW(0).minH(0);

  // Match Filer's hierarchy: one toolbar spans the whole browser, with the
  // places rail and folder contents below it.
  const toolbar = new Toolbar().items("stretch");

  // Nav buttons + breadcrumb/type-a-path hybrid (shared with Filer). The
  // view owns history, so we hand the bar our go*/canGo* + navigateTo.
  const pathBar = new PathBar({
    path: currentPath,
    variant: "toolbar",
    onNavigate: navigateTo,
    goBack,
    goForward,
    goUp,
    canGoBack,
    canGoForward,
    canGoUp,
  });
  toolbar.child(pathBar);

  const viewToggle = new Segmented<FolderViewMode>(
    [
      { value: "list", icon: "bulletlist", label: "List view" },
      { value: "icons", icon: "grid-2x2", label: "Icon view" },
      { value: "columns", icon: "view-columns", label: "Column view" },
    ],
    { variant: "icons" },
  )
    .bindValue(viewModeSig)
    .onChange((value) => {
      viewModeSig.set(value);
    })
    .onChange((v) => {
      saveView(v);
      view.setViewMode(v);
    });
  toolbar.child(viewToggle.w(84));

  const view = createFolderView({
    path: currentPath,
    viewMode: viewModeSig.get(),
    multi: opts.multi,
    selectableTypes: opts.selectableTypes ? [...opts.selectableTypes] : null,
    acceptFolders: opts.acceptFolders,
    fileAccept: opts.fileAccept,
    onOpen: (entry: { type: string; path: string }) => {
      if (entry.type === "folder") {
        navigateTo(entry.path);
        return;
      }
      opts.onOpenFile(entry);
    },
    onSelectionChange: (paths: Set<string>) => {
      opts.onSelectionChange(paths);
    },
  });

  const viewHost = new Box().flexCol().growAuto().minH(0);
  view.mountInto(viewHost);
  paneBox.child(viewHost);

  // Places rail | listing pane — a real resizable SplitView (persisted
  // width, per Eric's standing rule: any sidebar/rail is a SplitView, never
  // a fixed-width Box), replacing the picker's old plain flex row.
  const split = new SplitView(sidebarBox, paneBox, {
    persistKey: "file-picker.sidebar.w",
    min: 120,
    max: 320,
  }).growAuto();
  const root = new Box().flexCol().growAuto().minW(0).minH(0).child(toolbar).child(split);

  // Initial paint. (Nav buttons + crumbs paint themselves in PathBar;
  // the places tree paints from its store's async rebuild via syncTree.)
  syncTree();
  ownAction(() => treeStore.setCurrentPath(currentPath));

  return {
    root,
    setSelection: (paths) => {
      view.setSelection(paths);
    },
    entryType: (path) => view.getEntry(path)?.type,
    browsedFolder: () => view.browsedFolder(),
    handleArrowKey: (key) => view.handleArrowKey(key),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      view.destroy();
      treeStore.destroy();
    },
  };
}
