// Saver-only visual. The Windows 95 OG: pipes extruding across the screen
// on the blueprint grid, in its painter worker (pipes-worker.ts) on the
// desktop layer.

import { desktopVisual } from "../../sdk/system/wallpaper/worker.ts";

export function create() {
  return desktopVisual({
    kind: "saver",
    worker: new URL("./pipes-worker.ts", import.meta.url),
  });
}
