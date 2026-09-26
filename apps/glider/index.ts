// Glider — paper-airplane house-traversal game (John Calhoun's 1988 Mac
// original) on the sdk/gui toolkit. DOM-free lifecycle (the no-DOM gate):
// windowing goes through toolkitApp, the New Game toolbar + ROOM/LIVES/SCORE
// statusbar are widgets (view.ts), and the playfield — the 512×342 1-bit
// canvas, the physics (game.ts), the rAF loop, keyboard input — is a retained
// subtree owned by the DOM-free driver glider-window.ts.
// Mirrors the Pinball toolkit port. The window is fixed-size (noResize/
// noMaximize).

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildGliderView, type GliderView } from "./view.ts";
import { createGliderDriver, type GliderDriver } from "./glider-window.ts";

const W = 512;
const H = 342;

export function create(context: AppFactoryContext) {
  // One singleton window → one driver, held for the app's lifetime and cleared
  // in onQuit (the registry releases the create() instance then). Stopping the
  // driver cancels the rAF loop + drops the document keyup listener.
  let driver: GliderDriver | null = null;

  return toolkitApp<GliderView>(
    context,
    {
      app: "glider",
      title: "Glider",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
      minWidth: W,
      minHeight: H + 60,
    },
    (window) => {
      const view = buildGliderView(window, {
        onNewGame: () => driver?.newGame(),
        onKeyDown: (e) => driver?.onKeyDown(e) ?? false,
      });
      driver = createGliderDriver(view.stageHost, {
        setRoom: (text) => view.setRoom(text),
        setLives: (text) => view.setLives(text),
        setScore: (text) => view.setScore(text),
        isActive: () => window.visible.get(),
      });
      return view;
    },
    {
      onShow: (_view) => driver?.start(),
      onQuit: (view) => {
        driver?.stop();
        driver = null;
        view.dispose();
      },
    },
  );
}
