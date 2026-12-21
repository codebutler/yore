// TIC-80 — the nesbox fantasy console, official Emscripten build vendored under
// vendor/tic80/. Single yore-window that boots straight into the TIC-80 console.
// This is an sdk/gui toolkit app: index.ts (lifecycle, DOM-free), view.ts
// (window UI, DOM-free — just the letterboxed stage widget), and tic80-window.ts
// (the retained window/canvas + boot/reboot driver). engine.ts (worker +
// servicer + retained input/audio bridge) + tic80-worker.ts (the engine worker)
// round it out.
//
// The console's filesystem IS the VFS folder /Home/TIC-80, live: TIC-80's
// persist dir is a VFSFS mount serviced by engine.ts (#660), so carts read/write
// straight through. Opening a .tic cartridge routes to openFile, which reboots
// the runtime and loads+runs the cart. The classic-script SDL glue
// is shared with DOOM/ScummVM, so boot claims the emscripten slot (see
// sdk/platform/emscripten-slot.ts) — enforced in the driver's boot().

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildTic80View } from "./view.ts";
import { createTic80Driver, type Tic80Driver } from "./tic80-window.ts";

interface Tic80Dependencies {
  readonly toolkitApp: typeof toolkitApp;
  readonly buildView: typeof buildTic80View;
  readonly createDriver: typeof createTic80Driver;
}

export function create(
  context: AppFactoryContext,
  dependencies: Tic80Dependencies = {
    toolkitApp,
    buildView: buildTic80View,
    createDriver: createTic80Driver,
  },
) {
  // Held in the create() closure (not module-level) so openFile / onQuit reach
  // the live driver without touching the DOM, and so teardown runs even after
  // the registry drops the singleton window from appWindows() (toolkitApp's own
  // onQuit iterates appWindows and would miss it — leaking the emulator + a
  // half-flushed VFS mirror + the held emulator slot). Same reasoning as DOSBox.
  let driver: Tic80Driver | null = null;
  let pendingFileOpen = 0;

  const app = dependencies.toolkitApp<{ driver: () => Tic80Driver }>(
    context,
    {
      app: "tic80",
      title: "TIC-80",
      singleton: true,
      // Body is locked to TIC-80's full 256×144 frame ratio (aspectBody) so the
      // picture always fills it edge to edge — freeform height would letterbox
      // or squash. Default 3× (768×432) stated as the body itself, so the
      // window system measures the chrome around it.
      aspectBody: "256/144",
      contentWidth: 768,
      contentHeight: 432,
      minWidth: 258,
      minHeight: 165,
    },
    (window) => {
      const view = dependencies.buildView(window);
      const createdDriver = dependencies.createDriver(view.host, (handler) => {
        view.onTouchKey(handler);
      });
      driver = createdDriver;
      return { driver: () => createdDriver };
    },
    {
      onShow: (inst) => {
        if (pendingFileOpen > 0) return;
        void inst.driver().boot();
      },
    },
  );

  return {
    ...app,
    async openFile(entry: { path?: string } | null | undefined): Promise<void> {
      if (!entry?.path) return;
      pendingFileOpen += 1;
      try {
        await app.show();
        await driver?.openFile(entry);
      } finally {
        pendingFileOpen = Math.max(0, pendingFileOpen - 1);
      }
    },
    async onQuit(): Promise<void> {
      const closing = driver;
      driver = null;
      await closing?.teardown();
      await app.onQuit();
    },
  };
}
