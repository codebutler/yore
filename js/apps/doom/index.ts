// DOOM — chocolate-doom (cloudflare/doom-wasm) running off-thread
// (PROXY_TO_PTHREAD) in a single yore-window. This is an sdk/gui toolkit app:
// index.ts (lifecycle, DOM-free), view.ts (window UI, DOM-free — the black
// stage host), and doom-window.ts (the DOM-owning canvas + mode-picker + net
// state-machine driver behind the view's `.hostEl()` host). engine.ts (wasm)
// is also a DOM-typed driver; net.js (Trystero + WebSocket polyfill) and
// buzz-bridge.js stay `.js` modules.
//
// The picker has three steps, all inside the same window (root → mp → join);
// network connection only fires when the user clicks Host/Join (or enters the
// join sub-screen). Single-player never touches the network. The classic-script
// SDL glue is shared with ScummVM/TIC-80, so boot claims the emscripten slot
// (see js/emscripten-slot.js) — enforced in the driver.

import { toolkitApp } from "../../gui-app.ts";
import { buildDoomView } from "./view.ts";
import { createDoomDriver, type DoomDriver } from "./doom-window.ts";

export function create() {
  // Held in the create() closure (not module-level) so onQuit can tear the
  // engine + netplay down even after the registry drops the singleton window
  // from appWindows() — toolkitApp's own onQuit iterates appWindows and would
  // miss it, leaking the pthread workers + lobby connection + the held emulator
  // slot. Same reasoning as DOSBox / Tux Racer.
  let driver: DoomDriver | null = null;

  const app = toolkitApp<{ driver: () => DoomDriver }>(
    {
      app: "doom",
      title: "DOOM",
      singleton: true,
      // DOOM launches with `-2` + aspect-correction → 640×480 SDL window.
      // 640 + 2px borders = 642; 480 + 20px titlebar + 2px = 502.
      width: 642,
      height: 502,
      minWidth: 420,
      minHeight: 340,
    },
    (chrome) => {
      const view = buildDoomView(chrome);
      // hostEl runs synchronously — driver is assigned before build returns.
      view.withHost((el) => {
        driver = createDoomDriver(el);
      });
      return { driver: () => driver! };
    },
    {
      // Re-show reveals the mode picker (unless an engine is already booted).
      onShow: (inst) => inst.driver().showPicker(),
    },
  );

  return {
    ...app,
    onQuit(): void {
      void driver?.teardown();
      driver = null;
      app.onQuit();
    },
  };
}
