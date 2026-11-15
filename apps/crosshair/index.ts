// Crosshair wallpaper — the "blueprint reticle" that snaps four crosshair
// corners to the hovered window / taskbar / desktop icon, and animates a
// per-char [W×H] (or [col, row]) label next to it. Drawn by its painter
// worker (crosshair-worker.ts) on the desktop layer.
//
// The page feeds the worker what only it can know: the pointer (global
// pointer events, no DOM types), the obstacle rect under it (matched by
// geometry from getObstacleRects(), no e.target.closest()), whether a window
// is being resized, and the working area the label stays inside. The
// desktop posts the obstacles themselves, so a hovered window that moves
// without the pointer is let go as before. TOPIC_BEFORE_MINIMIZE drops the
// hover so a minimizing window stops being framed before its morph starts.

import { getResizingWindow } from "../../sdk/system/windows/internal/state.ts";
import { desktopVisual } from "../../sdk/system/wallpaper/worker.ts";
import { getObstacleRects } from "../../sdk/system/wallpaper.ts";
import type { PainterWorker } from "../../sdk/gui/canvas-surface.ts";
import { workingArea } from "../../sdk/system/windows/internal/index.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { TOPIC_BEFORE_MINIMIZE } from "../../sdk/system/windows.ts";
import { onPointer, type ScreenPointerEvent } from "../../sdk/system/screen.ts";
import type { CrosshairMessage } from "./crosshair-worker.ts";

export function create() {
  let offs: (() => void)[] = [];

  function onStart(worker: PainterWorker) {
    const send = (message: CrosshairMessage) => worker.post(message);
    const onMove = (sample: ScreenPointerEvent) => {
      const x = sample.x;
      const y = sample.y;
      const resizing = !!getResizingWindow();
      const hit = resizing
        ? undefined
        : getObstacleRects().find((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom);
      const wa = workingArea();
      send({
        kind: "move",
        x,
        y,
        resizing,
        rect: hit
          ? [
              Math.round(hit.left),
              Math.round(hit.top),
              Math.round(hit.right),
              Math.round(hit.bottom),
            ]
          : null,
        area: [Math.round(wa.right), Math.round(wa.bottom)],
      });
    };
    const pointerAbort = new AbortController();
    onPointer(
      (event) => {
        if (event.phase === "move") onMove(event);
        else if (event.phase === "leave") send({ kind: "leave" });
        else if (event.phase === "click") send({ kind: "click", x: event.x, y: event.y });
      },
      { signal: pointerAbort.signal },
    );
    offs = [
      () => {
        pointerAbort.abort();
      },
      busOn(TOPIC_BEFORE_MINIMIZE, () => send({ kind: "unhover" })),
    ];
  }

  return desktopVisual({
    kind: "wallpaper",
    worker: new URL("./crosshair-worker.ts", import.meta.url),
    obstacles: true,
    onStart,
    onStop() {
      for (const off of offs.splice(0)) off();
    },
    onKey(e, { stop }) {
      if (e.key !== "Escape") return false;
      stop();
      return true;
    },
  });
}
