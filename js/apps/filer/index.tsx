// Filer (v2) — the VFS browser, rewritten to the inert-spec model. Composes the
// Phase-2 widgets: PathBar (Back/Forward/Up + breadcrumb/type-a-path) over a
// FolderView (reactive icon grid) over a Statusbar (item / selection count).
// Owns the path-history stack + selection; New Folder + Refresh + Open run
// through the context menu (pc-os/menu) and pc-os/vfs.
//
// SCOPE (this slice): browse + select + New Folder + Refresh + Open-folder. The
// folder background / entry context menus are wired. DEFERRED until the Dialog
// facade + cross-app file-open land (noted): Rename, Delete (needs a confirm),
// Get Info, opening a FILE in its owning app, the tree sidebar, Find, view-mode
// toggle (list/table), drag/drop. Faithful to v1 js/apps/filer/ + js/folder-view.js.
import { Window, Box, Text, Statusbar, FolderView, PathBar, createSignal } from "pc-ui";
import type { FolderEntry } from "pc-ui";
import { openContextMenu } from "pc-os/menu";
import { mkdir, moveToTrash } from "pc-os/vfs";
import { promptDialog, confirmDialog } from "pc-os/dialog";

export function App() {
  // History stack + cursor — Filer owns history; PathBar reports intent.
  const [hist, setHist] = createSignal(["/Home"]);
  const [idx, setIdx] = createSignal(0);
  const [count, setCount] = createSignal(0);
  const [selCount, setSelCount] = createSignal(0);
  // Current listing — kept for unique New-Folder naming (FolderView owns the
  // fetch; onList hands us the sorted entries each refresh).
  let entries: FolderEntry[] = [];

  const path = (): string => (hist() as string[])[idx() as number];

  const goTo = (p: string): void => {
    if (p === path()) return;
    const h = (hist() as string[]).slice(0, (idx() as number) + 1);
    h.push(p);
    setHist(h);
    setIdx(h.length - 1);
  };
  const goBack = (): void => {
    if ((idx() as number) > 0) setIdx((idx() as number) - 1);
  };
  const goForward = (): void => {
    if ((idx() as number) < (hist() as string[]).length - 1) setIdx((idx() as number) + 1);
  };
  const goUp = (): void => {
    const p = path();
    const i = p.lastIndexOf("/");
    if (i > 0) goTo(p.slice(0, i));
  };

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
      { label: "New Folder", icon: "px-folder-plus", onClick: () => void newFolder() },
    ]);
  };

  const entryMenu = (entry: FolderEntry, x: number, y: number): void => {
    openContextMenu(x, y, [
      {
        label: "Open",
        icon: entry.type === "folder" ? "px-folder" : "px-external-link",
        onClick: () => {
          if (entry.type === "folder") goTo(entry.path);
        },
      },
      { separator: true },
      { label: "New Folder", icon: "px-folder-plus", onClick: () => void newFolder() },
      { label: "Move to Trash", icon: "px-trash", onClick: () => void trashEntry(entry) },
    ]);
  };

  const status = (): string => {
    const items = `${count()} item${(count() as number) === 1 ? "" : "s"}`;
    const sc = selCount() as number;
    return sc > 0 ? `${items}, ${sc} selected` : items;
  };

  return (
    <Window title="Filer" width={520} height={400} singleton>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Box style={{ display: "flex", padding: "6px", flex: "0 0 auto" }}>
          <PathBar
            path={() => path()}
            onNavigate={goTo}
            goBack={goBack}
            goForward={goForward}
            goUp={goUp}
            canGoBack={() => (idx() as number) > 0}
            canGoForward={() => (idx() as number) < (hist() as string[]).length - 1}
            canGoUp={() => path() !== "/"}
          />
        </Box>
        <FolderView
          path={() => path()}
          multi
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
        <Statusbar selectable>
          <Text>{() => status()}</Text>
        </Statusbar>
      </Box>
    </Window>
  );
}
