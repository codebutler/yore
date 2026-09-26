// Flash — Ruffle (Flash Player emulator) on the sdk/gui toolkit. DOM-free
// lifecycle (the no-DOM gate): windowing goes through toolkitApp, the
// menubar (File / Movie / Help) + statusbar are widgets (view.ts), and the
// stage is a retained FlashConsole; its same-origin Ruffle iframe and catalog
// realization stay renderer-private. The app driver owns only VFS and menus.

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
      const view = buildFlashView(window, {
        fileMenuItems: () => driver?.fileMenuItems() ?? [],
        movieMenuItems: () => driver?.movieMenuItems() ?? [],
        helpMenuItems: () => driver?.helpMenuItems() ?? [],
      });
      driver = createFlashDriver(
        view.console,
        { setStatus: (text) => view.setStatus(text) },
        window,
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
