// Conway's picture, drawn in its painter worker on the desktop layer. The
// board is the desktop's 10px grid, wrapping torus-style at the edges; the
// page posts the desktop's obstacles (windows, taskbar, icons), whose cells
// are permanently alive so they feed life into the open desktop and the
// simulation doesn't burn itself out near window edges. Update advances one
// generation every STEP_MS; Paint draws the live cells outside obstacles.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import type { DesktopObstaclesMessage } from "../../sdk/system/wallpaper/worker.ts";

const STEP_MS = 110; // ~9 generations/sec
const INIT_DENSITY = 0.32;
const CELL_ALPHA = 0.5;
const CELL = 10; // the desktop's blueprint grid

const CELL_PAINT = new Paint().color(Color.accent).alpha(CELL_ALPHA);

type Rect = DesktopObstaclesMessage["rects"][number];

// This worker is one run of the wallpaper: its module scope is the instance.
let rects: readonly Rect[] = [];
let paused = false;
let cols = 0;
let rows = 0;
let cur: Uint8Array | null = null;
let next: Uint8Array | null = null;
let obstacles: Uint8Array | null = null;
let lastStep = 0;
// The screen's size, from the last Paint (Update has no painter).
let width = 0;
let height = 0;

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

// The obstacle mask from the latest rects, with the desktop's cell maths
// (the desktop obstacle mask's floor/ceil); obstacle cells are always alive.
function recomputeObstacles(obs: Uint8Array, c: Uint8Array) {
  obs.fill(0);
  for (const [l, t, r, b] of rects) {
    const left = Math.max(0, Math.floor(l / CELL));
    const right = Math.min(cols, Math.ceil(r / CELL));
    const top = Math.max(0, Math.floor(t / CELL));
    const bottom = Math.min(rows, Math.ceil(b / CELL));
    for (let y = top; y < bottom; y += 1)
      for (let x = left; x < right; x += 1) obs[y * cols + x] = 1;
  }
  for (let i = 0; i < obs.length; i++) {
    if (obs[i]) c[i] = 1;
  }
}

function step(c: Uint8Array, n2: Uint8Array, obs: Uint8Array) {
  const cell = (cells: Uint8Array, index: number): number => {
    const value = cells[index];
    if (value === undefined)
      throw new RangeError(`Conway cell index ${String(index)} is out of range`);
    return value;
  };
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
        cell(c, rowU + xl) +
        cell(c, rowU + x) +
        cell(c, rowU + xr) +
        cell(c, rowM + xl) +
        cell(c, rowM + xr) +
        cell(c, rowD + xl) +
        cell(c, rowD + x) +
        cell(c, rowD + xr);
      const idx = rowM + x;
      if (obs[idx]) {
        n2[idx] = 1;
      } else {
        n2[idx] = (c[idx] ? n === 2 || n === 3 : n === 3) ? 1 : 0;
      }
    }
  }
  cur = n2;
  next = c;
}

function kindOf(data: unknown): unknown {
  return typeof data === "object" && data !== null ? (data as { kind?: unknown }).kind : undefined;
}

workerCanvas()
  .onMessage((data) => {
    const kind = kindOf(data);
    if (kind === "obstacles") rects = (data as DesktopObstaclesMessage).rects;
    else if (kind === "pause") paused = !paused;
  })
  .onUpdate(({ now }) => {
    if (!width) return;
    // The canvas grid's size: one cell past the screen on each axis.
    const gridCols = Math.ceil(width / CELL) + 1;
    const gridRows = Math.ceil(height / CELL) + 1;
    if (cols !== gridCols || rows !== gridRows) reset(gridCols, gridRows);
    if (!cur || !next || !obstacles) return;
    recomputeObstacles(obstacles, cur);
    if (!paused && (!lastStep || now - lastStep >= STEP_MS)) {
      step(cur, next, obstacles);
      lastStep = now;
    }
  })
  .onPaint(({ painter: p }) => {
    width = p.width;
    height = p.height;
    p.clear();
    const c = cur;
    const obs = obstacles;
    if (!c || !obs) return;
    for (let y = 0; y < rows; y++) {
      const row = y * cols;
      const yPx = y * CELL + 1;
      for (let x = 0; x < cols; x++) {
        const idx = row + x;
        if (c[idx] && !obs[idx]) p.drawRect(x * CELL + 1, yPx, CELL - 2, CELL - 2, CELL_PAINT);
      }
    }
  });
