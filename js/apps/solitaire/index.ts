// Solitaire — classic patience card games (Klondike, FreeCell, Spider, Pyramid)
// on the sdk/gui toolkit. DOM-free lifecycle (the no-DOM gate): windowing goes
// through toolkitApp, the menu strip is widgets (view.ts), and the felt board +
// game modules (games/*.ts, DOM-typed drivers) live behind a `.hostEl()` host
// owned by solitaire-window.ts, which also owns game load/undo/persist/mute +
// the difficulty selector. Mirrors the cards toolkit port.

import { toolkitApp } from "../../gui-app.ts";
import { buildSolitaireView, type SolitaireView } from "./view.ts";
import { createSolitaireDriver, type SolitaireDriver } from "./solitaire-window.ts";

export function create() {
  // One singleton window → one driver, held for the app's lifetime and cleared
  // in onQuit (the registry releases the create() instance then).
  let driver: SolitaireDriver | null = null;

  return toolkitApp<SolitaireView>(
    {
      app: "solitaire",
      title: "Solitaire",
      label: "Solitaire",
      singleton: true,
      minimized: true,
      minWidth: 480,
      minHeight: 400,
      width: 640,
      height: 620,
    },
    (chrome) => {
      const view = buildSolitaireView(chrome, {
        onSelectGame: (id) => driver?.selectGame(id),
        onNew: () => driver?.newGame(),
        onUndo: () => driver?.undo(),
        onToggleMute: () => driver?.toggleMute() ?? false,
        onStats: () => driver?.toggleStats(),
        onDifficulty: () => driver?.cycleDifficulty(),
      });
      view.withBoardHost((el) => {
        driver = createSolitaireDriver(el, {
          onChrome: (st) => {
            view.setActiveGame(st.activeGame);
            view.setCanUndo(st.canUndo);
            view.setDifficulty(st.difficulty);
          },
        });
        driver.boot();
        view.setMuted(driver.isMuted());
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
