// DOOM — chocolate-doom (cloudflare/doom-wasm) running off-thread
// (PROXY_TO_PTHREAD) in a single yore-window. This is an sdk/gui toolkit app:
// index.ts (lifecycle, DOM-free), view.ts (window UI, DOM-free — the black
// stage), and doom-window.ts (retained mode picker + net state machine).
// sdk/lib/doom.ts runs the engine in a worker on a retained Canvas (every
// renderer and host); net.ts owns the YoreNet match and the game socket.
//
// The picker has three steps, all inside the same window (root → mp → join);
// network connection only fires when the user clicks Host/Join (or enters the
// join sub-screen). Single-player never touches the network. Each launch is
// its own worker and module instance, so DOOM needs no shared engine slot.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildDoomView } from "./view.ts";
import { createDoomDriver, type DoomDriver } from "./doom-window.ts";

export function create(context: AppFactoryContext) {
  // Held in the create() closure (not module-level) so onQuit can tear the
  // engine + netplay down even after the registry drops the singleton window
  // from appWindows() — toolkitApp's own onQuit iterates appWindows and would
  // miss it, leaking the pthread workers + lobby connection + the held emulator
  // slot. Same reasoning as DOSBox / Tux Racer.
  let driver: DoomDriver | null = null;

  const app = toolkitApp<{ driver: () => DoomDriver | null }>(
    context,
    {
      app: "doom",
      title: "DOOM",
      singleton: true,
      // DOOM launches with `-2` + aspect-correction → 640×480 SDL window.
      // 640 + 2px borders = 642; 480 + 20px titlebar + 2px = 502.
      width: 642,
      height: 502,
      minWidth: 320,
      minHeight: 340,
    },
    (window) => {
      const view = buildDoomView(window);
      driver = createDoomDriver(view.stage, (handler) => {
        view.onTouchKey(handler);
      });
      return { driver: () => driver };
    },
    {
      // Re-show reveals the mode picker (unless an engine is already booted).
      onShow: (inst) => {
        const current = inst.driver();
        if (current) current.showPicker();
      },
    },
  );

  return {
    ...app,
    async onQuit(): Promise<void> {
      const previous = driver;
      driver = null;
      const failures: unknown[] = [];
      let completion: Promise<void> | undefined;
      try {
        completion = previous?.teardown();
      } catch (error) {
        failures.push(error);
      }
      try {
        await app.onQuit();
      } catch (error) {
        failures.push(error);
      }
      try {
        await completion;
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "DOOM quit failed");
    },
  };
}
