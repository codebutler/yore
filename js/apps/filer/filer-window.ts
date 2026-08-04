// filer-window.ts — Filer's window-orchestration seam, now DOM-free per
// #627/#807: mounting via mountToolkitInstanceWindow (instanceKey = folder
// inode id, reuse-by-content across windows exactly like the classic
// openFiler), adopting the shared js/path-bar.ts and js/folder-view.ts
// elements into the view's host boxes, followById/vfsSubscribe wiring, the
// window key handler (arrow nav / Enter / Space / Quick Look / Ctrl-F), and
// the recursive Find walk driving the toolkit SearchField. view.ts builds
// the reactive chrome; this file is the only place that creates/destroys
// the adopted DOM-owning children — but every DOM touch now goes through
// sdk/platform's opaque-host seams (`appendHostChild`/`clearHostChildren`/
// `setOpaqueWindowKeyHandler`/`onHostDisconnected`) or a window-manager seam
// that already accepts `unknown` (`isWindowMinimized`/`activateWindow`/
// `showWindowGroup`/`minimizeWindow`) — this file never names a DOM type,
// reads `.el`/`.raw`, or calls `wrapUnknown` itself. Checked with the
// no-DOM lib by tsconfig.nodom.json.
//
// Adopted into this window's shadow root (mountToolkitInstanceWindow's
// `styles` passthrough — see js/gui-app.ts). iconTileSheet() styles the tile
// grid's marquee + inline-rename input (js/icon-tile.js — shell-migration
// epic #420 desktop phase D2 split css/yore-desktop-icon.css into a
// desktop-only half (sdk/gui/desktop.ts) and this shared tile half; this
// window never painted desktop-icon chrome from that file — folder-view.js's
// grid tiles use their own `.yore-folder-view-*` classes — so dropping the
// desktop-only half here changes nothing); folderViewSheet() (js/folder-view.js
// — picker-family PR-A2) styles that module's own `.yore-folder-view-*` DOM
// (the flex container, list-mode chrome, icon-mode tile content), replacing
// the retired `css/yore-folder-view.css`. folder-view.js's list mode embeds a
// raw <yore-table>; its rules (js/app-styles.js's `cbTableSheet()`) are a base
// sheet adopted into every app root, so no per-window adoption is needed for
// it. js/path-bar.js needs no adopted sheet at all — it renders itself as
// sdk/gui toolkit widgets (picker-family PR-A3, which retired
// css/yore-path-bar.css); only folder-view/icon-tile (the remaining classic
// shared components this window hosts) are adopted here.

import { mountToolkitInstanceWindow } from "../../gui-app.ts";
import { appWindows } from "../../app-registry.ts";
import {
  subscribe as vfsSubscribe,
  stat as vfsStat,
  moveToTrash as vfsMoveToTrash,
} from "../../vfs/index.ts";
import { activateWindow, listWindows } from "../../window-manager/index.ts";
import { isWindowMinimized } from "../../window-manager/window-el.ts";
import { showWindowGroup } from "../../window-actions.ts";
import { openEntry as openFileEntry } from "../../file-opener.ts";
import { followById } from "../../follow-by-id.ts";
import { openQuickLook, closeQuickLook, isQuickLookOpen } from "../../quick-look.ts";
import { glyphForPath } from "../../icon-glyph.ts";
import { createFolderView, folderViewSheet } from "../../folder-view.ts";
import { createPathBar } from "../../path-bar.ts";
import { iconTileSheet } from "../../icon-tile.ts";
import { effect } from "../../../sdk/gui/toolkit.ts";
import {
  appendHostChild,
  clearHostChildren,
  onHostDisconnected,
  setOpaqueWindowKeyHandler,
} from "../../../sdk/platform/dom.ts";
import { buildFilerView, refreshTreeWidget } from "./view.ts";
import {
  createNav,
  createTreeStore,
  recoverPath,
  normalizePath,
  pathLabel,
  walkFind,
} from "./store.ts";

const FIND_DEBOUNCE_MS = 180;

// Minimal, DOM-lib-independent view of the members this DOM-free driver
// touches DIRECTLY on a yore-window element (same posture as stickies/page/
// paint/sheet's WinHandle) — window lifecycle (activate/show/minimized-check/
// key handler) goes through the opaque-`unknown`-accepting window-manager/
// window-actions/platform seams instead, so this is just the handful of
// Filer-specific expando reads/writes.
interface FilerWin {
  _filerCurrentId?: string | null;
  _filerCurrentPath?: string | null;
  _filerSelectedPaths?: Set<string>;
  _geomKey?: string | null;
  setAttribute(name: string, value: string): void;
}

// A recursive-Find/folder-listing row's structural slice (payload typing
// across Filer/VFS is a separate burn-down). The index signature matches
// js/file-opener.ts's `OpenableEntry` (entries carry many more loosely-typed
// fields than this driver reads) so `openEntryTile` can hand one straight to
// `openFileEntry` without a cast.
interface FilerEntry {
  type?: string;
  path: string;
  [key: string]: unknown;
}

// js/path-bar.ts's createPathBar() return shape, narrowed to what this
// driver touches. `el` is path-bar's own documented "one deliberate `.el`
// boundary" (a raw element handed to a DOM-owning host) — treated here as
// an opaque `unknown` and passed straight to `appendHostChild`, never read
// as a DOM type.
interface PathBarHandle {
  el: unknown;
  destroy(): void;
}

// js/folder-view.ts's createFolderView() return shape, narrowed likewise.
// `handleArrowKey`'s real parameter is typed `KeyboardEvent` there, but it
// only ever reads `metaKey`/`ctrlKey`/`altKey`/`shiftKey`/`key` off it
// (js/icon-tile.ts's `arrowKeyTileNav`) — this driver builds that plain
// shape from a `KeySample` instead of holding a real event.
interface FolderViewHandle {
  el: unknown;
  setViewMode(mode: string): void;
  setEntries(entries: unknown[] | null): void;
  getSelection(): Set<string>;
  handleArrowKey(e: {
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    key: string;
  }): boolean;
  destroy(): void;
}

function findFilerForId(id: string): unknown | null {
  for (const win of appWindows("filer") as unknown as FilerWin[]) {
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
    if (isWindowMinimized(existing)) showWindowGroup(existing);
    else activateWindow(existing);
    return existing;
  }

  // `win`/`view` are populated once mountToolkitInstanceWindow resolves
  // below, but createTreeStore's initial populate (and any followById
  // callback registered before then) can fire before that `await` returns —
  // guard every callback that touches them. `win` is an opaque window
  // handle throughout (never typed as a DOM element); expando reads/writes
  // go through the local `FilerWin` cast at the point of use.
  let win: unknown = null;
  let view: ReturnType<typeof buildFilerView> | null = null;

  const tree = createTreeStore({ onChange: () => refreshTree() });

  // followById tracks the CURRENT folder's inode; rebound on every
  // navigation that lands on a new id (onNavigate's `changed` flag).
  let unfollow: (() => void) | null = null;
  function bindFollow(id: string): void {
    unfollow?.();
    unfollow = followById(id, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        if (!win) return;
        const w = win as FilerWin;
        w._filerCurrentPath = newPath;
        refresh(newPath, w._filerCurrentId ?? undefined);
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
      styles: [folderViewSheet(), iconTileSheet()],
    },
    (chrome) =>
      buildFilerView(chrome, {
        treeRoots: () => tree.roots(),
        treeExpanded: () => tree.expanded(),
        onTreeSelect: async (id: string) => {
          // Normal nodes resolve to themselves; the Host slot runs the folder
          // picker and resolves to the new mount path.
          const dest = await tree.activate(id);
          if (dest) nav.navigate(dest);
        },
        onTreeToggle: (p: string, expand: boolean) => tree.toggle(p, expand),
        onTreeContext: (id: string, x: number, y: number) =>
          void tree.openNodeMenu(x, y, id, (p) => nav.navigate(p)),
        initialPath: startPath,
      }),
  );
  // Filer, like stickies' index.ts, hangs ad hoc per-window state off the
  // raw window handle through the local FilerWin cast — never through the
  // globals.d.ts HTMLElement augmentation (unreachable under the no-DOM lib).
  win = handle.win;
  view = handle.value;

  const w0 = win as FilerWin;
  w0._filerCurrentId = startId;
  w0._filerCurrentPath = startPath;
  w0._geomKey = `filer:${start.id}`;

  function refreshTree(): void {
    if (!view) return;
    refreshTreeWidget(
      view.tree,
      tree.roots(),
      tree.expanded(),
      (win as FilerWin)._filerCurrentPath ?? "",
    );
  }

  function closeFind(): void {
    if (!view!.findVisible.get()) return;
    view!.findVisible.set(false);
    view!.findQuery.set("");
  }

  let pathBar: PathBarHandle | null = null;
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
    openFileEntry(entry);
  }

  function selectedPath(): string | undefined {
    const sel = folderView?.getSelection();
    return sel && sel.size ? [...sel][0] : undefined;
  }
  function selectedEntry(): FilerEntry | undefined {
    const p = selectedPath();
    return p ? lastEntries.find((e) => e.path === p) : undefined;
  }

  async function refresh(path: string, id?: string): Promise<void> {
    path = normalizePath(path);
    const w = win as FilerWin;
    const v = view!;
    const selectedPaths = new Set<string>(w._filerSelectedPaths || []);
    w._filerCurrentPath = path;
    if (id) {
      w._filerCurrentId = id;
      w._geomKey = `filer:${id}`;
    }

    pathBar?.destroy();
    // createPathBar is async (lazy-loads sdk/gui toolkit widgets) — see
    // js/path-bar.js's header comment; refresh() is already async.
    pathBar = (await createPathBar({
      path,
      onNavigate: (p: string) => nav.navigate(p),
      goBack: nav.goBack,
      goForward: nav.goForward,
      goUp: nav.goUp,
      canGoBack: nav.canGoBack,
      canGoForward: nav.canGoForward,
      canGoUp: nav.canGoUp,
    })) as unknown as PathBarHandle;
    // pathBarHost/bodyHost are opaque `unknown` handles (Widget.hostEl) —
    // appendHostChild is the platform seam that moves a foreign module's own
    // element (path-bar's/folder-view's `.el`) into one without either side
    // ever being read as a DOM type in this file.
    clearHostChildren(v.pathBarHost);
    appendHostChild(v.pathBarHost, pathBar.el);

    folderView?.destroy();
    const findOpen = v.findVisible.get() && !!v.findQuery.get().trim();
    const findEntries = findOpen ? lastFindResults || [] : null;
    folderView = createFolderView({
      path,
      viewMode: v.viewMode.get(),
      multi: true,
      selection: selectedPaths,
      entries: findEntries,
      onOpen: openEntryTile,
      onSelectionChange: (paths: Set<string>) => {
        w._filerSelectedPaths = paths;
      },
      onListChange: (entries: unknown[]) => {
        lastEntries = entries as FilerEntry[];
        const showingResults = v.findVisible.get() && !!v.findQuery.get().trim();
        const noun = showingResults ? "match" : "item";
        v.statusText.set(
          entries.length + " " + noun + (entries.length === 1 ? "" : noun === "match" ? "es" : "s"),
        );
      },
    }) as unknown as FolderViewHandle;
    clearHostChildren(v.bodyHost);
    appendHostChild(v.bodyHost, folderView.el);

    v.root.title(pathLabel(path));
    v.findScopeText.set("in " + pathLabel(path));
    const winIcon = path === "/" ? "px-computer" : (await glyphForPath(path)) || "px-folder";
    w.setAttribute("icon", typeof winIcon === "string" ? winIcon : "px-folder");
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
    const root = (win as FilerWin)._filerCurrentPath ?? "";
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
  // Look), Ctrl/Cmd+F. `KeySample`-based (sdk/platform/dom.ts), replacing
  // the classic index.js key handler's raw KeyboardEvent + DOM query: the
  // selected entry now comes from `folderView.getSelection()` +
  // `lastEntries` instead of `.yore-folder-view-tile.is-selected`.
  setOpaqueWindowKeyHandler(win, (k) => {
    if ((k.meta || k.ctrl) && !k.shift && !k.alt && (k.key === "f" || k.key === "F")) {
      view!.findVisible.set(true);
      return true;
    }
    if (k.inText) return false;
    if (k.key === "Enter" && !k.meta && !k.ctrl && !k.alt && !k.shift) {
      const entry = selectedEntry();
      if (entry) {
        void openEntryTile(entry);
        return true;
      }
      return false;
    }
    if ((k.key === " " || k.code === "Space") && !k.meta && !k.ctrl && !k.alt && !k.shift) {
      if (isQuickLookOpen()) {
        closeQuickLook();
        return true;
      }
      const p = selectedPath();
      if (!p) return false;
      vfsStat(p)
        .then((entry) => {
          if (entry) openQuickLook(entry);
        })
        .catch(() => {});
      return true;
    }
    const consumed =
      folderView?.handleArrowKey({
        metaKey: k.meta,
        ctrlKey: k.ctrl,
        altKey: k.alt,
        shiftKey: k.shift,
        key: k.key,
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
    return consumed;
  });

  // When the current folder's inode is removed entirely, walk up to the
  // nearest still-existing ancestor and prune dead ids from history.
  async function recoverFromGone(): Promise<void> {
    const w = win as FilerWin;
    const { path: p, history: keep } = await recoverPath(
      w._filerCurrentPath ?? "",
      nav.historyIds(),
    );
    nav.replaceHistory(keep.length ? keep : [w._filerCurrentId!]);
    nav.navigate(p, { replace: true });
  }

  // Broad VFS subscription for child updates inside the visible folder —
  // move events on the current folder itself are handled by followById.
  const unsub = vfsSubscribe("/", async (evt: { path?: string; kind?: string; id?: string }) => {
    const w = win as FilerWin;
    const current = w._filerCurrentPath;
    if (!current || !evt.path) return;
    if (!evt.path.startsWith(current) && !current.startsWith(evt.path)) return;
    if (evt.kind === "move" && evt.id === w._filerCurrentId) return;
    await refresh(current, w._filerCurrentId ?? undefined);
  });

  onHostDisconnected(win, () => {
    unfollow?.();
    unsub();
    tree.destroy();
  });

  showWindowGroup(win);
  activateWindow(win);
  return win;
}

export const moveToTrash = vfsMoveToTrash;

// "Filer.showDesktop()" scripting verb — minimise every visible window.
export async function showDesktop(): Promise<void> {
  const { minimizeWindow } = await import("../../window-actions.ts");
  for (const w of listWindows()) {
    if (!isWindowMinimized(w)) minimizeWindow(w);
  }
}
