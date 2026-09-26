// Tama — the original 1996 Tamagotchi P1, emulated (TamaLIB compiled to
// wasm, running in a Worker — see vendor/tamalib/ and tama-worker.ts).
// Lifecycle-only per gui-apps.md: all UI in view.ts, all state in store.ts.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildTamaView, type TamaView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<TamaView>(
    context,
    {
      app: "tama",
      title: "Tama",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
    },
    (window) => buildTamaView(window),
    {
      onClose: (view) => view.dispose(),
      onQuit: (view) => view.dispose(),
    },
  );

  return {
    ...app,
    // file-opener hook ("Open With ▸ Tama" on .b files): install the dump.
    async openFile(entry: { path?: string }): Promise<void> {
      await app.show();
      const path = entry?.path;
      if (typeof path === "string") await app.active()?.store.installRomFrom(path);
    },
  };
}
