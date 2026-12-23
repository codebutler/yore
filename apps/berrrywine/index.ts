// Wine — runs Windows 98 (Win32 PE) executables via the vendored
// berrry-wine interpreter. One app, two jobs:
//   • a catalog window (Start-menu launch) that browses ~60 demo programs,
//     downloads them on first run, and has an "Open…" button to run a local
//     .exe from your files (catalog-window.ts);
//   • the runner itself (engine.ts).
//
// DOM-free lifecycle (the no-DOM gate): view.ts / catalog-view.ts build the
// window, wine-worker-shell.ts (the DOM driver) owns the canvas/engine and
// drives the guest Worker (worker/guest-main.ts).

import { isAppWindowVisible } from "../../sdk/system/apps.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import { hideWindowGroup } from "../../sdk/system/windows.ts";
import { createCatalog } from "./catalog-window.ts";
import { createEngine, demoOptions, type WineLaunchOptions } from "./engine.ts";
import type { WineEntry } from "./may-start.ts";

export function create() {
  const engine = createEngine();

  const catalog = createCatalog({
    open: async (entry) => {
      await engine.open(entry);
    },
    start: (demo, entry) => engine.open(entry, demoOptions(demo)),
    own: engine.own,
  });

  function hide(): void {
    for (const w of getAllInstanceWindows("berrrywine")) hideWindowGroup(w);
  }

  function isVisible(): boolean {
    return isAppWindowVisible("berrrywine");
  }

  return {
    show: () => catalog.show(),
    hide,
    isVisible,
    openFile: async (entry: WineEntry): Promise<void> => {
      await engine.open(entry);
    },
    /** Published intent: run an exe by VFS path with hints. */
    openExe: (path: string, hints?: WineLaunchOptions) => engine.openPath(path, hints),
    onQuit: () =>
      engine.quit(() => {
        catalog.dispose();
      }),
  };
}
