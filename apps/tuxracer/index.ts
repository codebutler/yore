// Extreme Tux Racer — the TuxRacer.js WebGL2 port (vendor/tuxracer/), hosted in
// a single yore-window. The app tree is fully retained; the renderer-injected
// platform adapter owns the vendored engine's native canvas and HUD nodes.
//
// The engine fetches its own GPL assets from vendor/tuxracer/assets/ and runs
// its own RAF loop; the driver's boot() returns a handle we stop on quit. The
// The engine isn't a classic SDL/emscripten glue app, so it doesn't take the
// shared emulator slot.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildTuxRacerView } from "./view.ts";
import { createTuxRacerDriver, type TuxRacerDriver } from "./tuxracer-window.ts";

export function create(context: AppFactoryContext) {
  // Held in the create() closure (not module-level) so onQuit can tear the
  // engine down even after the registry has dropped the singleton window from
  // appWindows() — toolkitApp's own onQuit iterates appWindows and would miss it,
  // leaking the RAF loop + background music. Same reasoning as ClassiCube.
  let driver: TuxRacerDriver | null = null;

  const app = toolkitApp<{ driver: () => TuxRacerDriver }>(
    context,
    {
      app: "tuxracer",
      title: "Tux Racer",
      singleton: true,
      width: 800,
      height: 600,
      minWidth: 320,
      minHeight: 240,
    },
    (window) => {
      const view = buildTuxRacerView(window);
      const createdDriver = createTuxRacerDriver(view.host);
      driver = createdDriver;
      return { driver: () => createdDriver };
    },
    {
      onShow: (inst) => void inst.driver().boot(),
    },
  );

  return {
    ...app,
    onQuit() {
      try {
        driver?.teardown();
      } catch (e) {
        console.warn("[tuxracer] teardown failed:", e);
      }
      // The engine's stop() only cancels the RAF loop — it leaves the looping
      // background music (howler.js Howls independent of the game loop) playing.
      // The bundled howler exposes its global as globalThis.Howler; unload() stops
      // every sound and frees the buffers (a fresh launch re-inits its own Howls).
      try {
        (globalThis as { Howler?: { unload?: () => void } }).Howler?.unload?.();
      } catch (e) {
        console.warn("[tuxracer] audio teardown failed:", e);
      }
      driver = null;
      return app.onQuit();
    },
  };
}
