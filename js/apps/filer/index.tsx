// Filer (v2) — the VFS browser, rewritten to the inert-spec model. Composes the
// Phase-2 widgets: PathBar (Back/Forward/Up + breadcrumb/type-a-path) over a
// FolderView (reactive icon grid) over a Statusbar (item / selection count).
// Owns the path-history stack + selection; New Folder + Refresh + Open run
// through the context menu (pc-os/menu) and pc-os/vfs.
//
// SCOPE: browse + select + New Folder (prompt) + Move to Trash (confirm) +
// Open-folder + Find (recursive search) + an icons/list view toggle (persisted
// via pc-os/storage, like v1's localStorage). Folder background / entry context
// menus + drag-INTO-folder move are wired. A window key handler (captureKeyboard
// + pushWindowHandler) serves Ctrl/Cmd+F (Find) and Enter (open selected). The
// left tree sidebar (lazy-loaded VFS folders, ./tree-sidebar.ts) toggles via the
// statusbar button. PC-OS-BLOCKED (need a flagged capability, see
// docs/superpowers/filer-parity-audit.md): opening a FILE in its owning app
// (cross-app file-open seam), Quick Look (host overlay), Get Info (Properties
// window), drag-OUT to host (blob accessor). Faithful to v1 js/apps/filer/.
import { Window, Box, Statusbar, FolderView, PathBar, Icon, Text } from "pc-ui";
import { createSignal, createEffect, onCleanup } from "solid";
import type { FolderEntry, ElementSpec } from "pc-ui";
import { openContextMenu } from "pc-os/menu";
import { mkdir, moveToTrash, move, rename, stat, isWritablePath, list, subscribe, glyphForEntry } from "pc-os/vfs";
import { pushWindowHandler, isTextInput, type KeyEvent } from "pc-os/keyboard";
import { promptDialog, confirmDialog } from "pc-os/dialog";
import { get as getPref, set as setPref } from "pc-os/storage";
import { open as openInOwningApp } from "pc-os/open";
import { createFilerTree } from "./tree-sidebar.ts";
import { createFilerFind } from "./find.ts";

type ViewMode = "icons" | "list";

// ── Move-into-folder (FolderView drop target) ─────────────────────────────────
// Moves dropped VFS paths into a destination folder — the action behind dragging
// a desktop icon (or another file) onto a Filer folder tile. Skips no-op drops
// (into the same folder / into the item's own subtree), refuses read-only
// destinations, and de-collides names ("Name 2", "Name 3", …) like v1's
// dropOnFolder. The FolderView's VFS subscription repaints both panes after.
function basename(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}
function parentOf(p: string): string {
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}
async function uniqueDest(destFolder: string, name: string): Promise<string> {
  const base = (destFolder === "/" ? "" : destFolder) + "/";
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let candidate = base + name;
  let n = 2;
  while (await stat(candidate)) {
    candidate = `${base}${stem} ${n}${ext}`;
    n++;
  }
  return candidate;
}
async function moveIntoFolder(destFolder: string, srcPaths: string[]): Promise<void> {
  if (!isWritablePath(destFolder)) return;
  for (const src of srcPaths) {
    if (src === destFolder || destFolder.startsWith(src + "/")) continue; // self / own subtree
    if (parentOf(src) === destFolder) continue; // already in this folder
    const name = basename(src);
    const direct = (destFolder === "/" ? "" : destFolder) + "/" + name;
    const dst = (await stat(direct)) ? await uniqueDest(destFolder, name) : direct;
    try {
      await move(src, dst);
    } catch (err: unknown) {
      console.error("[filer] move into folder failed", err);
    }
  }
}

export function App() {
  // History stack + cursor — Filer owns history; PathBar reports intent. Opens at
  // the VFS root "/" (the "PC" view — the mount tree Apps/Home/Network/System),
  // matching v1's openFiler("/") default.
  const [hist, setHist] = createSignal<string[]>(["/"]);
  const [idx, setIdx] = createSignal(0);
  const [count, setCount] = createSignal(0);
  const [selCount, setSelCount] = createSignal(0);
  // View mode (icons | list) + folder-tree sidebar visibility — both persist
  // across launches via pc-os/storage (per-app namespaced), matching v1's
  // localStorage. Defaults: icons view, sidebar visible (only an explicit "0"
  // hides it — mirrors v1's filer.sidebar key).
  const [view, setView] = createSignal<ViewMode>(getPref("viewMode") === "list" ? "list" : "icons");
  const setViewMode = (m: ViewMode): void => {
    setView(m);
    setPref("viewMode", m);
  };
  const [sidebarOpen, setSidebarOpen] = createSignal(getPref("sidebar") !== "0");
  // Filer OWNS the directory data + selection — the inert FolderView renders them
  // as controlled props. Each entry is glyph-enriched (pc-os/vfs glyphForEntry)
  // so the inert view draws the glyph as DATA (no registry access of its own).
  // fentries also drives unique New-Folder naming + the item count.
  const [fentries, setFentries] = createSignal<FolderEntry[]>([]);
  const [listErr, setListErr] = createSignal<string | null>(null);
  const [sel, setSel] = createSignal<Set<string>>(new Set());
  const enrich = (es: FolderEntry[]): FolderEntry[] =>
    es.map((e) => ({ ...e, glyph: glyphForEntry(e) }));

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
  // PathBar's typed-path validation (it's inert; Filer owns VFS): true iff the
  // path is an existing folder. A backend error / non-folder / typo → false.
  const isFolder = async (p: string): Promise<boolean> => {
    try {
      // pc-os/vfs.stat re-exports the legacy stat (return typed any).
      // oxlint-disable-next-line typescript/consistent-type-assertions
      const s = (await stat(p)) as { type?: string } | null;
      return !!s && s.type === "folder";
    } catch {
      return false;
    }
  };

  // Open an entry — the shared path behind a double-click (FolderView onOpen) AND
  // Enter on the selected tile (v1 index.js:181-188). A folder navigates; a FILE
  // opens in its owning app via pc-os/open (the host resolves the owner by type +
  // launches it with the path). A type with no registered owner is a no-op.
  const openEntry = (entry: FolderEntry): void => {
    if (entry.type === "folder") goTo(entry.path);
    else void openInOwningApp(entry.path);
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

  // Window key handler (v1 index.js:169-233) — routed through the keyboard broker
  // for THIS window (the Window below sets captureKeyboard + instanceKey="filer",
  // so the broker serves this handler first while Filer is the active window).
  //   - Ctrl/Cmd+F opens Find, AHEAD of the text-input guard so it fires even
  //     when focus is in the path bar / find input (v1 index.js:173-176).
  //   - Enter opens the single selected entry (folder → navigate), same as a
  //     double-click (v1 index.js:181-188).
  // Arrow-key tile nav + Space/Quick Look are separate rows (the latter is
  // pc-os-blocked on a Quick Look host surface).
  const onKey = (e: KeyEvent): boolean => {
    // While an inline rename is in flight, the rename input owns the keyboard
    // (Enter commits, Escape cancels — handled on the input itself). Ignore ALL
    // window accelerators so the committing Enter doesn't ALSO open the renamed
    // file in its owning app (the broker fires in capture phase, before the input
    // clears renamingPath, so this guard still sees the active rename).
    if (renamingPath()) return false;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === "f" || e.key === "F")) {
      find.open();
      return true;
    }
    if (isTextInput(e)) return false;
    // F2 — inline-rename the single selected entry (v1 index.js rename accelerator).
    if (e.key === "F2" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const paths = sel();
      if (paths.size !== 1) return false;
      let only: string | null = null;
      for (const p of paths) { only = p; break; }
      if (!only) return false;
      startRename(only);
      return true;
    }
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const paths = sel();
      if (paths.size !== 1) return false;
      let only: string | null = null;
      for (const p of paths) { only = p; break; }
      const entry = fentries().find((x) => x.path === only);
      if (!entry) return false;
      openEntry(entry);
      return true;
    }
    return false;
  };
  const offKey = pushWindowHandler("filer", onKey);
  onCleanup(() => offKey());

  // Own the VFS listing (moved out of the now-inert FolderView): re-list +
  // re-subscribe on each path change, glyph-enrich, and clear selection on
  // navigate (v1). When Find is open its results override the listing (no path
  // listing, no subscription). A stale-response guard (reqId) keeps a slow list
  // for a previous path from clobbering a newer one — vfs.list returns [] for an
  // empty dir and only THROWS on a real failure, so empty ≠ error.
  let reqId = 0;
  const refetch = async (p: string): Promise<void> => {
    const my = ++reqId;
    let next: FolderEntry[];
    try {
      // pc-os/vfs.list re-exports the legacy lister (return typed any); the VFS
      // contract guarantees the FolderEntry shape.
      // oxlint-disable-next-line typescript/consistent-type-assertions
      next = (await list(p)) as FolderEntry[];
    } catch (err) {
      if (my !== reqId) return;
      console.error(`[filer] vfs.list failed for ${p}`, err);
      setListErr(err instanceof Error ? err.message : String(err));
      setFentries([]);
      setCount(0);
      return;
    }
    if (my !== reqId) return;
    setListErr(null);
    const es = enrich(next);
    setFentries(es);
    setCount(es.length);
  };
  createEffect(() => {
    const override = find.results();
    setSel(new Set());
    setSelCount(0);
    if (override != null) {
      ++reqId; // invalidate any in-flight path refetch so it can't clobber Find
      setListErr(null);
      const es = enrich(override);
      setFentries(es);
      setCount(es.length);
      return;
    }
    const p = path();
    void refetch(p);
    const unsub = subscribe(p, () => void refetch(p));
    onCleanup(() => unsub());
  });

  // New Folder — prompt for a name (defaulting to the first free "untitled
  // folder[ N]" among the current entries), then mkdir. vfs.subscribe re-lists
  // the view (no manual refresh). Cancelling the prompt aborts.
  const newFolder = async (): Promise<void> => {
    const names = new Set(fentries().map((e) => (e.label || e.name).toLowerCase()));
    let suggested = "untitled folder";
    for (let n = 2; names.has(suggested.toLowerCase()); n++) suggested = `untitled folder ${n}`;
    const name = await promptDialog("Folder name:", { title: "New Folder", defaultValue: suggested });
    if (name == null || name === "") return;
    try {
      // Join without a double slash at root ("/" + name → "/name", not "//name").
      await mkdir(path() === "/" ? `/${name}` : `${path()}/${name}`);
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

  // ── Inline rename (v1 startInlineRename) ─────────────────────────────────────
  // FolderView is the editable surface: `renamingPath` (a signal) drives which
  // entry shows an input; `renameVal` is a PLAIN let (not a signal) so the input's
  // value read at (re)mount creates no reactive dep — typing updates it without
  // re-rendering the grid, yet a VFS-subscribe repaint re-mounts the input with the
  // typed text preserved. Commit is guarded on `renamingPath` being non-null so the
  // input's blur (which fires right after Enter/Escape clear it) is a no-op.
  const [renamingPath, setRenamingPath] = createSignal<string | null>(null);
  let renameVal = "";
  const startRename = (p: string): void => {
    const entry = fentries().find((e) => e.path === p);
    if (!entry || !isWritablePath(p)) return;
    renameVal = entry.label || entry.name;
    setRenamingPath(p);
  };
  const commitRename = (): void => {
    const p = renamingPath();
    if (!p) return; // already committed/cancelled (re-entrant blur after Enter/Escape)
    setRenamingPath(null); // clear FIRST so the unmount-blur below no-ops
    const entry = fentries().find((e) => e.path === p);
    const next = renameVal.trim();
    if (!entry || !next || next === (entry.label || entry.name)) return; // no-op rename
    const dir = parentOf(p);
    const dst = (dir === "/" ? "" : dir) + "/" + next;
    void (async () => {
      try {
        await rename(p, dst);
      } catch (err) {
        console.error("[filer] rename failed", err);
      }
    })();
  };
  const cancelRename = (): void => { setRenamingPath(null); };

  const bgMenu = (x: number, y: number): void => {
    // New Folder is the only background action this slice, and it only makes sense
    // where the current folder is writable — at the read-only root (the mount list:
    // Apps/Home/Network/System) mkdir would EROFS, so offer no menu there.
    if (!isWritablePath(path())) return;
    openContextMenu(x, y, [
      { label: "New Folder", icon: "px-folder-plus", onSelect: () => void newFolder() },
    ]);
  };

  const entryMenu = (entry: FolderEntry, x: number, y: number): void => {
    // Open is always available; the write actions are gated on writability —
    // New Folder on the CURRENT folder, Move to Trash on the ENTRY (a read-only
    // mount like /Apps can't be trashed). Omit rather than offer-then-EROFS.
    const items: Parameters<typeof openContextMenu>[2] = [
      {
        label: "Open",
        icon: entry.type === "folder" ? "px-folder" : "px-external-link",
        onSelect: () => openEntry(entry),
      },
    ];
    const canNewFolder = isWritablePath(path());
    const canTrash = isWritablePath(entry.path);
    // Rename needs the entry to be writable (same gate as Trash); v1 offers it in
    // the entry menu + on F2.
    if (canTrash) items.push({ separator: true });
    if (canTrash) items.push({ label: "Rename", icon: "px-edit", onSelect: () => startRename(entry.path) });
    if (canNewFolder || canTrash) items.push({ separator: true });
    if (canNewFolder) items.push({ label: "New Folder", icon: "px-folder-plus", onSelect: () => void newFolder() });
    if (canTrash) items.push({ label: "Move to Trash", icon: "px-trash", onSelect: () => void trashEntry(entry) });
    openContextMenu(x, y, items);
  };

  const status = (): string => {
    // In find mode the count is matches, not folder items (v1 statusbar noun flip).
    const noun = find.isOpen() ? "match" : "item";
    const plural = count() === 1 ? "" : find.isOpen() ? "es" : "s";
    const items = `${count()} ${noun}${plural}`;
    const sc = selCount();
    return sc > 0 ? `${items}, ${sc} selected` : items;
  };

  // List/icons segmented toggle — faithful to css/cb-view-toggle.css (bordered
  // group, 28px transparent icon buttons, accent-wash on the selected one).
  // Reactive: re-renders when `view` changes so the active state tracks.
  const vtBtn = (icon: string, m: ViewMode, label: string, first: boolean): ElementSpec => {
    const active = view() === m;
    return (
      <Box
        role="button"
        tabIndex={0}
        aria-label={label}
        data-view={m}
        data-active={active ? "" : undefined}
        style={{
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
        }}
        onClick={() => setViewMode(m)}
      >
        <Icon name={icon} size={16} />
      </Box>
    );
  };
  const viewToggle = () => (
    <Box
      style={{ display: "flex", flex: "0 0 auto", border: "1px solid rgb(var(--c-accent) / 0.35)", background: "rgb(var(--c-accent) / 0.06)" }}
    >
      {vtBtn("px-bulletlist", "list", "List view", true)}
      {vtBtn("px-grid-2x2", "icons", "Icon view", false)}
    </Box>
  );

  // Find toggle — opens/closes the recursive search bar (v1 .cb-filer-find-btn).
  const findBtn = (): ElementSpec => {
    const active = find.isOpen();
    return (
      <Box
        role="button"
        tabIndex={0}
        aria-label="Find"
        data-find-toggle=""
        data-active={active ? "" : undefined}
        style={{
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
        }}
        onClick={toggleFind}
      >
        <Icon name="px-search" size={15} />
      </Box>
    );
  };

  // Tree sidebar (left rail) — faithful to v1 .cb-filer-sidebar (bordered,
  // faint accent tint). Holds the reactive Tree (tree.render accessor child).
  const sidebar = () => (
    <Box
      style={{
        flex: "0 0 168px",
        minWidth: 0,
        minHeight: 0,
        display: "flex",
        borderRight: "1px solid rgb(var(--c-accent) / 0.3)",
        background: "rgb(var(--c-accent) / 0.03)",
        padding: "4px 0",
      }}
    >
      {tree.render}
    </Box>
  );

  // Statusbar sidebar toggle (left of the item count) — v1 .cb-filer-sidebar-toggle.
  const sidebarToggle = (): ElementSpec => {
    const open = sidebarOpen();
    return (
      <Box
        role="button"
        tabIndex={0}
        aria-label={open ? "Hide sidebar" : "Show sidebar"}
        data-sidebar-toggle=""
        data-active={open ? "" : undefined}
        style={{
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
        }}
        onClick={() => {
          const next = !sidebarOpen();
          setSidebarOpen(next);
          setPref("sidebar", next ? "1" : "0");
        }}
      >
        <Icon name="px-sidebar" size={15} />
      </Box>
    );
  };

  return (
    <Window title="Filer" label={() => pathLabel(path())} width={420} height={320} minWidth={200} minHeight={180} singleton instanceKey="filer" captureKeyboard>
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
            validateFolder={isFolder}
          />
          {() => viewToggle()}
          {() => findBtn()}
        </Box>
        {() => find.render()}
        <Box style={{ display: "flex", flexDirection: "row", flex: "1 1 auto", minHeight: 0 }}>
          {() => (sidebarOpen() ? sidebar() : null)}
          <FolderView
            entries={() => fentries()}
            selected={() => sel()}
            viewMode={() => view()}
            error={() => listErr()}
            multi
            style={{ flex: "1 1 auto", minWidth: 0 }}
            onOpen={(entry: FolderEntry) => openEntry(entry)}
            onSelectionChange={(paths: Set<string>) => {
              setSel(paths);
              setSelCount(paths.size);
            }}
            onContextMenu={(entry: FolderEntry | null, x: number, y: number) =>
              entry ? entryMenu(entry, x, y) : bgMenu(x, y)
            }
            onDropEntry={(target: FolderEntry, paths: string[]) => {
              void moveIntoFolder(target.path, paths);
            }}
            renamingPath={() => renamingPath()}
            renameValue={() => renameVal}
            onRenameInput={(v: string) => { renameVal = v; }}
            onRenameCommit={() => commitRename()}
            onRenameCancel={() => cancelRename()}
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
