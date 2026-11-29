// DOSBox — DOSBox (MS-DOS emulator) compiled to wasm via js-dos 6.22, vendored
// under vendor/dosbox/. Single yore-window. This is an sdk/gui toolkit app:
// index.ts (lifecycle), view.ts (retained window UI), dosbox-window.ts
// (retained Canvas + overlay composition), and engine.ts (the off-thread
// boot/input state machine driven through retained Canvas commands/events).
//
// Start-menu launch mounts a persistent C: drive backed by /Home/Library/dosbox
// (mirrored live both ways). Opening a DOS program routes to openFile, which
// boots a transient C: with just that file — no write-through — so the persistent
// boot must be suppressed for that path (see suppressAutoBoot below).

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildDosboxView } from "./view.ts";
import { createDosboxDriver, type DosboxDriver } from "./dosbox-window.ts";

export function create(context: AppFactoryContext) {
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
    context,
    {
      app: "dosbox",
      title: "DOSBox",
      singleton: true,
      // 640×400 canvas + borders + titlebar → snug content fit.
      width: 642,
      height: 422,
    },
    (window) => {
      const view = buildDosboxView(window);
      const createdDriver = createDosboxDriver(view.host, window);
      driver = createdDriver;
      return { driver: () => createdDriver };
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
    async onQuit(): Promise<void> {
      const closing = driver;
      driver = null;
      await closing?.teardown();
      await app.onQuit();
    },
  };
}
