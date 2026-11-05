// Matrix rain on the desktop layer, behind the windows. Each column hosts
// several concurrent strands at varied depths; the rain and its glyphs live
// in its painter worker (matrix-worker.ts). Escape stops it; Space pauses it.

import { desktopVisual } from "../../sdk/system/wallpaper/worker.ts";

export function create() {
  return desktopVisual({
    kind: "wallpaper",
    worker: new URL("./matrix-worker.ts", import.meta.url),
    onKey: (e, { worker, stop }) => {
      if (e.key === "Escape") {
        stop();
        return true;
      }
      if (e.key === " ") {
        worker.post({ kind: "pause" });
        return true;
      }
      return false;
    },
  });
}
