// Conway's Game of Life running on the 10px blueprint grid. Windows (and
// the dock, h1, dock icons) are treated as permanently-alive obstacle
// cells — they radiate life into the surrounding desktop and reshape
// the playfield when dragged. The simulation wraps torus-style at the
// viewport edges. Press Escape to stop.

import { registerLayer } from "../../canvas-grid.js";
import { pushHandler } from "../../keyboard.js";
import { fillObstacleMask } from "../../desktop-obstacles.ts";

const STEP_MS = 110; // ~9 generations/sec
const INIT_DENSITY = 0.32;
const CELL_ALPHA = 0.5;

function rgba(c: any[], a: number) {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

export function create() {
  let active = false;
  let unregister: () => void = null;
  let unregisterKey: () => void = null;
  let paused = false;
  let cols = 0;
  let rows = 0;
  let cur: string | any[] | Uint8Array<ArrayBuffer> = null;
  let next: Uint8Array<ArrayBuffer> | number[] = null;
  let obstacles: string | any[] | Uint8Array<ArrayBuffer> = null;
  let lastStep = 0;

  function start() {
    if (active) return;
    active = true;
    cols = rows = 0;
    cur = next = obstacles = null;
    lastStep = 0;
    paused = false;
    unregisterKey = pushHandler("conway", (e: { key: string; }) => {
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

  function recomputeObstacles(CELL: any) {
    fillObstacleMask(obstacles, CELL, cols, rows);
    // Obstacle cells are always alive — they feed life into the open desktop
    // so the simulation doesn't burn itself out near window edges.
    for (let i = 0; i < obstacles.length; i++) {
      if (obstacles[i]) cur[i] = 1;
    }
  }

  function step() {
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
          cur[rowU + xl] +
          cur[rowU + x] +
          cur[rowU + xr] +
          cur[rowM + xl] +
          cur[rowM + xr] +
          cur[rowD + xl] +
          cur[rowD + x] +
          cur[rowD + xr];
        const idx = rowM + x;
        if (obstacles[idx]) {
          next[idx] = 1;
        } else {
          next[idx] = (cur[idx] ? n === 2 || n === 3 : n === 3) ? 1 : 0;
        }
      }
    }
    const tmp = cur;
    cur = next;
    next = tmp;
  }

  function draw({ ctx, theme, CELL, oY, cols: gridCols, rows: gridRows }) {
    if (cols !== gridCols || rows !== gridRows) reset(gridCols, gridRows);
    recomputeObstacles(CELL);

    const now = performance.now();
    if (!paused && (!lastStep || now - lastStep >= STEP_MS)) {
      step();
      lastStep = now;
    }

    // Batch alive cells into a single path so we fillRect once.
    ctx.fillStyle = rgba(theme.fill, CELL_ALPHA);
    ctx.beginPath();
    for (let y = 0; y < rows; y++) {
      const row = y * cols;
      const yPx = y * CELL + oY + 1;
      for (let x = 0; x < cols; x++) {
        const idx = row + x;
        if (cur[idx] && !obstacles[idx]) {
          ctx.rect(x * CELL + 1, yPx, CELL - 2, CELL - 2);
        }
      }
    }
    ctx.fill();
  }

  return { start, stop, isActive };
}
