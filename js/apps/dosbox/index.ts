// DOSBox — DOSBox (MS-DOS emulator) compiled to wasm via js-dos 6.22, vendored
// under vendor/dosbox/. Single yore-window. This is an sdk/gui toolkit app:
// index.ts (lifecycle, DOM-free), view.ts (window UI, DOM-free — the black
// canvas stage), dosbox-window.ts (DOM-free stage/overlay builder behind the
// view's `.hostEl()` host, on `sdk/platform/engine-host.ts`'s `EngineHost`),
// and engine.ts (also DOM-free — the off-thread boot/input state machine).
// Same `EngineHost` split as DOOM.
//
// Start-menu launch mounts a persistent C: drive backed by /Home/Library/DOS
// (mirrored live both ways). Opening a DOS program routes to openFile, which
// boots a transient C: with just that file — no write-through — so the persistent
// boot must be suppressed for that path (see suppressAutoBoot below).

import { toolkitApp } from "../../gui-app.ts";
import { buildDosboxView } from "./view.ts";
import { createDosboxDriver, type DosboxDriver } from "./dosbox-window.ts";

export function create() {
  // Held in the create() closure (not module-level) so openFile / onQuit reach
  // the live driver without touching the DOM, and so teardown runs even after
  // the registry drops the singleton window from appWindows() (toolkitApp's own
  // onQuit iterates appWindows and would miss it — leaking the emulator + a
  // half-flushed VFS mirror). Same reasoning as ClassiCube.
  let driver: DosboxDriver | null = null;
  // openFile shows the window but wants a TRANSIENT boot, not the default
  // persistent boot onShow would kick off — this gates that auto-boot.
  let suppressAutoBoot = false;

  const app = toolkitApp<{ driver: () => DosboxDriver }>(
    {
      app: "dosbox",
      title: "DOSBox",
      singleton: true,
      // 640×400 canvas + borders + titlebar → snug content fit.
      width: 642,
      height: 422,
    },
    (chrome) => {
      const view = buildDosboxView(chrome);
      // hostEl runs synchronously — driver is assigned before build returns.
      view.withHost((el) => {
        driver = createDosboxDriver(el, { setTitle: (t) => chrome.setTitle(t) });
      });
      return { driver: () => driver! };
    },
    {
      onShow: () => {
        if (!suppressAutoBoot) void driver?.showDefault();
      },
    },
  );

  return {
    ...app,
    async openFile(entry: { path?: string } | null | undefined): Promise<void> {
      if (!entry?.path) return;
      suppressAutoBoot = true;
      try {
        await app.show();
      } finally {
        suppressAutoBoot = false;
      }
      await driver?.openFile(entry);
    },
    onQuit(): void {
      void driver?.teardown();
      driver = null;
      app.onQuit();
    },
  };
}
