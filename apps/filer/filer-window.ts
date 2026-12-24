import { mountedEnvironmentOf, type UiEnvironment } from "../../sdk/gui/environment.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
// Filer window: folder tabs with independent history inside a docked workspace.

import * as browserVfs from "../../sdk/system/files.ts";
import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import {
  folder,
  watch as vfsWatch,
  stat as vfsStat,
  moveToTrash as vfsMoveToTrash,
} from "../../sdk/system/files.ts";
import {
  showWindowGroup,
  minimizeAllWindows,
  closeWindow,
  windowWorkArea,
} from "../../sdk/system/windows.ts";
import { openEntry as openFileEntry } from "../../sdk/system/files/opener.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import {
  openQuickLook,
  closeQuickLook,
  isQuickLookOpen,
  openingFromElsewhere,
} from "../../shell/file-manager/quick-look.ts";
import {
  glyphForEntry,
  glyphForPath,
  upgradeGlyphSpecWhenDetected,
  type GlyphSpec,
} from "../../sdk/system/icons.ts";
import { createFolderView, type FolderViewHandle } from "../../shell/file-manager/folder-view.ts";
import { fileContents } from "../../sdk/system/files/contents.ts";
import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import { errorText } from "../../sdk/std/errors.ts";
import { PathField } from "../../sdk/system/files/path-field.ts";
import { Box, Icon, Image, Text, effect, type Window } from "../../sdk/gui/toolkit.ts";
import { signal, untrack, type Signal } from "../../sdk/std/signal.ts";
import {
  buildFilerView,
  refreshTreeWidget,
  type FilerViewHandle,
  type FilerDocumentTab,
} from "./view.ts";
import type { DocumentTearOffRequest } from "../../sdk/gui/document-layout.ts";
import { clearFilerWindowState, filerWindowState } from "./window-state.ts";
import { richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";
import { richTextDocumentExcerpt } from "../../sdk/gui/rich-text-preview.ts";
import {
  connectServer,
  connectsServers,
  createNav,
  createTreeStore,
  recoverPath,
  itemCount,
  normalizePath,
  parentOf,
  pathLabel,
  shownPath,
  walkFind,
  findRows,
  findStatus,
  FIND_MAX_RESULTS,
  insideMatches,
  insideNote,
  joinMatches,
  loadLookInside,
  saveLookInside,
  type FindEntry,
  type NavController,
} from "./store.ts";
import { dateTimeText } from "../../sdk/system/time-format.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};

const FIND_DEBOUNCE_MS = 180;
/** While files are still read, they are asked again only so often. */
const INSIDE_EACH_MS = 3000;
let tabSequence = 0;
const tabOwners = new Map<string, { detach: (id: string) => FolderTab | null }>();

async function openTornOff(request: DocumentTearOffRequest): Promise<void> {
  const source = tabOwners.get(request.tab);
  if (!source) return;
  const tab = source.detach(request.tab);
  if (!tab) return;
  // Tear-off crosses an async window mount. The layout's parked pane only
  // lives for one microtask, so the new window needs a fresh content host.
  tab.pane = new Box().flexCol().grow().minW(0).minH(0);
  // The toolkit measures the document group; Filer also has Places and
  // Preview rails, so account for them when sizing the whole window.
  const area = windowWorkArea();
  const width = Math.min(area.width, Math.max(700, request.rect.width + 400));
  const height = request.rect.height;
  const rect = {
    x: Math.max(area.left, Math.min(request.rect.x, area.right - width)),
    y: request.rect.y,
    width,
    height,
  };
  const opened = await openFiler(tab.currentPath, { transferred: tab, rect });
  if (!opened) {
    // A failed mount must not leave a tab without an owner.
    console.error("[filer] Could not open a window for a detached tab");
  }
}
function ownWindowTask(owner: UiEnvironment | null, completion: Promise<unknown>): void {
  if (owner) {
    owner.retirement.own(completion);
    // The window keeps the failure until it closes; the log has it now.
    completion.catch((error: unknown) => {
      console.error("[filer] operation failed:", error);
    });
  } else {
    // A detached notification has no window lifetime. Report its original
    // failure without making a failed diagnostic another unhandled rejection.
    void completion.catch((error: unknown) => {
      try {
        console.error("[filer] detached operation failed:", error);
      } catch {
        /* diagnostic only */
      }
    });
  }
}
const windowHost = (request: DocumentTearOffRequest): void => {
  const owner = mountedEnvironmentOf(request.owner);
  ownWindowTask(owner, openTornOff(request));
};

interface FilerEntry {
  type?: string;
  path: string;
  [key: string]: unknown;
}

interface FolderTab extends FilerDocumentTab {
  pane: Box;
  readonly title: Signal<string>;
  readonly icon: Signal<string>;
  currentId: string;
  currentPath: string;
  nav: NavController;
  selectedPaths: Set<string>;
  folderView: FolderViewHandle | null;
  /** What its folder lists; null until that is known. */
  lastEntries: readonly FilerEntry[] | null;
  /** The folder it is going to, while that takes its time (NavHooks.onWait). */
  waitsFor: string | null;
  findQuery: string;
  /** The folder Find searches under: where the user last took the tab. It
   *  stays put while the tab shows the folders its matches are in. */
  findRoot: string;
  /** The tab's last move was Find showing a match. */
  revealed: boolean;
  findResults: FindEntry[] | null;
  /** Those found by what is in them. */
  findInside: readonly FindEntry[];
  findSearching: boolean;
  findCapped: boolean;
  /** The match last picked in the Find panel. */
  findSelected: string | null;
  /** A path to select once the tab arrives in its folder. */
  pendingReveal: string | null;
  findTimer: ReturnType<typeof setTimeout> | null;
  findToken: number;
  refreshToken: number;
  unfollow: (() => void) | null;
}

function findFilerForId(id: string): Window | null {
  for (const win of getAllInstanceWindows("filer"))
    if (filerWindowState(win).currentId === id) return win;
  return null;
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// A desktop open still makes a separate window for a different folder.
// `reveal` is a path in the folder to select when its window opens (a
// `file:` link shows its file this way rather than running it).
export async function openFiler(
  path = "/",
  transfer?: {
    transferred: FolderTab;
    rect: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };
  },
  reveal?: string,
): Promise<unknown> {
  path = normalizePath(path);
  const start = await vfsStat(path).catch(() => null);
  if (!start || start.type !== "folder" || !start.id || !start.path) {
    if (path !== "/") return openFiler("/");
    return null;
  }
  const startId = start.id;
  const startPath = await shownPath(start.path, startId);
  const existing = transfer ? null : findFilerForId(startId);
  if (existing) {
    if (existing.isMinimized()) showWindowGroup(existing);
    else existing.activate();
    return existing;
  }

  let win: Window | null = null;
  let view: FilerViewHandle | null = null;
  let lifetime: UiEnvironment | null = null;
  function launch(operation: () => Promise<unknown> | undefined): void {
    const owner = lifetime;
    const completion = operation();
    if (completion) ownWindowTask(owner, completion);
  }
  function currentView(): FilerViewHandle {
    if (!view) throw new TypeError("Filer window view was not constructed");
    return view;
  }
  function currentWindow(): Window {
    if (!win) throw new TypeError("Filer window was not constructed");
    return win;
  }
  let pathField: PathField | null = null;
  let presented: FolderTab | null = null;
  let previewToken = 0;
  let previewIcons = new AbortController();
  let switching = false;
  const tabs = signal<readonly FolderTab[]>([]);
  const active = signal<string | null>(null);
  // What the current tab's history allows, for the Back/Forward/Up commands.
  const navState = signal({ back: false, forward: false, up: false });
  const canRename = signal(false);
  /** Null where files are found by their names alone. */
  const contents = fileContents();
  const lookInside = signal(loadLookInside() && (contents?.read().isOn ?? false));
  let insideAskedAt = 0;
  const current = () => tabs.get().find((tab) => tab.id === active.get()) ?? null;
  const live = () => win?.lifecycle === "mounted";
  const tree = createTreeStore({
    onChange: () => {
      refreshTree();
    },
    parent: () => win,
  });
  const preview = new Box().flexCol().grow().minH(0).scrollY().padX(12).padY(12).gap(8);

  function previewMessage(message: string): void {
    preview.replaceChildren([new Text(message).opacity(0.6)]);
  }

  async function refreshPreview(tab: FolderTab): Promise<void> {
    const token = ++previewToken;
    previewIcons.abort();
    previewIcons = new AbortController();
    const { signal } = previewIcons;
    if (tab !== current()) return;
    const paths = [...tab.selectedPaths];
    if (!paths.length) {
      previewMessage("Select an item to preview its details.");
      return;
    }
    if (paths.length > 1) {
      previewMessage(`${String(paths.length)} items selected`);
      return;
    }
    const selectedPath = paths[0];
    if (selectedPath === undefined) throw new Error("Filer selection has no path");
    // A file that is there but cannot be read (too large for a neighbor to
    // send) still has what its folder says of it.
    const read = await vfsStat(selectedPath).catch(() => undefined);
    const entry = read === undefined ? tab.folderView?.getEntry(selectedPath) : read;
    if (token !== previewToken || !live() || tab !== current()) return;
    if (!entry) {
      previewMessage("This item is no longer available.");
      return;
    }
    const glyph = glyphForEntry(entry) ?? "px-file";
    const pictured = entry.type === "image" || String(entry.mime).startsWith("image/");
    const box = pictured ? 128 : 64;
    const previewIcon = new Icon(glyph, { box, icon: 48 }).w(box).h(box);
    const iconRow = new Box().flexRow().justify("center").child(previewIcon);
    const showIcon = () => {
      const apply = (spec: GlyphSpec) => {
        if (!signal.aborted && live() && tab === current()) previewIcon.spec(spec);
      };
      if (pictured) tab.folderView?.upgradeGlyph(entry, box, apply, signal);
      else upgradeGlyphSpecWhenDetected(entry, apply);
    };
    const picture =
      pictured && read
        ? new Image()
            .file(selectedPath)
            .alt(entry.name ?? "Image preview")
            .fit("contain")
            .wFull()
            .h(150)
            .onError(() => {
              // Not a picture this computer can show: its icon instead.
              picture?.hidden();
              iconRow.hidden(false);
              showIcon();
            })
        : null;
    if (picture) iconRow.hidden();
    else showIcon();
    const excerpt =
      typeof entry.body === "string" && entry.type === "note"
        ? entry.body.slice(0, 600)
        : typeof entry.body === "string" && entry.type === "page"
          ? richTextDocumentExcerpt(
              entry.body,
              richTextDocumentPolicy(() => false),
            )
          : null;
    const words = new Text(excerpt ?? "").size(13).wordBreak("break-all").hidden(!excerpt);
    // One on another computer says how it begins once that is here.
    if (typeof entry.body !== "string")
      void openingFromElsewhere(entry).then(
        (opening) => {
          if (opening && !signal.aborted && live() && tab === current())
            words.text(opening.slice(0, 600)).hidden(false);
        },
        () => {}, // it is not there to be asked: no words
      );
    const rows: [string, string][] = [
      ["Kind", entry.type ?? "File"],
      ["Location", entry.path ?? selectedPath],
      ...(typeof entry.size === "number"
        ? [["Size", sizeLabel(entry.size)] as [string, string]]
        : []),
      ...(typeof entry.modifiedAt === "number"
        ? [["Modified", dateTimeText(entry.modifiedAt)] as [string, string]]
        : []),
    ];
    preview.replaceChildren([
      ...(picture ? [picture] : []),
      iconRow,
      new Text(entry.name ?? pathLabel(selectedPath)).weight(600).wordBreak("break-all"),
      words,
      ...rows.map(([label, value]) =>
        new Box()
          .flexCol()
          .gap(2)
          .child(new Text(label).size(12).opacity(0.6))
          .child(new Text(value).size(13).wordBreak("break-all")),
      ),
    ]);
  }

  function refreshTree(): void {
    if (view)
      refreshTreeWidget(view.tree, tree.roots(), tree.expanded(), current()?.currentPath ?? "/");
  }

  const statusOf = ({ waitsFor, lastEntries }: FolderTab): string => {
    if (waitsFor === null) return itemCount(lastEntries);
    return waitsFor ? `Opening “${pathLabel(waitsFor)}”…` : "Opening…";
  };

  function showTab(tab: FolderTab): void {
    if (!view || !win || !live()) return;
    if (presented && presented !== tab) presented.findQuery = view.findQuery.get();
    presented = tab;
    switching = true;
    view.findQuery.set(tab.findQuery);
    switching = false;
    presentFind(tab);
    view.statusText.set(statusOf(tab));
    pathField?.dispose();
    pathField = new PathField({
      path: tab.currentPath,
      onNavigate: (path) => {
        launch(() => tab.nav.navigate(path));
      },
    });
    view.pathFieldBox.replaceChildren([pathField]);
    navState.set({
      back: tab.nav.canGoBack(),
      forward: tab.nav.canGoForward(),
      up: tab.nav.canGoUp(),
    });
    canRename.set(tab.folderView?.canRename() ?? false);
    view.root.title(pathLabel(tab.currentPath));
    win.setIcon(tab.icon.get());
    const state = filerWindowState(win);
    state.currentId = tab.currentId;
    state.currentPath = tab.currentPath;
    state.selectedPaths = tab.selectedPaths;
    launch(() => tree.setCurrentPath(tab.currentPath));
    refreshTree();
    launch(() => refreshPreview(tab));
  }

  function bindFollow(tab: FolderTab): void {
    tab.unfollow?.();
    tab.unfollow = followById(browserVfs, tab.currentId, {
      onPath: (next) => {
        if (next && live()) launch(() => tab.nav.navigate(next, { replace: true }));
      },
      onGone: () => {
        launch(() => recoverFromGone(tab));
      },
    });
  }

  async function recoverFromGone(tab: FolderTab): Promise<void> {
    const { path, history } = await recoverPath(tab.currentPath, tab.nav.historyIds());
    if (!live() || !tabs.get().includes(tab)) return;
    tab.nav.replaceHistory(history.length ? history : [tab.currentId]);
    await tab.nav.navigate(path, { replace: true });
  }

  async function openEntryTile(tab: FolderTab, entry: FilerEntry): Promise<void> {
    if (entry.type === "folder") return tab.nav.navigate(entry.path);
    await openFileEntry(entry, win);
  }

  async function refresh(tab: FolderTab, path: string, id?: string): Promise<void> {
    if (!live() || !tabs.get().includes(tab)) return;
    const token = ++tab.refreshToken;
    path = normalizePath(path);
    tab.currentPath = path;
    if (id) tab.currentId = id;
    tab.title.set(pathLabel(path));
    const glyph = path === "/" ? "px-computer" : (await glyphForPath(path)) || "px-folder";
    if (token !== tab.refreshToken || !live() || !tabs.get().includes(tab)) return;
    tab.icon.set(typeof glyph === "string" ? glyph : "px-folder");
    if (tab.folderView?.currentPath() === path) tab.folderView.refresh();
    else {
      const focusList = tab.folderView?.listHasFocus() ?? false;
      tab.folderView?.destroy();
      tab.lastEntries = null;
      tab.folderView = createFolderView({
        path,
        parent: win,
        viewMode: currentView().viewMode.get(),
        iconSize: currentView().iconSize.get(),
        multi: true,
        focusList,
        selection: new Set(tab.selectedPaths),
        onOpen: (entry) => openEntryTile(tab, entry),
        onSelectionChange: (paths) => {
          tab.selectedPaths = paths;
          if (tab === current()) {
            filerWindowState(currentWindow()).selectedPaths = paths;
            canRename.set(tab.folderView?.canRename() ?? false);
            launch(() => refreshPreview(tab));
          }
        },
        onListChange: (entries) => {
          tab.lastEntries = entries;
          if (tab === current()) {
            currentView().statusText.set(statusOf(tab));
            canRename.set(tab.folderView?.canRename() ?? false);
          }
        },
      });
      tab.pane.replaceChildren([]);
      tab.folderView.mountInto(tab.pane);
    }
    if (tab === current()) showTab(tab);
  }

  function stopFind(tab: FolderTab): void {
    if (tab.findTimer) clearTimeout(tab.findTimer);
    tab.findTimer = null;
    tab.findToken++;
  }

  /** Whether the Find panel is open. Read untracked: callers run inside
   *  effects that must not re-run when the panel opens or closes. */
  function findOpen(): boolean {
    return !!view && untrack(() => currentView().findVisible.get());
  }

  /** Shows `tab`'s search in the Find panel, when it is the current tab. */
  function presentFind(tab: FolderTab): void {
    if (!view || tab !== current()) return;
    const searched = tab.findResults !== null || tab.findSearching;
    const query = tab.findQuery;
    view.findItems.set(
      findRows(matchesOf(tab), tab.findRoot, query).map((row) => ({
        id: row.id,
        name: row.name,
        match: row.match,
        location: row.location,
        around: row.around,
        glyph: glyphForEntry(row.entry),
      })),
    );
    view.findSelected.set(tab.findSelected);
    view.findStatusText.set(
      searched
        ? findStatus(tab.findRoot, tab.findResults && matchesOf(tab).length, {
            searching: tab.findSearching,
            capped: tab.findCapped,
          })
        : "",
    );
    view.findNoteText.set(
      searched && contents && untrack(() => lookInside.get()) ? insideNote(contents.read()) : "",
    );
  }

  const matchesOf = (tab: FolderTab): FindEntry[] =>
    joinMatches(tab.findResults ?? [], tab.findInside);

  /** Looks for `tab`'s query inside the files, if the user wants that. */
  async function searchInside(tab: FolderTab): Promise<void> {
    if (!contents || !untrack(() => lookInside.get())) return;
    const token = tab.findToken;
    insideAskedAt = Date.now();
    const found = await insideMatches(
      await contents.find(tab.findQuery, tab.findRoot, FIND_MAX_RESULTS),
    );
    if (!live() || !tabs.get().includes(tab) || token !== tab.findToken) return;
    tab.findInside = found;
    presentFind(tab);
  }

  /** The user wants Find to look inside files, or not: whether it does then. */
  async function wantInside(on: boolean): Promise<boolean> {
    if (!contents) return false;
    if (on && !contents.read().isOn) {
      const sure = await confirmDialog(
        "Look inside your documents too? Yore keeps a list of the words in them on this computer.",
        { parent: win, title: "Look Inside Files", okLabel: "Look Inside Files" },
      );
      if (!sure) return false;
      try {
        await contents.switchOn(true);
      } catch (error) {
        await alertDialog(errorText(error), { parent: win, title: "Look Inside Files" });
        return false;
      }
    }
    saveLookInside(on);
    lookInside.set(on);
    const tab = current();
    if (tab) search(tab);
    return on;
  }

  /** Searches under `tab`'s Find folder, or ends its search when the panel
   *  is closed or the query empty. */
  function search(tab: FolderTab): void {
    stopFind(tab);
    const query = tab.findQuery.trim().toLowerCase();
    tab.findResults = null;
    tab.findInside = [];
    tab.findSelected = null;
    tab.findCapped = false;
    tab.findSearching = findOpen() && !!query;
    presentFind(tab);
    if (!tab.findSearching) return;
    const token = tab.findToken;
    const activeSearch = () => live() && tabs.get().includes(tab) && token === tab.findToken;
    launch(() =>
      walkFind(
        tab.findRoot,
        query,
        (batch) => {
          if (!activeSearch()) return;
          tab.findResults = batch;
          presentFind(tab);
        },
        activeSearch,
      )
        .then((capped) => {
          if (!activeSearch()) return;
          tab.findResults ??= [];
          tab.findSearching = false;
          tab.findCapped = capped;
          presentFind(tab);
        })
        .catch((error: unknown) => console.error("[filer/find] walk failed:", error)),
    );
    launch(() =>
      searchInside(tab).catch((error: unknown) => {
        console.error("[filer/find] nothing looked inside the files:", error);
      }),
    );
  }

  /** Shows a match in its folder: the tab goes there and selects it. The
   *  search keeps its folder, so the matches stay listed. Stepping from one
   *  match to the next replaces the history entry: Back leaves the matches. */
  function revealMatch(tab: FolderTab, path: string): void {
    tab.findSelected = path;
    const folder = parentOf(path);
    if (tab.currentPath === folder && tab.folderView) {
      tab.folderView.setSelection([path]);
      return;
    }
    tab.pendingReveal = path;
    launch(() =>
      tab.nav.navigate(folder, { replace: tab.revealed }).then(() => {
        tab.pendingReveal = null;
      }),
    );
  }

  function openMatch(tab: FolderTab, path: string): void {
    const entry = matchesOf(tab).find((item) => item.path === path);
    if (entry) launch(() => openEntryTile(tab, entry));
  }

  function navigation(
    tabFor: () => FolderTab,
    id: string,
    path: string,
    restored?: { ids: string[]; index: number },
  ): NavController {
    return createNav(
      id,
      path,
      {
        onWait: (waitsFor) => {
          const tab = tabFor();
          if (tab.waitsFor === waitsFor || !live()) return;
          tab.waitsFor = waitsFor;
          if (tab === current()) currentView().statusText.set(statusOf(tab));
        },
        onNavigate: (nextPath, nextId, changed) => {
          const tab = tabFor();
          if (changed) {
            tab.selectedPaths = new Set(tab.pendingReveal ? [tab.pendingReveal] : []);
            tab.currentId = nextId;
            bindFollow(tab);
          }
          // Only the user's own moves take Find along; showing a match
          // leaves it searching where it was.
          tab.revealed = tab.pendingReveal !== null;
          tab.pendingReveal = null;
          launch(() => refresh(tab, nextPath, nextId));
          if (!tab.revealed) {
            tab.findRoot = normalizePath(nextPath);
            if (findOpen() && tab.findQuery.trim()) search(tab);
            else presentFind(tab);
          }
        },
      },
      restored,
    );
  }
  function connectTab(tab: FolderTab, restored?: { ids: string[]; index: number }): void {
    if (restored) tab.nav = navigation(() => tab, tab.currentId, tab.currentPath, restored);
    bindFollow(tab);
    tabOwners.set(tab.id, { detach: detachTab });
  }

  function addTab(id: string, path: string, selected?: string): FolderTab {
    const tab: FolderTab = {
      id: `filer-tab-${String(++tabSequence)}`,
      title: signal(pathLabel(path)),
      icon: signal(path === "/" ? "px-computer" : "px-folder"),
      pane: new Box().flexCol().grow().minW(0).minH(0),
      currentId: id,
      currentPath: path,
      nav: navigation(() => tab, id, path),
      selectedPaths: new Set(selected ? [selected] : []),
      folderView: null,
      lastEntries: null,
      waitsFor: null,
      findQuery: "",
      findRoot: path,
      revealed: false,
      findResults: null,
      findInside: [],
      findSearching: false,
      findCapped: false,
      findSelected: null,
      pendingReveal: null,
      findTimer: null,
      findToken: 0,
      refreshToken: 0,
      unfollow: null,
    };
    connectTab(tab);
    tabs.set([...tabs.get(), tab]);
    active.set(tab.id);
    launch(() => refresh(tab, path, id));
    return tab;
  }

  function adoptTab(tab: FolderTab): void {
    const history = tab.nav.historyState();
    tab.folderView = null;
    tab.pane.replaceChildren([]);
    connectTab(tab, history);
    tabs.set([...tabs.get(), tab]);
    active.set(tab.id);
    launch(() => refresh(tab, tab.currentPath, tab.currentId));
    if (findOpen() && tab.findQuery.trim()) search(tab);
  }

  function detachTab(id: string): FolderTab | null {
    const old = tabs.get();
    const index = old.findIndex((item) => item.id === id);
    if (index < 0) return null;
    const tab = old[index];
    if (!tab) throw new Error("Filer tab is missing from its indexed list");
    if (tab === presented && view) tab.findQuery = view.findQuery.get();
    stopFind(tab);
    tab.refreshToken++;
    tab.unfollow?.();
    tab.unfollow = null;
    tab.folderView?.destroy();
    tab.folderView = null;
    tabOwners.delete(id);
    const remaining = old.filter((item) => item !== tab);
    tabs.set(remaining);
    if (!remaining.length) {
      if (win) launch(() => closeWindow(currentWindow()));
    } else if (active.get() === id) {
      const next = remaining[Math.min(index, remaining.length - 1)];
      if (!next) throw new Error("Filer remaining tab is missing");
      active.set(next.id);
    }
    return tab;
  }

  async function addCurrentTab(): Promise<void> {
    const path = current()?.currentPath ?? "/";
    const entry = await vfsStat(path).catch(() => null);
    if (entry?.id && entry.path && live()) addTab(entry.id, entry.path);
  }

  function closeTab(id: string): void {
    const old = tabs.get();
    const index = old.findIndex((item) => item.id === id);
    if (index < 0) return;
    const tab = old[index];
    if (!tab) throw new Error("Filer tab is missing from its indexed list");
    stopFind(tab);
    tabOwners.delete(id);
    tab.unfollow?.();
    tab.folderView?.destroy();
    const remaining = old.filter((item) => item !== tab);
    tabs.set(remaining);
    if (!remaining.length) {
      if (win) launch(() => closeWindow(currentWindow()));
    } else if (active.get() === id) {
      const next = remaining[Math.min(index, remaining.length - 1)];
      if (!next) throw new Error("Filer remaining tab is missing");
      active.set(next.id);
    }
  }

  const handle = await mountToolkitInstanceWindow(
    {
      app: "filer",
      instanceKey: crypto.randomUUID(),
      title: "Filer",
      label: pathLabel(startPath),
      width: 860,
      height: 500,
    },
    (window) =>
      buildFilerView(window, {
        lookInside: contents && lookInside,
        onLookInside: wantInside,
        treeRoots: () => tree.roots(),
        treeExpanded: () => tree.expanded(),
        onTreeSelect: (id) => {
          launch(async () => {
            const dest = await tree.activate(id);
            const tab = current();
            if (dest && tab && live()) await tab.nav.navigate(dest);
          });
        },
        ...(connectsServers()
          ? {
              onConnectServer: () => {
                launch(async () => {
                  const dest = await connectServer(currentWindow());
                  const tab = current();
                  if (dest && tab && live()) await tab.nav.navigate(dest);
                });
              },
            }
          : {}),
        onTreeToggle: (id, expanded) => {
          launch(() => tree.toggle(id, expanded));
        },
        onTreeContext: (id, x, y) => {
          launch(() =>
            tree.openNodeMenu(x, y, id, (path) => {
              const tab = current();
              if (tab) launch(() => tab.nav.navigate(path));
            }),
          );
        },
        initialPath: startPath,
        tabs,
        activeTab: active,
        onNewTab: () => addCurrentTab(),
        onCloseTab: closeTab,
        onAdoptTab: ({ tab }) => {
          const moved = tabOwners.get(tab)?.detach(tab);
          if (moved) adoptTab(moved);
        },
        windowHost,
        preview,
        onBack: () => current()?.nav.goBack(),
        onForward: () => current()?.nav.goForward(),
        onUp: () => current()?.nav.goUp(),
        navState,
        canRename,
        onRename: () => current()?.folderView?.renameSelected(),
        onFindReveal: (path) => {
          const tab = current();
          if (tab) revealMatch(tab, path);
        },
        onFindOpen: (path) => {
          const tab = current();
          if (tab) openMatch(tab, path);
        },
      }),
  );
  win = handle.win;
  view = handle.value.handle;
  lifetime = mountedEnvironmentOf(win);
  win.setGeometryPersistenceKey(`filer:${startId}`);
  previewMessage("Select an item to preview its details.");

  effect(() => {
    const id = active.get();
    const tab = tabs.get().find((item) => item.id === id);
    if (tab)
      untrack(() => {
        showTab(tab);
      });
  });
  effect(() => {
    const mode = view.viewMode.get();
    for (const tab of tabs.get()) tab.folderView?.setViewMode(mode);
  });
  effect(() => {
    const px = view.iconSize.get();
    for (const tab of untrack(() => tabs.get())) tab.folderView?.setIconSize(px);
  });
  effect(() => {
    const query = view.findQuery.get();
    const tab = current();
    if (!tab || tab !== presented || switching) return;
    tab.findQuery = query;
    stopFind(tab);
    tab.findTimer = setTimeout(() => {
      search(tab);
    }, FIND_DEBOUNCE_MS);
  });
  // The Find panel is the window's, the query each tab's own: opening the
  // panel searches every tab that has a query, closing it ends each
  // search. A panel that opens focuses its field; one the window
  // opens with (a saved layout) leaves the focus where it is.
  let findWasOpen = untrack(() => view.findVisible.get());
  effect(() => {
    const open = view.findVisible.get();
    untrack(() => {
      for (const tab of tabs.get()) if (tab.findQuery.trim() || tab.findResults) search(tab);
      if (open && !findWasOpen) view.findField.focus();
    });
    findWasOpen = open;
  });
  if (contents)
    win.own(
      contents.subscribe(() => {
        lookInside.set(loadLookInside() && contents.read().isOn);
        const tab = current();
        if (!tab || !findOpen() || !tab.findQuery.trim()) return;
        presentFind(tab);
        // More was read: it may be in that.
        if (contents.read().left && Date.now() - insideAskedAt < INSIDE_EACH_MS) return;
        launch(() => searchInside(tab).catch(() => {}));
      }),
    );
  view.findField.onEnter(() => {
    const tab = current();
    if (tab) search(tab);
  });

  if (transfer) {
    win.setGeometry({
      left: transfer.rect.x,
      top: transfer.rect.y,
      width: transfer.rect.width,
      height: transfer.rect.height,
    });
    adoptTab(transfer.transferred);
  } else addTab(startId, startPath, reveal);

  win.onKey((key) => {
    const tab = current();
    if (!tab) return;
    if (key.inText) return;
    const selection = tab.folderView?.getSelection();
    const selectedPath = selection?.size ? [...selection][0] : undefined;
    const selectedEntry = selectedPath
      ? (tab.folderView?.getEntry(selectedPath) ??
        tab.lastEntries?.find((entry) => entry.path === selectedPath))
      : undefined;
    if (key.key === "Enter" && !key.meta && !key.ctrl && !key.alt && !key.shift && selectedEntry) {
      if (tab.folderView)
        tab.folderView.open({ ...selectedEntry, type: selectedEntry.type ?? "file" });
      else launch(() => openEntryTile(tab, selectedEntry));
      key.consume();
      return;
    }
    if (key.key === " " && !key.meta && !key.ctrl && !key.alt && !key.shift && selectedPath) {
      if (isQuickLookOpen()) closeQuickLook();
      else launch(() => vfsStat(selectedPath).then((entry) => entry && openQuickLook(entry)));
      key.consume();
      return;
    }
    const consumed =
      tab.folderView?.handleArrowKey({
        metaKey: key.meta,
        ctrlKey: key.ctrl,
        altKey: key.alt,
        shiftKey: key.shift,
        key: key.key,
      }) ?? false;
    if (consumed && isQuickLookOpen()) {
      const next = tab.folderView?.getSelection();
      const path = next?.size ? [...next][0] : undefined;
      if (path) launch(() => vfsStat(path).then((entry) => entry && openQuickLook(entry)));
    }
    if (consumed) key.consume();
  });

  const folderWatch = vfsWatch("/", (event) => {
    launch(async () => {
      if (!live() || !event.path) return;
      for (const tab of tabs.get()) {
        const path = tab.currentPath;
        // An ejected volume took this tab's folder with it.
        if (event.kind === "unmount" && `${path}/`.startsWith(`${event.path}/`)) {
          await tab.nav.navigate(folder("home"));
          continue;
        }
        // What is in the folder, the view follows itself.
        if (!`${path}/`.startsWith(event.path === "/" ? "/" : `${event.path}/`)) continue;
        if (event.kind === "move" && event.id === tab.currentId) continue;
        await refresh(tab, path, tab.currentId);
      }
    });
  });
  win.own(() => {
    folderWatch.cancel();
    for (const tab of tabs.get()) {
      stopFind(tab);
      tabOwners.delete(tab.id);
      tab.unfollow?.();
      tab.folderView?.destroy();
    }
    tree.destroy();
    clearFilerWindowState(win);
  });

  showWindowGroup(win);
  win.activate();
  return win;
}

export const moveToTrash = vfsMoveToTrash;

export function showDesktop(): Promise<void> {
  return promiseFrom(() => {
    minimizeAllWindows();
  });
}
