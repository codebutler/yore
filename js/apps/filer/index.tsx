// Filer (v2) — the VFS browser, rewritten to the inert-spec model. Composes the
// Phase-2 widgets: PathBar (Back/Forward/Up + breadcrumb/type-a-path) over a
// FolderView (reactive icon grid) over a Statusbar (item / selection count).
// Owns the path-history stack + selection; New Folder + Refresh + Open run
// through the context menu (pc-os/menu) and pc-os/vfs.
//
// SCOPE: browse + select + New Folder (prompt) + Move to Trash (confirm) +
// Open-folder + an icons/list view toggle (the choice persists via pc-os/storage,
// like v1's localStorage). Folder background / entry context menus are wired.
// The left tree sidebar (lazy-loaded VFS folders, ./tree-sidebar.ts) toggles via
// the statusbar button. DEFERRED until cross-app file-open lands (noted): Rename
// (needs a pc-os/vfs rename op, not in the documented surface), Get Info, opening
// a FILE in its owning app, Find, drag/drop. Faithful to v1 js/apps/filer/ +
// js/folder-view.js + css/cb-view-toggle.css + css/cb-tree.css.
import { Window, Box, Statusbar, FolderView, PathBar, Icon, Text, createSignal, createEffect } from "pc-ui";
import type { FolderEntry, ElementSpec } from "pc-ui";
import { openContextMenu } from "pc-os/menu";
import { mkdir, moveToTrash } from "pc-os/vfs";
import { promptDialog, confirmDialog } from "pc-os/dialog";
import { get as getPref, set as setPref } from "pc-os/storage";
import { createFilerTree } from "./tree-sidebar.ts";
import { createFilerFind } from "./find.ts";

type ViewMode = "icons" | "list";

// The vendored solid.mjs ships no .d.ts and is excluded from the program, so
// createSignal's return is inferred from untyped JS as a homogeneous array of
// `any`-returning functions — which leaves the destructured accessors untyped
// and would force `as` casts at every read. `signal<T>` re-types that library
// boundary ONCE: it assigns the two array elements into Solid's real
// accessor/setter shapes (plain structural assignment — no cast), so every
// downstream read is genuinely typed `() => T` and setters take a value or an
// updater. This is the only place the untyped library value is consumed.
// (Mirrors the helper in js/apps/clock/index.tsx.)
type Accessor<T> = () => T;
type Setter<T> = (value: T | ((prev: T) => T)) => T;
function signal<T>(initial: T): [Accessor<T>, Setter<T>] {
  const tuple = createSignal(initial);
  const get: Accessor<T> = tuple[0];
  const set: Setter<T> = tuple[1];
  return [get, set];
}

export function App() {
  // History stack + cursor — Filer owns history; PathBar reports intent. Opens at
  // the VFS root "/" (the "PC" view — the mount tree Apps/Home/Network/System),
  // matching v1's openFiler("/") default.
  const [hist, setHist] = signal<string[]>(["/"]);
  const [idx, setIdx] = signal(0);
  const [count, setCount] = signal(0);
  const [selCount, setSelCount] = signal(0);
  // View mode (icons | list) + folder-tree sidebar visibility — both persist
  // across launches via pc-os/storage (per-app namespaced), matching v1's
  // localStorage. Defaults: icons view, sidebar visible (only an explicit "0"
  // hides it — mirrors v1's filer.sidebar key).
  const [view, setView] = signal<ViewMode>(getPref("viewMode") === "list" ? "list" : "icons");
  const setViewMode = (m: ViewMode): void => {
    setView(m);
    setPref("viewMode", m);
  };
  const [sidebarOpen, setSidebarOpen] = signal(getPref("sidebar") !== "0");
  // Current listing — kept for unique New-Folder naming (FolderView owns the
  // fetch; onList hands us the sorted entries each refresh).
  let entries: FolderEntry[] = [];

  const path = (): string => hist()[idx()];
  // Titlebar label = the current folder's name; "/" shows "PC" (v1 pathLabel).
  const pathLabel = (p: string): string => (p === "/" ? "PC" : p.slice(p.lastIndexOf("/") + 1) || "/");

  const goTo = (p: string): void => {
    if (p === path()) return;
    const h = hist().slice(0, idx() + 1);
    h.push(p);
    setHist(h);
    setIdx(h.length - 1);
  };
  const goBack = (): void => {
    if (idx() > 0) setIdx(idx() - 1);
  };
  const goForward = (): void => {
    if (idx() < hist().length - 1) setIdx(idx() + 1);
  };
  const goUp = (): void => {
    const p = path();
    const i = p.lastIndexOf("/");
    if (i > 0) goTo(p.slice(0, i));
  };

  // Folder-tree sidebar controller (lazy-loads folders from the VFS). Selecting
  // a node navigates; reveal() expands the ancestors of the current path so the
  // tree mirrors the main pane as it navigates (createEffect owned by the render
  // root tracks path()).
  const tree = createFilerTree({ onNavigate: goTo, currentPath: () => path() });
  createEffect(() => {
    void tree.reveal(path());
  });

  // Find — recursive name search rooted at the current folder; results pipe
  // into FolderView via its entries-override. Navigating closes it (results
  // are scoped to the folder Find opened in).
  const find = createFilerFind({ getCurrentPath: () => path() });
  const toggleFind = (): void => {
    if (find.isOpen()) find.close();
    else find.open();
  };
  // Navigating closes Find — its results are scoped to the folder it opened in,
  // and clicking a result folder should land there with a normal listing.
  createEffect(() => {
    path();
    find.close();
  });

  // New Folder — prompt for a name (defaulting to the first free "untitled
  // folder[ N]" among the current entries), then mkdir. vfs.subscribe re-lists
  // the view (no manual refresh). Cancelling the prompt aborts.
  const newFolder = async (): Promise<void> => {
    const names = new Set(entries.map((e) => (e.label || e.name).toLowerCase()));
    let suggested = "untitled folder";
    for (let n = 2; names.has(suggested.toLowerCase()); n++) suggested = `untitled folder ${n}`;
    const name = await promptDialog("Folder name:", { title: "New Folder", defaultValue: suggested });
    if (name == null || name === "") return;
    try {
      await mkdir(`${path()}/${name}`);
    } catch (err) {
      console.error("[filer] New Folder failed", err);
    }
  };

  // Move to Trash — confirm, then moveToTrash. The view re-lists via subscribe.
  const trashEntry = async (entry: FolderEntry): Promise<void> => {
    const label = entry.label || entry.name;
    const ok = await confirmDialog(`Move "${label}" to the Trash?`, {
      title: "Move to Trash",
      okLabel: "Move to Trash",
    });
    if (!ok) return;
    try {
      await moveToTrash(entry.path);
    } catch (err) {
      console.error("[filer] Move to Trash failed", err);
    }
  };

  const bgMenu = (x: number, y: number): void => {
    // The view auto-refreshes via vfs.subscribe, so there's no manual Refresh
    // item this slice — New Folder is the meaningful background action.
    openContextMenu(x, y, [
      { label: "New Folder", icon: "px-folder-plus", onSelect: () => void newFolder() },
    ]);
  };

  const entryMenu = (entry: FolderEntry, x: number, y: number): void => {
    openContextMenu(x, y, [
      {
        label: "Open",
        icon: entry.type === "folder" ? "px-folder" : "px-external-link",
        onSelect: () => {
          if (entry.type === "folder") goTo(entry.path);
        },
      },
      { separator: true },
      { label: "New Folder", icon: "px-folder-plus", onSelect: () => void newFolder() },
      { label: "Move to Trash", icon: "px-trash", onSelect: () => void trashEntry(entry) },
    ]);
  };

  const status = (): string => {
    const items = `${count()} item${count() === 1 ? "" : "s"}`;
    const sc = selCount();
    return sc > 0 ? `${items}, ${sc} selected` : items;
  };

  // List/icons segmented toggle — faithful to css/cb-view-toggle.css (bordered
  // group, 28px transparent icon buttons, accent-wash on the selected one).
  // Reactive: re-renders when `view` changes so the active state tracks.
  const vtBtn = (icon: string, m: ViewMode, label: string, first: boolean): ElementSpec => {
    const active = view() === m;
    return Box({
      role: "button",
      tabIndex: 0,
      "aria-label": label,
      "data-view": m,
      "data-active": active ? "" : undefined,
      style: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: "28px",
        padding: 0,
        background: active ? "rgb(var(--c-accent) / 0.22)" : "transparent",
        border: 0,
        color: active ? "rgb(var(--c-accent))" : "inherit",
        cursor: "var(--cursor-pointer)",
        ...(first ? {} : { borderLeft: "1px solid rgb(var(--c-accent) / 0.35)" }),
        ...(active ? {} : { "&:hover": { background: "rgb(var(--c-accent) / 0.12)" } }),
      },
      onClick: () => setViewMode(m),
      children: Icon({ name: icon, size: 16 }),
    });
  };
  const viewToggle = () =>
    Box({
      style: { display: "flex", flex: "0 0 auto", border: "1px solid rgb(var(--c-accent) / 0.35)", background: "rgb(var(--c-accent) / 0.06)" },
      children: [vtBtn("px-bulletlist", "list", "List view", true), vtBtn("px-grid-2x2", "icons", "Icon view", false)],
    });

  // Find toggle — opens/closes the recursive search bar (v1 .cb-filer-find-btn).
  const findBtn = (): ElementSpec => {
    const active = find.isOpen();
    return Box({
      role: "button",
      tabIndex: 0,
      "aria-label": "Find",
      "data-find-toggle": "",
      "data-active": active ? "" : undefined,
      style: {
        flex: "0 0 auto",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "1px 6px",
        border: "1px solid rgb(var(--c-accent) / 0.3)",
        background: active ? "rgb(var(--c-accent) / 0.18)" : "var(--bg-button)",
        color: active ? "rgb(var(--c-accent))" : "inherit",
        cursor: "var(--cursor-pointer)",
        "&:hover": { color: "rgb(var(--c-fg) / 0.85)" },
      },
      onClick: toggleFind,
      children: Icon({ name: "px-search", size: 15 }),
    });
  };

  // Tree sidebar (left rail) — faithful to v1 .cb-filer-sidebar (bordered,
  // faint accent tint). Holds the reactive Tree (tree.render accessor child).
  const sidebar = () =>
    Box({
      style: {
        flex: "0 0 168px",
        minWidth: 0,
        minHeight: 0,
        display: "flex",
        borderRight: "1px solid rgb(var(--c-accent) / 0.3)",
        background: "rgb(var(--c-accent) / 0.03)",
        padding: "4px 0",
      },
      children: tree.render,
    });

  // Statusbar sidebar toggle (left of the item count) — v1 .cb-filer-sidebar-toggle.
  const sidebarToggle = (): ElementSpec => {
    const open = sidebarOpen();
    return Box({
      role: "button",
      tabIndex: 0,
      "aria-label": open ? "Hide sidebar" : "Show sidebar",
      "data-sidebar-toggle": "",
      "data-active": open ? "" : undefined,
      style: {
        flex: "0 0 auto",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        marginRight: "6px",
        padding: "1px 3px",
        border: 0,
        background: "transparent",
        color: open ? "rgb(var(--c-accent))" : "inherit",
        cursor: "var(--cursor-pointer)",
        "&:hover": { color: "rgb(var(--c-fg) / 0.85)" },
      },
      onClick: () => {
        const next = !sidebarOpen();
        setSidebarOpen(next);
        setPref("sidebar", next ? "1" : "0");
      },
      children: Icon({ name: "px-sidebar", size: 15 }),
    });
  };

  return (
    <Window title="Filer" label={() => pathLabel(path())} width={420} height={320} minWidth={200} minHeight={180} singleton>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Box style={{ display: "flex", gap: "6px", padding: "6px", flex: "0 0 auto" }}>
          <PathBar
            path={() => path()}
            onNavigate={goTo}
            goBack={goBack}
            goForward={goForward}
            goUp={goUp}
            canGoBack={() => idx() > 0}
            canGoForward={() => idx() < hist().length - 1}
            canGoUp={() => path() !== "/"}
          />
          {() => viewToggle()}
          {() => findBtn()}
        </Box>
        {() => find.render()}
        <Box style={{ display: "flex", flexDirection: "row", flex: "1 1 auto", minHeight: 0 }}>
          {() => (sidebarOpen() ? sidebar() : null)}
          <FolderView
            path={() => path()}
            viewMode={() => view()}
            entries={() => find.results()}
            multi
            style={{ flex: "1 1 auto", minWidth: 0 }}
            onOpen={(entry: FolderEntry) => {
              if (entry.type === "folder") goTo(entry.path);
            }}
            onList={(es: FolderEntry[]) => {
              entries = es;
              setCount(es.length);
            }}
            onSelectionChange={(paths: Set<string>) => setSelCount(paths.size)}
            onContextMenu={(entry: FolderEntry | null, x: number, y: number) =>
              entry ? entryMenu(entry, x, y) : bgMenu(x, y)
            }
          />
        </Box>
        <Statusbar selectable>
          {() => sidebarToggle()}
          <Text>{() => status()}</Text>
        </Statusbar>
      </Box>
    </Window>
  );
}
