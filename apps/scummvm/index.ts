// ScummVM — upstream emscripten port in a single yore-window. This is an sdk/gui
// toolkit app: index.ts (lifecycle, DOM-free), view.ts (retained window UI),
// and scummvm-window.ts (retained canvas + boot lifecycle). engine.ts drives
// the worker through retained Canvas commands/events; scummvm-worker.ts /
// games.ts stay worker/program modules.
//
// Launching the app boots straight into ScummVM's own launcher GUI with the
// three bundled freeware games registered (engine.ts seeds the ini), so quitting
// a game returns to the launcher — no custom picker. The classic-script SDL glue
// is shared with DOOM/TIC-80, so boot claims the emscripten slot (see
// sdk/platform/emscripten-slot.ts) — enforced in the driver's boot().

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildScummvmView } from "./view.ts";
import { createScummvmDriver, type ScummvmDriver } from "./scummvm-window.ts";

export function create(context: AppFactoryContext) {
  // Held in the create() closure (not module-level) so onQuit can tear the
  // engine down even after the registry drops the singleton window from
  // appWindows() — toolkitApp's own onQuit iterates appWindows and would miss
  // it, leaking the wasm worker + the held emulator slot. Same reasoning as
  // DOSBox / Tux Racer.
  let driver: ScummvmDriver | null = null;

  const app = toolkitApp<{ driver: () => ScummvmDriver }>(
    context,
    {
      app: "scummvm",
      title: "ScummVM",
      singleton: true,
      // The 640×480 stage IS the body; the window system measures its own
      // titlebar/borders (the old 642×502 frame constants were a pixel out).
      contentWidth: 640,
      contentHeight: 480,
      minWidth: 420,
      minHeight: 340,
    },
    (window) => {
      const view = buildScummvmView(window);
      const createdDriver = createScummvmDriver(view.host, window);
      driver = createdDriver;
      return { driver: () => createdDriver };
    },
    {
      onShow: (inst) => void inst.driver().boot(),
    },
  );

  return {
    ...app,
    async onQuit(): Promise<void> {
      try {
        await driver?.teardown();
      } catch (e) {
        console.warn("[scummvm] teardown failed:", e);
      }
      driver = null;
      await app.onQuit();
    },
  };
}
