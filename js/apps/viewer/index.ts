// Viewer — a PDF document viewer, ported to the sdk/gui toolkit (epic #420
// Wave 2). Single window (singleton, like the classic): opening another PDF
// retargets the one window. Lifecycle-only here — the reactive chrome is
// view.ts, the pdf.js/canvas/IntersectionObserver rendering engine is
// dom-host.js (both DOM-bound per the porting playbook, so this file stays
// thin and DOM-free — the no-DOM gate, tsconfig.nodom.json).

import { toolkitApp } from "../../gui-app.ts";
import { buildViewerView, type ViewerViewHandle } from "./view.ts";
import { wireViewerEngine } from "./dom-host.js";

interface ViewerEngine {
  loadPath(path: string): Promise<void>;
  openViaPicker(): Promise<void>;
  toggleSidebar(): void;
  onTabChange(val: string): void;
  openFind(): void;
  zoomIn(): void;
  zoomOut(): void;
  goPrev(): void;
  goNext(): void;
  commitPageInput(raw: string): void;
  onZoomChange(val: string): void;
  onOutlineSelect(id: string): void;
  onSearchInput(v: string): void;
  onSearchEnter(shift: boolean): void;
  onMatchClick(k: number): void;
  dispose(): void;
}

interface ViewerInstance {
  view: ViewerViewHandle;
  engine: ViewerEngine;
}

export function create() {
  const app = toolkitApp<ViewerInstance>(
    {
      app: "viewer",
      title: "Viewer",
      singleton: true,
      width: 880,
      height: 680,
      minWidth: 480,
      minHeight: 360,
    },
    (chrome) => {
      // Deferred binding: the view's handlers need the engine, and the
      // engine needs the view's signals/host elements — build the view
      // first with thin handler wrappers that close over `engine`, then
      // wire the engine against it (same pattern as Filer's dom-host.js
      // `let win = null; let view = null;`).
      let engine: ViewerEngine | null = null;
      const view = buildViewerView(chrome, {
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
      engine = wireViewerEngine(chrome, view) as ViewerEngine;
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
