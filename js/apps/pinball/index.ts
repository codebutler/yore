// Pinball — single-game windowed app on the sdk/gui toolkit. DOM-free lifecycle
// (the no-DOM gate): windowing goes through toolkitApp, the New Game toolbar +
// SCORE/BALL statusbar are widgets (view.ts), and the playfield — the 2D canvas,
// the hand-rolled arcade physics, the rAF loop, keyboard input — lives behind a
// `.hostEl()` host owned by pinball-window.ts (an `any`-typed DOM driver). Mirrors
// the Tux Racer toolkit port. The window is fixed-size (noResize/noMaximize).

import { toolkitApp } from "../../gui-app.ts";
import { buildPinballView, type PinballView } from "./view.ts";
import { createPinballDriver, type PinballDriver } from "./pinball-window.ts";

const PF_W = 360;
const PF_H = 600;

export function create() {
  // One singleton window → one driver, held for the app's lifetime and cleared
  // in onQuit (the registry releases the create() instance then). Stopping the
  // driver cancels the rAF loop + drops the document keyup listener.
  let driver: PinballDriver | null = null;

  return toolkitApp<PinballView>(
    {
      app: "pinball",
      title: "Pinball",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
      minWidth: PF_W,
      minHeight: PF_H + 60,
    },
    (chrome) => {
      const view = buildPinballView(chrome, {
        onNewGame: () => driver?.newGame(),
        onKeyDown: (e) => driver?.onKeyDown(e) ?? false,
      });
      view.withStageHost((el) => {
        driver = createPinballDriver(el, {
          setScore: (n) => view.setScore(n),
          setBalls: (text) => view.setBalls(text),
          isActive: () => chrome.visible.get(),
        });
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
