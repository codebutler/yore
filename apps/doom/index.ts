// DOOM — chocolate-doom (cloudflare/doom-wasm) running off-thread
// (PROXY_TO_PTHREAD) in a single yore-window. This is an sdk/gui toolkit app:
// index.ts (lifecycle, DOM-free), view.ts (window UI, DOM-free — the black
// stage), and doom-window.ts (retained mode picker + net state machine).
// The renderer-injected EngineSurface owns the SDL canvas; engine.ts owns the
// DOM-free wasm boot state. net.ts owns Trystero + the WebSocket polyfill.
//
// The picker has three steps, all inside the same window (root → mp → join);
// network connection only fires when the user clicks Host/Join (or enters the
// join sub-screen). Single-player never touches the network. The classic-script
// SDL glue is shared with ScummVM/TIC-80, so boot claims the emscripten slot
// (see sdk/lib/emscripten/internal/emscripten-slot.js) — enforced in the driver.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildDoomView } from "./view.ts";
import { createDoomDriver, type DoomDriver } from "./doom-window.ts";

export function create(context: AppFactoryContext) {
  // Held in the create() closure (not module-level) so onQuit can tear the
  // engine + netplay down even after the registry drops the singleton window
  // from appWindows() — toolkitApp's own onQuit iterates appWindows and would
  // miss it, leaking the pthread workers + lobby connection + the held emulator
  // slot. Same reasoning as DOSBox / Tux Racer.
  let driver: DoomDriver | null = null;

  const app = toolkitApp<{ driver: () => DoomDriver }>(
    context,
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
    (window) => {
      const view = buildDoomView(window);
      driver = createDoomDriver(view.stage);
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
