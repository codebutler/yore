// Archiver — WinRAR-inspired archive opener. Each opened archive is a
// document window keyed by its inode (the shared titlebar menu, recents and
// rename-follow come from sdk/system/documents.ts, like Viewer's). This
// module has no `create()` factory: it is itself the registry's instance,
// and every window's state lives in its own store (store.ts) and view
// (view.ts). DOM-free, like every app file.

import { mountToolkitInstanceWindow, onWindowClose } from "../../sdk/system/windows/toolkit-app.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import { showWindowGroup, hideWindowGroup, closeWindow } from "../../sdk/system/windows.ts";
import * as files from "../../sdk/system/files.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { launchDocumentDialog, type DocumentCfg } from "../../sdk/system/documents.ts";
import { ARCHIVE_EXTS } from "./manifest.ts";
import { createArchiverStore } from "./store.ts";
import { buildArchiverView } from "./view.ts";

// The document window's titlebar menu (Open…, Recents, Move…, Duplicate) is
// the shared one; the dialog it opens offers archives only, nothing to create.
const archiverDocuments: DocumentCfg = {
  appLabel: "Archiver",
  fileIcon: "px-archive",
  canCreate: false,
  fileAccept: ARCHIVE_EXTS.map((ext) => `.${ext}`).join(","),
  open: (path) => openArchiver(path),
};

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

// Open `path` (a VFS path to an archive file) in its own document window, or
// the document dialog when `path` is omitted (a Start-menu launch): an
// Archiver window always shows an archive. The window is keyed by the
// archive's inode, so opening it again raises that window and a rename
// keeps it.
async function openArchiver(path?: string): Promise<unknown> {
  if (!path) return launchDocumentDialog("archiver", archiverDocuments);
  const file = await files.stat(path).catch(() => null);
  if (!file?.id) {
    await alertDialog(`Can't find "${path}".`, { title: "Archiver" });
    return null;
  }
  const id = file.id;
  // Set when this call builds the window; a window already showing the
  // archive is only raised.
  let built = false;

  // NOTE: ToolkitInstanceWindowOpts has no minWidth/minHeight (unlike
  // ToolkitWindowOpts) — a small parity gap vs. the classic's 380×240
  // floor; the window is resizable smaller than before until the toolkit
  // bridge grows that field.
  const { win, value: instance } = await mountToolkitInstanceWindow(
    {
      app: "archiver",
      instanceKey: id,
      title: `archiver:${id}`,
      label: basename(path),
      document: archiverDocuments,
      isolated: true,
      width: 660,
      height: 480,
    },
    (window) => {
      built = true;
      const store = createArchiverStore(window);
      const view = buildArchiverView(window, store);
      return { store, view };
    },
  );

  if (!built) {
    showWindowGroup(win);
    win.activate();
    return win;
  }

  // Lifecycle: the × destroys the window by default — free the archive
  // handle + any preview blob URL just before it goes, and stop following
  // the file. onWindowClose is idempotent per window, so a cache-hit
  // re-open of the same instanceKey never double-subscribes.
  const unfollow = followById(files, id, {
    onPath: (next) => {
      if (next) win.title(basename(next));
    },
    onGone: () => void closeWindow(win),
  });
  onWindowClose(win, () => {
    unfollow();
    instance.view.dispose();
    instance.store.dispose();
  });

  showWindowGroup(win);
  await instance.store.loadArchive(path);
  // An archive that would not open leaves no empty window behind.
  if (!instance.store.archiveOpen.get()) {
    await closeWindow(win);
    return null;
  }
  win.activate();
  return win;
}

function findVisibleWin() {
  return getAllInstanceWindows("archiver").find((w) => !w.isMinimized()) ?? null;
}

export function show(path?: string): Promise<unknown> {
  return openArchiver(path);
}

export function hide(): void {
  const w = findVisibleWin();
  if (w) hideWindowGroup(w);
}

export function isVisible(): boolean {
  return !!findVisibleWin();
}

// File-handler entry point (manifest secondaryOpens + file-opener routing).
export function openFile(entry: { path?: string } | null | undefined): Promise<unknown> {
  return openArchiver(entry?.path);
}

// File-action plugin hook (manifest `fileActions` → sdk/system/files/internal/file-actions.js).
// The shell offers these verbs from pure manifest data; this runs only when
// the user clicks. "extract" does a headless, no-window smart extraction
// into the archive's own folder — no Archiver window opens.
export async function runFileAction(
  id: string,
  ctx: { entry: { path?: string } | null | undefined },
): Promise<unknown> {
  if (id === "extract") {
    const path = ctx.entry?.path;
    if (!path) return;
    const { extractArchiveInPlace } = await import("./extract.ts");
    return extractArchiveInPlace(path);
  }
  console.warn(`[archiver] unknown file action "${id}"`);
}
