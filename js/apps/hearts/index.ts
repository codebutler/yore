// Hearts — single-game windowed app on the sdk/gui toolkit. DOM-free lifecycle
// (the no-DOM gate): windowing goes through toolkitApp, the menu chrome is
// widgets (view.ts), and the felt board + game (hearts.ts) live behind a
// `.hostEl()` host owned by hearts-window.ts. Mirrors the cards toolkit port.

import { toolkitApp } from "../../gui-app.ts";
import { buildHeartsView, type HeartsView } from "./view.ts";
import { createHeartsDriver, type HeartsDriver } from "./hearts-window.ts";
import { muted, toggleMuted } from "./store.ts";

export function create() {
  // One singleton window → one driver, held for the app's lifetime and cleared
  // in onQuit (the registry releases the create() instance then).
  let driver: HeartsDriver | null = null;

  return toolkitApp<HeartsView>(
    {
      app: "hearts",
      title: "Hearts",
      label: "Hearts",
      singleton: true,
      minimized: true,
      minWidth: 480,
      minHeight: 380,
      width: 768,
      height: 600,
    },
    (chrome) => {
      const view = buildHeartsView(chrome, {
        onNew: () => driver?.newGame(),
        onToggleMute: () => toggleMuted(),
      });
      view.withBoardHost((el) => {
        driver = createHeartsDriver(el);
      });
      view.setMuted(muted());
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
