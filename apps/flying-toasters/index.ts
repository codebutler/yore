// Saver-only visual. The After Dark canonical: toasters and toast flying
// across the screen, in its painter worker (toasters-worker.ts) on the
// desktop layer.

import { desktopVisual } from "../../sdk/system/wallpaper/worker.ts";

export function create() {
  return desktopVisual({
    kind: "saver",
    worker: new URL("./toasters-worker.ts", import.meta.url),
  });
}
