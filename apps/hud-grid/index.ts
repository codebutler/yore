// HUD Grid wallpaper — 2advanced-style reticle grid, corner brackets, edge
// ticks, a cursor coordinate readout, and drifting hex glyphs. Draws on the
// desktop grid's own frame loop (registerLayer); adds no timers.
import {
  registerLayer,
  type GridDrawState,
} from "../../../sdk/system/wallpaper/internal/canvas-grid.ts";
import { getObstacleRects } from "../../../sdk/system/wallpaper/internal/desktop-obstacles.ts";
import { cursorPosition } from "../../../sdk/system/appearance/internal/cursor.ts";
import { workingArea, type WorkingArea } from "../../../sdk/system/windows/internal/index.ts";
import { on as busOn } from "../../../sdk/system/bus.ts";
import { TOPIC_EDGE } from "../../../shell/taskbar/edge.ts";
import { onGlobalPointerStream, type PointerSample } from "../../../sdk/platform/input.ts";
import { onViewportResize } from "../../../sdk/platform/viewport.ts";
import { rgbColor } from "../../../sdk/gui/toolkit.ts";
import { bracketPaths, edgeTicks, makeDrift, stepDrift, type Drift } from "./layer.ts";

const DRIFT_COUNT = 12;

const col = (c: number[], a: number) => rgbColor(c[0]!, c[1]!, c[2]!, a);

export function create() {
  let unregister: (() => void) | null = null;
  let unsubPointer: (() => void) | null = null;
  let unsubArea: (() => void)[] = [];
  // Brackets and edge ticks frame the working area so the taskbar doesn't
  // cover one side. workingArea() measures the taskbar, so it is cached and
  // refreshed on resize / taskbar-edge change rather than read per frame.
  let area: WorkingArea | null = null;
  const refreshArea = () => {
    area = workingArea();
  };
  let drift: Drift[] = [];
  // Obstacle hit-test on pointer MOVE only: getObstacleRects() reads layout,
  // and draw() runs every frame while the layer is registered.
  let mx = -1;
  let my = -1;
  let overWindow = false;

  function track(x: number, y: number) {
    mx = x;
    my = y;
    overWindow = getObstacleRects().some(
      (r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom,
    );
  }

  function onMove(sample: PointerSample) {
    track(sample.clientX, sample.clientY);
  }

  function onLeave() {
    mx = -1;
    my = -1;
    overWindow = false;
  }

  function draw(s: GridDrawState) {
    const { W, H, CELL, oY, theme, add } = s;
    if (!drift.length) drift = makeDrift(DRIFT_COUNT, W, H, Math.random);
    drift = stepDrift(drift, s.dt, H, Math.random);

    // Reticle grid: every 8 cells, brighter every 32. Rows follow the base
    // grid's fractional scroll offset so the two stay aligned.
    for (let x = 0; x <= W; x += CELL * 8) {
      const major = x % (CELL * 32) === 0;
      add({
        type: "line",
        from: [x + 0.5, 0],
        to: [x + 0.5, H],
        color: col(theme.fill, major ? 0.18 : 0.1),
        width: 1,
      });
    }
    for (let y = 0; y <= H; y += CELL * 8) {
      const major = y % (CELL * 32) === 0;
      add({
        type: "line",
        from: [0, y + oY + 0.5],
        to: [W, y + oY + 0.5],
        color: col(theme.fill, major ? 0.18 : 0.1),
        width: 1,
      });
    }

    const {
      left: ax,
      top: ay,
      width: aw,
      height: ah,
    } = area ?? {
      left: 0,
      top: 0,
      width: W,
      height: H,
    };
    for (const t of edgeTicks(aw, ah, CELL))
      add({
        type: "line",
        from: [ax + t.x1, ay + t.y1],
        to: [ax + t.x2, ay + t.y2],
        color: col(theme.crosshair, t.major ? 0.5 : 0.3),
        width: 1,
      });

    for (const path of bracketPaths(aw, ah))
      for (let i = 0; i < path.length - 1; i++)
        add({
          type: "line",
          from: [ax + path[i]![0], ay + path[i]![1]],
          to: [ax + path[i + 1]![0], ay + path[i + 1]![1]],
          color: col(theme.crosshair, 0.35),
          width: 1,
        });

    for (const g of drift)
      add({
        type: "text",
        at: [g.x, g.y],
        text: g.text,
        color: col(theme.text, 0.12),
        size: 12,
        family: "mono",
        align: "center",
        baseline: "middle",
      });

    if (mx >= 0 && !overWindow)
      add({
        type: "text",
        at: [mx + 14, my + 18],
        text: `X:${String(Math.round(mx)).padStart(4, "0")} Y:${String(Math.round(my)).padStart(4, "0")}`,
        color: col(theme.text, 0.6),
        size: 12,
        family: "mono",
        align: "left",
        baseline: "top",
      });
  }

  return {
    start() {
      if (unregister) return;
      const { x, y } = cursorPosition();
      track(x, y);
      refreshArea();
      unsubArea = [onViewportResize(refreshArea), busOn(TOPIC_EDGE, refreshArea)];
      unsubPointer = onGlobalPointerStream({ onMove, onLeave });
      unregister = registerLayer(draw);
    },
    stop() {
      unregister?.();
      unregister = null;
      unsubPointer?.();
      unsubPointer = null;
      for (const off of unsubArea) off();
      unsubArea = [];
      area = null;
      drift = [];
    },
    isActive() {
      return !!unregister;
    },
  };
}
