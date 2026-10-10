// One PDF per document window, keyed by VFS inode so a renamed file keeps its
// window and opening an already visible PDF raises that window.

import type { Window } from "../../sdk/gui/toolkit.ts";
import * as files from "../../sdk/system/files.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { alertDialog, openFileDialog } from "../../sdk/system/dialog.ts";
import type { DocumentCfg } from "../../sdk/system/documents.ts";
import { showWindowGroup, hideWindowGroup, closeWindow } from "../../sdk/system/windows.ts";
import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { buildViewerView } from "./view.ts";
import { mountViewerEngine, type ViewerEngine } from "./engine.ts";

interface ViewerEntry {
  win: Window;
  engine: ViewerEngine;
  unfollow: () => void;
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function create() {
  const entries = new Map<string, ViewerEntry>();
  const pending = new Map<string, Promise<void>>();
  let retired = false;

  const documentCfg: DocumentCfg = {
    appLabel: "Viewer",
    fileIcon: "px-file-text",
    folderIcon: "px-sunglasses",
    canCreate: false,
    open: (path) => show(path),
  };

  async function pickPdf(): Promise<void> {
    const path = await openFileDialog({
      title: "Open PDF",
      okLabel: "Open",
      folder: "/",
      fileAccept: ".pdf",
    });
    if (path && !retired) await show(path);
  }

  async function open(path: string, id: string): Promise<void> {
    const { win, value } = await mountToolkitInstanceWindow(
      {
        app: "viewer",
        instanceKey: id,
        title: `viewer:${id}`,
        label: basename(path),
        document: documentCfg,
        minimized: true,
        isolated: true,
        width: 880,
        height: 680,
        minWidth: 480,
        minHeight: 360,
      },
      (window) => {
        let engine: ViewerEngine | null = null;
        const view = buildViewerView(window, {
          onToggleSidebar: () => engine?.toggleSidebar(),
          onPrev: () => engine?.goPrev(),
          onNext: () => engine?.goNext(),
          onZoomOut: () => engine?.zoomOut(),
          onZoomIn: () => engine?.zoomIn(),
          onFind: () => engine?.openFind(),
          onOpen: () => void engine?.openViaPicker(),
          onPageCommit: (raw) => engine?.commitPageInput(raw),
          onZoomChange: (v) => engine?.onZoomChange(v),
          onTabChange: (v) => engine?.onTabChange(v),
          onOutlineSelect: (key) => engine?.onOutlineSelect(key),
          onSearchInput: (v) => engine?.onSearchInput(v),
          onSearchEnter: (shift) => engine?.onSearchEnter(shift),
          onMatchClick: (key) => engine?.onMatchClick(key),
        });
        engine = mountViewerEngine(window, view, show);
        return engine;
      },
    );
    if (retired) {
      value.dispose();
      await closeWindow(win);
      return;
    }
    const unfollow = followById(files, id, {
      onPath: (next) => {
        if (next) win.title(basename(next));
      },
      onGone: () => void closeWindow(win),
    });
    const entry = { win, engine: value, unfollow };
    entries.set(id, entry);
    win.own(() => {
      unfollow();
      value.dispose();
      if (entries.get(id) === entry) entries.delete(id);
    });
    await value.loadPath(path);
    showWindowGroup(win);
  }

  async function show(path?: string): Promise<void> {
    if (retired) return;
    if (!path) {
      if (entries.size) {
        for (const entry of entries.values()) showWindowGroup(entry.win);
        return;
      }
      await pickPdf();
      return;
    }
    const file = await files.stat(path);
    if (!file?.id) throw new Error(`PDF not found: ${path}`);
    if (file.mime !== "application/pdf" && !/\.pdf$/i.test(file.origName || file.name || path)) {
      await alertDialog("That file isn't a PDF.", { title: "Can't open" });
      return;
    }
    const existing = entries.get(file.id);
    if (existing) {
      showWindowGroup(existing.win);
      return;
    }
    const inFlight = pending.get(file.id);
    if (inFlight) return inFlight;
    const task = open(path, file.id).finally(() => pending.delete(file.id!));
    pending.set(file.id, task);
    return task;
  }

  return {
    show,
    openFile: (entry: { path?: string } | null | undefined) =>
      entry?.path ? show(entry.path) : Promise.resolve(),
    hide: () => {
      for (const entry of entries.values()) hideWindowGroup(entry.win);
    },
    isVisible: () => [...entries.values()].some(({ win }) => !win.isClosed() && !win.isMinimized()),
    onQuit: () => {
      retired = true;
      for (const entry of entries.values()) {
        entry.unfollow();
        entry.engine.dispose();
      }
    },
  };
}
