// Reversi (Othello) — single-game windowed app on the sdk/gui toolkit. DOM-free
// lifecycle (the no-DOM gate): windowing goes through toolkitApp, the header
// chrome is widgets (view.ts), and the 8×8 board + AI (reversi-window.ts, over
// the pure reversi-model.ts rules) live behind a `.hostEl()` host. Mirrors the
// Hearts toolkit port. Human plays Black (moves first); the AI plays White.

import { toolkitApp } from "../../gui-app.ts";
import { buildReversiView, type ReversiView } from "./view.ts";
import { createReversiDriver, type ReversiDriver } from "./reversi-window.ts";

export function create() {
  // One singleton window → one driver, held for the app's lifetime and cleared
  // in onQuit (the registry releases the create() instance then). Clearing the
  // pending AI timeout there stops it firing against a torn-down window.
  let driver: ReversiDriver | null = null;

  return toolkitApp<ReversiView>(
    {
      app: "reversi",
      title: "Reversi",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
    },
    (chrome) => {
      const view = buildReversiView(chrome, {
        onNew: () => driver?.newGame(),
      });
      view.withBoardHost((boardEl) => {
        driver = createReversiDriver(boardEl, {
          setScore: (b, w) => view.setScore(b, w),
          setStatus: (text) => view.setStatus(text),
          activate: () => chrome.activate(),
        });
      });
      return view;
    },
    {
      onQuit: (view) => {
        driver?.unmount();
        driver = null;
        view.dispose();
      },
    },
  );
}
