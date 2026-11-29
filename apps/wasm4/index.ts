// WASM-4 — the open-source fantasy console (wasm4.org, ISC license), vendored
// under vendor/wasm4/. Single yore-window. This is an sdk/gui toolkit app:
// index.ts (lifecycle, DOM-free), view.ts (retained window UI),
// and wasm4-window.ts (the DOM-free file/VFS driver behind the retained
// Canvas player). Same split as Cam / ClassiCube.
//
// Shows a searchable 143-game catalog; clicking a game fetches its .wasm from
// wasm4.org and boots it in the host-neutral cartridge worker. "Open Cartridge…"
// (a window command, ⌘O) and the file-opener load any .wasm from the VFS
// instead. Save/Load/Restart/Launcher are toolbar commands; the screenshot and
// disk tools live in the title palette.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildWasm4View } from "./view.ts";
import { createWasm4Driver, type Wasm4Driver } from "./wasm4-window.ts";

export function create(context: AppFactoryContext) {
  // Held in the create() closure (not module-level) so openFile / onQuit reach
  // the live driver without touching the DOM, and so teardown runs even after
  // the registry drops the singleton window from appWindows(). Same reasoning as
  // ClassiCube.
  let driver: Wasm4Driver | null = null;

  const app = toolkitApp<{ driver: () => Wasm4Driver }>(
    context,
    {
      app: "wasm4",
      title: "WASM-4",
      singleton: true,
      // Lock body to 1:1 so the 160×160 canvas fills it uniformly. 3× native
      // (480×480 body), stated as the body itself — the old 484×505 frame
      // constants made it 482×484, neither 480 nor square.
      aspectBody: "1/1",
      contentWidth: 480,
      contentHeight: 480,
      minWidth: 164,
      minHeight: 185,
    },
    (window) => {
      const view = buildWasm4View(window);
      const createdDriver = createWasm4Driver(view, window);
      driver = createdDriver;
      return { driver: () => createdDriver };
    },
  );

  return {
    ...app,
    async openFile(entry: { path?: string } | null | undefined): Promise<void> {
      if (!entry?.path) return;
      await app.show();
      await driver?.openFile(entry);
    },
    onQuit() {
      driver = null;
      return app.onQuit();
    },
  };
}
