// Chopper — Armor Alley homage (side-scrolling 2D RTS, single-player vs AI or
// P2P multiplayer) on the sdk/gui toolkit. DOM-free lifecycle (the no-DOM gate):
// windowing goes through toolkitApp; the entire game surface (HUD toolbar,
// radar + battlefield canvases, order panel, pause menu, Net Battle lobby,
// overlays, statusbar) plus the simulation, AI, rendering, input, sound, and P2P
// transport live behind a `.hostEl()` host owned by chopper-window.ts (an
// `any`-typed DOM driver). No module-level mutable state — create() builds a
// fresh instance per launch. The window stays in DOM across hide/show, so a
// paused match resumes instead of restarting. Mirrors the Pinball toolkit port.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildChopperView, type ChopperView } from "./view.ts";
import { createChopperDriver, type ChopperDriver } from "./chopper-window.ts";

export function create(context: AppFactoryContext) {
  // One singleton window → one driver, held for the app's lifetime and cleared
  // in onQuit (the registry releases the create() instance then). Stopping the
  // driver cancels the rAF loop, stops audio, tears down input, and leaves any
  // active P2P match so the peer gets a forfeit instead of a hung game.
  let driver: ChopperDriver | null = null;
  let closeWindow = () => {};

  const app = toolkitApp<ChopperView>(
    context,
    {
      app: "chopper",
      title: "Chopper",
      singleton: true,
      minimized: true,
      minWidth: 720,
      minHeight: 440,
      width: 960,
      height: 480,
    },
    (window) => {
      const view = buildChopperView(window);
      driver = createChopperDriver(view, {
        onClose: () => closeWindow(),
        isVisible: () => window.visible.get(),
      });
      return view;
    },
    {
      onQuit: (view) => {
        driver?.stop();
        driver = null;
        view.dispose();
      },
    },
  );
  closeWindow = () => app.hide();
  return app;
}
