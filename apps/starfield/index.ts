// Saver-only visual. Classic warp starfield on the desktop layer; the stars
// fly in its painter worker (starfield-worker.ts).

import { desktopVisual } from "../../sdk/system/wallpaper/worker.ts";

export function create() {
  return desktopVisual({
    kind: "saver",
    worker: new URL("./starfield-worker.ts", import.meta.url),
  });
}
