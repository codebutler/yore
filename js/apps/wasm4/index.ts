// WASM-4 — the open-source fantasy console (wasm4.org, ISC license), vendored
// under vendor/wasm4/. Single yore-window. This is an sdk/gui toolkit app:
// index.ts (lifecycle, DOM-free), view.ts (window UI, DOM-free — one host Box),
// and wasm4-window.ts (the DOM-owning launcher+player driver behind the view's
// `.hostEl()` host). Same split as Cam / ClassiCube.
//
// Shows a searchable 143-game catalog; clicking a game fetches its .wasm from
// wasm4.org and boots it in the vendored <wasm4-app> Lit runtime. "Open from
// Files" (toolbar + file-opener) loads any .wasm from the VFS instead.

import { toolkitApp } from "../../gui-app.ts";
import { buildWasm4View } from "./view.ts";
import { createWasm4Driver, type Wasm4Driver } from "./wasm4-window.ts";

export function create() {
  // Held in the create() closure (not module-level) so openFile / onQuit reach
  // the live driver without touching the DOM, and so teardown runs even after
  // the registry drops the singleton window from appWindows(). Same reasoning as
  // ClassiCube.
  let driver: Wasm4Driver | null = null;

  const app = toolkitApp<{ driver: () => Wasm4Driver }>(
    {
      app: "wasm4",
      title: "WASM-4",
      singleton: true,
      // Lock body to 1:1 so the 160×160 canvas fills it uniformly. 3× native
      // (480×480 body) + yore-window chrome (borders + titlebar).
      aspectBody: "1/1",
      width: 484,
      height: 505,
      minWidth: 164,
      minHeight: 185,
    },
    (chrome) => {
      const view = buildWasm4View(chrome);
      // hostEl runs synchronously — driver is assigned before build returns.
      view.withHost((el) => {
        driver = createWasm4Driver(el);
      });
      return { driver: () => driver! };
    },
  );

  return {
    ...app,
    async openFile(entry: { path?: string } | null | undefined): Promise<void> {
      if (!entry?.path) return;
      await app.show();
      await driver?.openFile(entry);
    },
    onQuit(): void {
      try {
        driver?.teardown();
      } catch (e) {
        console.warn("[wasm4] teardown failed:", e);
      }
      driver = null;
      app.onQuit();
    },
  };
}
