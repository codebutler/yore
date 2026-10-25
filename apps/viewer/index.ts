// One document per window, keyed by VFS inode so a renamed file keeps its
// window and opening an already visible document raises that window.

import { Menu, type DockLayout, type Window } from "../../sdk/gui/toolkit.ts";
import * as files from "../../sdk/system/files.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { alertDialog, openFileDialog } from "../../sdk/system/dialog.ts";
import type { DocumentCfg } from "../../sdk/system/documents.ts";
import { showWindowGroup, hideWindowGroup, closeWindow } from "../../sdk/system/windows.ts";
import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { buildViewerView } from "./view.ts";
import { mountViewerEngine, type ViewerEngine } from "./engine.ts";
import { mountObjViewer } from "./obj-view.ts";

interface ViewerEntry {
  win: Window;
  engine: Pick<ViewerEngine, "dispose">;
  unfollow: () => void;
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function create() {
  const entries = new Map<string, ViewerEntry>();
  const pending = new Map<string, Promise<void>>();
  // Each PDF window's panels, for the document menu's View submenu.
  const docks = new WeakMap<Window, DockLayout>();
  let retired = false;

  const documentCfg: DocumentCfg = {
    appLabel: "Viewer",
    fileIcon: "px-file-text",
    folderIcon: "px-sunglasses",
    canCreate: false,
    open: (path) => show(path),
    extraMenuItems: (win) => {
      const dock = docks.get(win);
      if (!dock) return [];
      return [new Menu().separator(), new Menu("View").replaceItems(dock.viewMenuItems())];
    },
  };

  async function pickDocument(): Promise<void> {
    const path = await openFileDialog({
      title: "Open Document",
      okLabel: "Open",
      folder: "/",
      fileAccept: ".pdf,.obj",
    });
    if (path && !retired) await show(path);
  }

  async function open(path: string, id: string, format: "pdf" | "obj"): Promise<void> {
    const { win, value } = await mountToolkitInstanceWindow(
      {
        app: "viewer",
        instanceKey: id,
        title: `viewer:${id}`,
        label: basename(path),
        document: documentCfg,
        minimized: true,
        isolated: true,
        width: format === "obj" ? 640 : 880,
        height: format === "obj" ? 420 : 680,
        minWidth: 480,
        minHeight: 360,
      },
      (window) => {
        if (format === "obj") return mountObjViewer(window);
        let engine: ViewerEngine | null = null;
        const view = buildViewerView(window, {
          onPrev: () => engine?.goPrev(),
          onNext: () => engine?.goNext(),
          onZoomOut: () => engine?.zoomOut(),
          onZoomIn: () => engine?.zoomIn(),
          onFind: () => engine?.openFind(),
          onOpen: () => void pickDocument(),
          onPageCommit: (raw) => engine?.commitPageInput(raw),
          onZoomChange: (v) => engine?.onZoomChange(v),
          onOutlineSelect: (key) => engine?.onOutlineSelect(key),
          onSearchInput: (v) => engine?.onSearchInput(v),
          onSearchEnter: (shift) => engine?.onSearchEnter(shift),
          onMatchClick: (key) => engine?.onMatchClick(key),
        });
        docks.set(window, view.dock);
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
      await pickDocument();
      return;
    }
    const file = await files.stat(path);
    if (!file?.id) throw new Error(`Document not found: ${path}`);
    const name = file.origName || file.name || path;
    const format =
      file.mime === "application/pdf"
        ? "pdf"
        : file.mime === "model/obj"
          ? "obj"
          : /\.pdf$/i.test(name)
            ? "pdf"
            : /\.obj$/i.test(name)
              ? "obj"
              : null;
    if (!format) {
      await alertDialog("Viewer opens PDF and OBJ files.", { title: "Can't open" });
      return;
    }
    const existing = entries.get(file.id);
    if (existing) {
      showWindowGroup(existing.win);
      return;
    }
    const inFlight = pending.get(file.id);
    if (inFlight) return inFlight;
    const task = open(path, file.id, format).finally(() => pending.delete(file.id!));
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
