// Flash — Ruffle (Flash Player emulator) on the sdk/gui toolkit. DOM-free
// lifecycle (the no-DOM gate): windowing goes through toolkitApp, the
// menubar (File / Movie / Help) + statusbar are widgets (view.ts), and the
// stage — the launch view, the same-origin Ruffle iframe (player.html +
// player.js), the postMessage bridge — lives behind a `.hostEl()` host owned
// by flash-window.ts (a DOM-typed driver). The emulation engine is vendored
// Ruffle. Same seam as Retro (js/apps/retro/) — read that first, this is a
// near-mirror with `.swf` instead of ROMs and no per-system table.

import { toolkitApp } from "../../gui-app.ts";
import { buildFlashView, type FlashView } from "./view.ts";
import { createFlashDriver, type FlashDriver } from "./flash-window.ts";

export function create() {
  let driver: FlashDriver | null = null;

  const app = toolkitApp<FlashView>(
    {
      app: "flash",
      title: "Flash",
      singleton: true,
      width: 640,
      height: 520,
    },
    (chrome) => {
      const view = buildFlashView(chrome, {
        fileMenuItems: () => driver?.fileMenuItems() ?? [],
        movieMenuItems: () => driver?.movieMenuItems() ?? [],
        helpMenuItems: () => driver?.helpMenuItems() ?? [],
      });
      view.withStageHost((el) => {
        driver = createFlashDriver(el, { setStatus: (text) => view.setStatus(text) });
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
    // file-opener hook (Open With ▸ Flash on .swf/.spl files, and the default
    // opener via file-opener's .swf routing).
    async openFile(entry: unknown): Promise<void> {
      await app.show();
      await driver?.loadMovie(entry);
    },
  };
}
