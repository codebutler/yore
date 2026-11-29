// Flash — Ruffle (Flash Player emulator) on the sdk/gui toolkit. DOM-free
// lifecycle (the no-DOM gate): windowing goes through toolkitApp. The
// commands (Open Movie…, Open Recent, Back to Catalog, the movie controls and
// About in the title list), the toolbar slot, the catalog and the statusbar
// are declared in view.ts; its FlashConsole plays movies in a Flash session
// (sdk/lib/flash.ts: Ruffle in its own worker, on a Canvas).
// The app store owns catalog fetching; the driver owns VFS, recents and the
// commands' behavior.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildFlashView, type FlashView } from "./view.ts";
import { createFlashDriver, type FlashDriver } from "./flash-window.ts";

export function create(context: AppFactoryContext) {
  let driver: FlashDriver | null = null;

  const app = toolkitApp<FlashView>(
    context,
    {
      app: "flash",
      title: "Flash",
      singleton: true,
      width: 640,
      height: 520,
    },
    (window) => {
      const view = buildFlashView(window);
      driver = createFlashDriver(
        view.handle.console,
        {
          setStatus: (text) => {
            view.handle.setStatus(text);
          },
          backToCatalog: view.handle.backToCatalog,
        },
        window,
        view.handle.commands,
        view.handle.recentsMenu,
      );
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
