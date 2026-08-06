// Conway's Game of Life running on the 10px blueprint grid. Windows (and
// the dock, h1, dock icons) are treated as permanently-alive obstacle
// cells — they radiate life into the surrounding desktop and reshape
// the playfield when dragged. The simulation wraps torus-style at the
// viewport edges. Press Escape to stop.
//
// #627: DOM-free — draw()'s ctx arrives as unknown and is narrowed to the
// webworker-lib OffscreenCanvasRenderingContext2D once (same pattern as
// js/apps/matrix/index.ts and js/apps/pipes/index.ts).

import { registerLayer } from "../../canvas-grid.ts";
import { pushHandler } from "../../keyboard.ts";
import { fillObstacleMask } from "../../desktop-obstacles.ts";

const STEP_MS = 110; // ~9 generations/sec
const INIT_DENSITY = 0.32;
const CELL_ALPHA = 0.5;

function rgba(c: number[], a: number) {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let unregisterKey: (() => void) | null = null;
  let paused = false;
  let cols = 0;
  let rows = 0;
  let cur: Uint8Array<ArrayBuffer> | null = null;
  let next: Uint8Array<ArrayBuffer> | null = null;
  let obstacles: Uint8Array<ArrayBuffer> | null = null;
  let lastStep = 0;

  function start() {
    if (active) return;
    active = true;
    cols = rows = 0;
    cur = next = obstacles = null;
    lastStep = 0;
    paused = false;
    unregisterKey = pushHandler("conway", (e: { key: string }) => {
      if (e.key === "Escape") {
        stop();
        return true;
      }
      if (e.key === " ") {
        paused = !paused;
        return true;
      }
      return false;
    });
    unregister = registerLayer(draw);
  }

  function stop() {
    if (!active) return;
    active = false;
    if (unregister) {
      unregister();
      unregister = null;
    }
    if (unregisterKey) {
      unregisterKey();
      unregisterKey = null;
    }
    cur = next = obstacles = null;
    cols = rows = 0;
  }

  function isActive() {
    return active;
  }

  function reset(c: number, r: number) {
    cols = c;
    rows = r;
    cur = new Uint8Array(c * r);
    next = new Uint8Array(c * r);
    obstacles = new Uint8Array(c * r);
    for (let i = 0; i < cur.length; i++) {
      cur[i] = Math.random() < INIT_DENSITY ? 1 : 0;
    }
  }

  // reset() always runs before these are called (draw() guards on it), so
  // cur/next/obstacles are non-null in practice; assert it at each read since
  // TS can't track that invariant across separate function calls.
  function recomputeObstacles(CELL: number) {
    const obs = obstacles!;
    const c = cur!;
    fillObstacleMask(obs, CELL, cols, rows);
    // Obstacle cells are always alive — they feed life into the open desktop
    // so the simulation doesn't burn itself out near window edges.
    for (let i = 0; i < obs.length; i++) {
      if (obs[i]) c[i] = 1;
    }
  }

  function step() {
    const c = cur!;
    const n2 = next!;
    const obs = obstacles!;
    for (let y = 0; y < rows; y++) {
      const yu = (y - 1 + rows) % rows;
      const yd = (y + 1) % rows;
      const rowU = yu * cols;
      const rowM = y * cols;
      const rowD = yd * cols;
      for (let x = 0; x < cols; x++) {
        const xl = (x - 1 + cols) % cols;
        const xr = (x + 1) % cols;
        const n =
          c[rowU + xl] +
          c[rowU + x] +
          c[rowU + xr] +
          c[rowM + xl] +
          c[rowM + xr] +
          c[rowD + xl] +
          c[rowD + x] +
          c[rowD + xr];
        const idx = rowM + x;
        if (obs[idx]) {
          n2[idx] = 1;
        } else {
          n2[idx] = (c[idx] ? n === 2 || n === 3 : n === 3) ? 1 : 0;
        }
      }
    }
    const tmp = cur;
    cur = next;
    next = tmp;
  }

  function draw({
    ctx: ctxUnknown,
    theme,
    CELL,
    oY,
    cols: gridCols,
    rows: gridRows,
  }: {
    ctx: unknown; // CanvasRenderingContext2D (DOM-free: not imported)
    theme: { fill: number[] };
    CELL: number;
    oY: number;
    cols: number;
    rows: number;
  }) {
    const ctx = ctxUnknown as OffscreenCanvasRenderingContext2D;
    if (cols !== gridCols || rows !== gridRows) reset(gridCols, gridRows);
    recomputeObstacles(CELL);

    const now = performance.now();
    if (!paused && (!lastStep || now - lastStep >= STEP_MS)) {
      step();
      lastStep = now;
    }
    const c = cur!;
    const obs = obstacles!;

    // Batch alive cells into a single path so we fillRect once.
    ctx.fillStyle = rgba(theme.fill, CELL_ALPHA);
    ctx.beginPath();
    for (let y = 0; y < rows; y++) {
      const row = y * cols;
      const yPx = y * CELL + oY + 1;
      for (let x = 0; x < cols; x++) {
        const idx = row + x;
        if (c[idx] && !obs[idx]) {
          ctx.rect(x * CELL + 1, yPx, CELL - 2, CELL - 2);
        }
      }
    }
    ctx.fill();
  }

  return { start, stop, isActive };
}
