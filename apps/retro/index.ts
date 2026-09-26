// Retro — multi-system console emulator (NES / SNES / GB / GBA / Genesis / SMS /
// Game Gear) on the sdk/gui toolkit. DOM-free lifecycle (the no-DOM gate):
// windowing goes through toolkitApp, the menubar (File / Emulation / Help) +
// statusbar are widgets (view.ts), and the game stage — the launch view, the
// retained EmulatorJS frame (whose player document is renderer-owned), and the postMessage
// bridge — is composed in retro-window.ts. The emulation engine is vendored
// EmulatorJS.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildRetroView, type RetroView } from "./view.ts";
import { createRetroDriver, type RetroDriver } from "./retro-window.ts";

export function create(context: AppFactoryContext) {
  // One singleton window → one driver, held for the app's lifetime and cleared
  // in onQuit (the registry releases the create() instance then). Teardown drops
  // the postMessage listener + the iframe.
  let driver: RetroDriver | null = null;

  const app = toolkitApp<RetroView>(
    context,
    {
      app: "retro",
      title: "Retro",
      singleton: true,
      width: 660,
      height: 580,
    },
    (window) => {
      const view = buildRetroView(window, {
        fileMenuItems: () => driver?.fileMenuItems() ?? [],
        emulationMenuItems: () => driver?.emulationMenuItems() ?? [],
        helpMenuItems: () => driver?.helpMenuItems() ?? [],
      });
      driver = createRetroDriver(view.stageHost, view.parentWindow, {
        setStatus: (text) => view.setStatus(text),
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
