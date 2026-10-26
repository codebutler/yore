// Archiver — WinRAR-inspired archive opener, ported to the sdk/gui toolkit
// (epic #420 Wave 2). Like Filer (the Wave 2 instanceKey reference), each
// opened archive gets its own window keyed by inode, so this file has no
// `create()` factory: the module itself is the registry's instance. This
// file is DOM-free (windowing goes through mountToolkitInstanceWindow, the
// rest through store.ts/view.ts — see the no-DOM gate, tsconfig.nodom.json).
// There is no dom-host.js: the instance-window mount here has zero real DOM
// ops (it's pure seam plumbing — mountToolkitInstanceWindow/showWindowGroup/
// vfs.stat/on(TOPIC_BEFORE_CLOSE)), so it belongs directly in this file
// rather than behind a DOM-boundary module.

import { mountToolkitInstanceWindow, onWindowClose } from "../../sdk/system/windows/toolkit-app.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import { showWindowGroup, hideWindowGroup, closeWindow } from "../../sdk/system/windows.ts";
import { activateWindow } from "../../sdk/system/windows/internal/index.ts";
import { stat as vfsStat } from "../../sdk/system/files.ts";
import {
  chooseDocument,
  launchDocumentDialog,
  noteDocumentRecent,
  type DocumentCfg,
} from "../../sdk/system/documents.ts";
import { ARCHIVE_EXTS } from "./manifest.ts";
import { createArchiverStore } from "./store.ts";
import { buildArchiverView } from "./view.ts";

// What the document dialog offers: archives only, nothing to create.
const archiverDocuments: DocumentCfg = {
  appLabel: "Archiver",
  fileIcon: "px-archive",
  canCreate: false,
  fileAccept: ARCHIVE_EXTS.map((ext) => `.${ext}`).join(","),
  open: (path) => openArchiver(path),
};

// Open `path` (a VFS path to an archive file) in its own Archiver window, or
// the document dialog when `path` is omitted (a Start-menu launch): an
// Archiver window always shows an archive. Re-uses an existing window for
// the same archive file (matched by inode via mountToolkitInstanceWindow's
// instanceKey cache).
async function openArchiver(path?: string): Promise<unknown> {
  if (!path) return launchDocumentDialog("archiver", archiverDocuments);
  const file = await vfsStat(path).catch(() => null);
  const instanceKey = `arc:${file ? file.id : path}`;

  // NOTE: ToolkitInstanceWindowOpts has no minWidth/minHeight (unlike
  // ToolkitWindowOpts) — a small parity gap vs. the classic's 380×240
  // floor; the window is resizable smaller than before until the toolkit
  // bridge grows that field.
  const { win, value: instance } = await mountToolkitInstanceWindow(
    {
      app: "archiver",
      instanceKey,
      title: "Archiver",
      width: 660,
      height: 480,
    },
    (window) => {
      const s = createArchiverStore(window, () =>
        chooseDocument(archiverDocuments, { parent: window }),
      );
      s.setOnTitle((name: string) => window.title(name));
      const view = buildArchiverView(window, s);
      return { store: s, view };
    },
  );

  // Lifecycle: the × destroys the window by default — free the archive
  // handle + any preview blob URL just before it goes. onWindowClose is
  // idempotent per window, so a cache-hit re-open of the same instanceKey
  // never double-subscribes.
  onWindowClose(win, () => {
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
  noteDocumentRecent(archiverDocuments, path);
  activateWindow(win);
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
