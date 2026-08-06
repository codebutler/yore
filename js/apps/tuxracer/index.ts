// Extreme Tux Racer — the TuxRacer.js WebGL2 port (vendor/tuxracer/), hosted in
// a single yore-window. This is an sdk/gui toolkit app: index.ts (lifecycle,
// DOM-free), view.ts (window UI, DOM-free — just the black stage host), and
// tuxracer-window.ts (the DOM-owning WebGL host, an `any`-typed driver behind
// the view's `.hostEl()` host). Same split as Cam / ClassiCube.
//
// The engine fetches its own GPL assets from vendor/tuxracer/assets/ and runs
// its own RAF loop; the driver's boot() returns a handle we stop on quit. The
// engine isn't a classic SDL/emscripten glue app, so it doesn't take the shared
// emulator slot.

import { toolkitApp } from "../../gui-app.ts";
import { buildTuxRacerView } from "./view.ts";
import { createTuxRacerDriver, type TuxRacerDriver } from "./tuxracer-window.ts";

export function create() {
  // Held in the create() closure (not module-level) so onQuit can tear the
  // engine down even after the registry has dropped the singleton window from
  // appWindows() — toolkitApp's own onQuit iterates appWindows and would miss it,
  // leaking the RAF loop + background music. Same reasoning as ClassiCube.
  let driver: TuxRacerDriver | null = null;

  const app = toolkitApp<{ driver: () => TuxRacerDriver }>(
    {
      app: "tuxracer",
      title: "Tux Racer",
      singleton: true,
      width: 800,
      height: 600,
      minWidth: 320,
      minHeight: 240,
    },
    (chrome) => {
      const view = buildTuxRacerView(chrome);
      // hostEl runs synchronously — driver is assigned before build returns.
      view.withHost((el) => {
        driver = createTuxRacerDriver(el);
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
      app.onQuit();
    },
  };
}
