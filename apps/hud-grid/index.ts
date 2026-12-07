// HUD Grid wallpaper — 2advanced-style reticle grid, corner brackets, edge
// ticks, a cursor coordinate readout, and drifting hex glyphs. Drawn by its
// painter worker (hud-worker.ts) on the desktop layer; the page feeds it the
// working area and the pointer, which only the page can know.
import { desktopVisual } from "../../sdk/system/wallpaper/worker.ts";
import type { PainterWorker } from "../../sdk/gui/canvas-surface.ts";
import { cursorPosition } from "../../sdk/system/appearance.ts";
import { workingArea } from "../../sdk/system/windows/state.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { TOPIC_EDGE } from "../../sdk/system/windows/state.ts";
import { onPointer } from "../../sdk/system/screen.ts";
import { onViewportResize } from "../../sdk/system/environment/host.ts";
import type { HudAreaMessage, HudPointerMessage } from "./layer.ts";

export function create() {
  let offs: (() => void)[] = [];

  function onStart(worker: PainterWorker) {
    const pointer = (x: number, y: number) => {
      const message: HudPointerMessage = { kind: "pointer", x, y };
      worker.post(message);
    };
    // Brackets and edge ticks frame the working area so the taskbar doesn't
    // cover one side. workingArea() measures the taskbar, so it is posted
    // at start and again on resize / taskbar-edge change, not per frame.
    const area = () => {
      const { left, top, width, height } = workingArea();
      const message: HudAreaMessage = { kind: "area", left, top, width, height };
      worker.post(message);
    };
    const { x, y } = cursorPosition();
    pointer(x, y);
    area();
    const pointerAbort = new AbortController();
    onPointer(
      (event) => {
        if (event.phase === "move") pointer(event.x, event.y);
        else if (event.phase === "leave") pointer(-1, -1);
      },
      { signal: pointerAbort.signal },
    );
    offs = [
      onViewportResize(area),
      busOn(TOPIC_EDGE, area),
      () => {
        pointerAbort.abort();
      },
    ];
  }

  return desktopVisual({
    kind: "wallpaper",
    worker: new URL("./hud-worker.ts", import.meta.url),
    obstacles: true,
    onStart,
    onStop() {
      for (const off of offs.splice(0)) off();
    },
  });
}
