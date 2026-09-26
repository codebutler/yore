// Viewer — a PDF document viewer, ported to the sdk/gui toolkit (epic #420
// Wave 2). Single window (singleton, like the classic): opening another PDF
// retargets the one window. Lifecycle-only here — the reactive window is
// view.ts, while render-engine.ts drives renderer-owned semantic PDF page and
// thumbnail surfaces. Both app modules stay DOM-free; pdf.js canvas/text-layer
// and observer ownership ends at sdk/platform/vendors/pdfjs.ts.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildViewerView, type ViewerViewHandle } from "./view.ts";
import { mountViewerEngine, type ViewerEngine } from "./render-engine.ts";

interface ViewerInstance {
  view: ViewerViewHandle;
  engine: ViewerEngine;
}

export function create(context: AppFactoryContext) {
  const app = toolkitApp<ViewerInstance>(
    context,
    {
      app: "viewer",
      title: "Viewer",
      singleton: true,
      width: 880,
      height: 680,
      minWidth: 480,
      minHeight: 360,
    },
    (window) => {
      // Deferred binding: the view's handlers need the engine, and the
      // engine needs the view's signals/host elements — build the view
      // first with thin handler wrappers that close over `engine`, then
      // wire the engine against it (same pattern as Filer's dom-host.js
      // `let win = null; let view = null;`).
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
        onOutlineSelect: (id) => engine?.onOutlineSelect(id),
        onSearchInput: (v) => engine?.onSearchInput(v),
        onSearchEnter: (shift) => engine?.onSearchEnter(shift),
        onMatchClick: (k) => engine?.onMatchClick(k),
      });
      engine = mountViewerEngine(window, view);
      return { view, engine };
    },
    {
      onQuit: ({ engine }) => engine.dispose(),
    },
  );

  // `show` takes an optional VFS path (classic's `show(path)` contract) —
  // toolkitApp's own `show()` takes none, so wrap it: mount/reveal the
  // singleton window first, then load the path into the now-active instance.
  async function show(path?: string): Promise<void> {
    await app.show();
    if (path) {
      const active = app.active();
      if (active) await active.engine.loadPath(path);
    }
  }

  function openFile(entry: { path?: string } | null | undefined): Promise<void> {
    return show(entry?.path);
  }

  return { show, hide: app.hide, isVisible: app.isVisible, openFile, onQuit: app.onQuit };
}
