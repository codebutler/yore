// Sonar sweep — a rotating ray from screen center pings windows as it
// crosses them. The sweep runs in its painter worker (sonar-worker.ts) on
// the desktop layer; the page feeds it the desktop's obstacles (windows,
// taskbar, icons) and its keys: Escape stops it, Space pauses the sweep.

import { desktopVisual } from "../../sdk/system/wallpaper/worker.ts";

export function create() {
  return desktopVisual({
    kind: "wallpaper",
    worker: new URL("./sonar-worker.ts", import.meta.url),
    obstacles: true,
    onKey(e, { worker, stop }) {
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
