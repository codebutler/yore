// Conway's Game of Life running on the 10px blueprint grid. Windows (and
// the taskbar and desktop icons) are treated as permanently-alive obstacle
// cells — they radiate life into the surrounding desktop and reshape the
// playfield when dragged. The simulation wraps torus-style at the viewport
// edges. It runs in its painter worker (conway-worker.ts) on the desktop
// layer; the page feeds it the desktop's obstacles and its keys: Escape
// stops it, Space pauses the generations.

import { desktopVisual } from "../../sdk/system/wallpaper/worker.ts";

export function create() {
  return desktopVisual({
    kind: "wallpaper",
    worker: new URL("./conway-worker.ts", import.meta.url),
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
