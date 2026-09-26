// Reversi (Othello) — single-game windowed app on the sdk/gui toolkit. DOM-free
// lifecycle (the no-DOM gate): windowing goes through toolkitApp, while the
// header and the complete 8×8 board are semantic retained widgets. The pure
// reversi-model.ts rules remain independent. Human plays Black; the AI is White.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildReversiView, type ReversiView } from "./view.ts";
import { createReversiDriver, type ReversiDriver } from "./reversi-window.ts";

export function create(context: AppFactoryContext) {
  // One singleton window → one driver, held for the app's lifetime and cleared
  // in onQuit (the registry releases the create() instance then). Clearing the
  // pending AI timeout there stops it firing against a torn-down window.
  let driver: ReversiDriver | null = null;

  return toolkitApp<ReversiView>(
    context,
    {
      app: "reversi",
      title: "Reversi",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
    },
    (window) => {
      const view = buildReversiView(window, {
        onNew: () => driver?.newGame(),
      });
      driver = createReversiDriver(view.boardHost, {
        setScore: (b, w) => view.setScore(b, w),
        setStatus: (text) => view.setStatus(text),
        activate: () => window.activate(),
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
