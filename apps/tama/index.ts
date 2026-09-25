// Tama — the original 1996 Tamagotchi P1, emulated (TamaLIB compiled to
// wasm, running in a Worker — see vendor/tamalib/ and tama-worker.ts).
// Lifecycle-only per gui-apps.md: all UI in view.ts, all state in store.ts.

import { toolkitApp } from "../../../sdk/system/windows/toolkit-app.ts";
import { buildTamaView, type TamaView } from "./view.ts";

export function create() {
  const app = toolkitApp<TamaView>(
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
