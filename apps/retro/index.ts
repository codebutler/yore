// Retro — multi-system console emulator (NES / SNES / GB / GBA / Genesis / SMS /
// Game Gear) on the sdk/gui toolkit. DOM-free lifecycle (the no-DOM gate):
// windowing goes through toolkitApp, the commands (Games, Open ROM…, Pause, …
// and About in the title list), the toolbar slot and the statusbar are
// declared in view.ts, and the game stage — the launch view, the
// retained EmulatorJS frame (whose player document is renderer-owned), and the postMessage
// bridge — is composed in retro-window.ts. The emulation engine is vendored
// EmulatorJS.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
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
      width: 850,
      height: 460,
    },
    (window) => {
      const view = buildRetroView(window);
      driver = createRetroDriver(view);
      return view;
    },
    {
      onQuit: async (view) => {
        const previous = driver;
        driver = null;
        const failures: unknown[] = [];
        let completion: Promise<void> | undefined;
        try {
          completion = previous?.teardown();
        } catch (error) {
          failures.push(error);
        }
        try {
          view.dispose();
        } catch (error) {
          failures.push(error);
        }
        try {
          await completion;
        } catch (error) {
          failures.push(error);
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, "Retro quit failed");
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
