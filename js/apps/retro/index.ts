// Retro — multi-system console emulator (NES / SNES / GB / GBA / Genesis / SMS /
// Game Gear) on the sdk/gui toolkit. DOM-free lifecycle (the no-DOM gate):
// windowing goes through toolkitApp, the menubar (File / Emulation / Help) +
// statusbar are widgets (view.ts), and the game stage — the launch view, the
// EmulatorJS iframe (player.html + player.js, unchanged), the postMessage bridge
// — lives behind a `.hostEl()` host owned by retro-window.ts (an `any`-typed DOM
// driver). The emulation engine is vendored EmulatorJS.

import { toolkitApp } from "../../gui-app.ts";
import { buildRetroView, type RetroView } from "./view.ts";
import { createRetroDriver, type RetroDriver } from "./retro-window.ts";

export function create() {
  // One singleton window → one driver, held for the app's lifetime and cleared
  // in onQuit (the registry releases the create() instance then). Teardown drops
  // the postMessage listener + the iframe.
  let driver: RetroDriver | null = null;

  const app = toolkitApp<RetroView>(
    {
      app: "retro",
      title: "Retro",
      singleton: true,
      width: 660,
      height: 580,
    },
    (chrome) => {
      const view = buildRetroView(chrome, {
        fileMenuItems: () => driver?.fileMenuItems() ?? [],
        emulationMenuItems: () => driver?.emulationMenuItems() ?? [],
        helpMenuItems: () => driver?.helpMenuItems() ?? [],
      });
      view.withStageHost((el) => {
        driver = createRetroDriver(el, { setStatus: (text) => view.setStatus(text) });
      });
      return view;
    },
    {
      onQuit: (view) => {
        driver?.teardown();
        driver = null;
        view.dispose();
      },
    },
  );

  return {
    ...app,
    // file-opener hook (Open With ▸ Retro on .nes/.sfc/.gb/… files, and the
    // default opener via file-opener's ROM ext routing).
    async openFile(entry: unknown): Promise<void> {
      await app.show();
      await driver?.loadRom(entry);
    },
  };
}
