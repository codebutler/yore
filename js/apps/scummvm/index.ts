// ScummVM — upstream emscripten port in a single yore-window. This is an sdk/gui
// toolkit app: index.ts (lifecycle, DOM-free), view.ts (window UI, DOM-free —
// the black stage host), and scummvm-window.ts (the DOM-owning wasm host driver
// behind the view's `.hostEl()` host). engine.ts is also a DOM-typed driver;
// scummvm-worker.js / games.js stay `.js` modules.
//
// Launching the app boots straight into ScummVM's own launcher GUI with the
// three bundled freeware games registered (engine.ts seeds the ini), so quitting
// a game returns to the launcher — no custom picker. The classic-script SDL glue
// is shared with DOOM/TIC-80, so boot claims the emscripten slot (see
// js/emscripten-slot.js) — enforced in the driver's boot().

import { toolkitApp } from "../../gui-app.ts";
import { buildScummvmView } from "./view.ts";
import { createScummvmDriver, type ScummvmDriver } from "./scummvm-window.ts";

export function create() {
  // Held in the create() closure (not module-level) so onQuit can tear the
  // engine down even after the registry drops the singleton window from
  // appWindows() — toolkitApp's own onQuit iterates appWindows and would miss
  // it, leaking the wasm worker + the held emulator slot. Same reasoning as
  // DOSBox / Tux Racer.
  let driver: ScummvmDriver | null = null;

  const app = toolkitApp<{ driver: () => ScummvmDriver }>(
    {
      app: "scummvm",
      title: "ScummVM",
      singleton: true,
      // 640×480 stage + 1px borders / 20px titlebar — same math as DOOM.
      width: 642,
      height: 502,
      minWidth: 420,
      minHeight: 340,
    },
    (chrome) => {
      const view = buildScummvmView(chrome);
      // hostEl runs synchronously — driver is assigned before build returns.
      view.withHost((el) => {
        driver = createScummvmDriver(el);
      });
      return { driver: () => driver! };
    },
    {
      onShow: (inst) => void inst.driver().boot(),
    },
  );

  return {
    ...app,
    onQuit(): void {
      try {
        driver?.teardown();
      } catch (e) {
        console.warn("[scummvm] teardown failed:", e);
      }
      driver = null;
      app.onQuit();
    },
  };
}
