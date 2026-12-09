// Pumpkin — PumpkinOS (Palm OS reimplementation with 68k emulation) compiled
// to WebAssembly and running off the main thread. Single yore-window hosting
// Desktop mode (800×600) by default or Handheld DIA mode (320×544).

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { PUMPKIN_DIMENSIONS } from "../../sdk/lib/pumpkin.ts";
import { buildPumpkinView } from "./view.ts";
import { createPumpkinDriver, readSavedPumpkinMode, type PumpkinDriver } from "./pumpkin-window.ts";

export function create(context: AppFactoryContext) {
  let driver: PumpkinDriver | null = null;
  let suppressAutoBoot = false;
  const initialMode = readSavedPumpkinMode();
  const initialSize = PUMPKIN_DIMENSIONS[initialMode];

  const app = toolkitApp<{ driver: () => PumpkinDriver }>(
    context,
    {
      app: "pumpkin",
      title: "Pumpkin",
      singleton: true,
      contentWidth: initialSize.width,
      contentHeight: initialSize.height,
      minWidth: 320,
      minHeight: 320,
    },
    (window) => {
      const view = buildPumpkinView(window);
      const createdDriver = createPumpkinDriver(view.handle, window, initialMode);
      driver = createdDriver;
      return { driver: () => createdDriver };
    },
    {
      onShow: () => {
        if (!suppressAutoBoot) void driver?.boot();
      },
    },
  );

  return {
    ...app,
    async openFile(entry: { path?: string } | null | undefined): Promise<void> {
      if (!entry?.path) return;
      suppressAutoBoot = true;
      try {
        await app.show();
      } finally {
        suppressAutoBoot = false;
      }
      await driver?.installFromPath(entry.path);
    },
    async onQuit(): Promise<void> {
      const closing = driver;
      driver = null;
      await closing?.teardown();
      await app.onQuit();
    },
  };
}
