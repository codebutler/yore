// Conway's Game of Life running on the 10px blueprint grid. Windows (and
// the dock, h1, dock icons) are treated as permanently-alive obstacle
// cells — they radiate life into the surrounding desktop and reshape
// the playfield when dragged. The simulation wraps torus-style at the
// viewport edges. Press Escape to stop.

import { registerLayer } from '../../canvas-grid.js';
import { pushHandler } from '../../keyboard.js';

const STEP_MS = 110;            // ~9 generations/sec
const INIT_DENSITY = 0.32;
const CELL_ALPHA = 0.5;
const OBSTACLE_SELECTORS = [
  'cb-window:not(.minimized)',
  'cb-dock',
  'cb-dock-icon:not([empty])',
  '#content > h1',
];

let active = false;
let unregister = null;
let unregisterKey = null;
let paused = false;
let cols = 0;
let rows = 0;
let cur = null;
let next = null;
let obstacles = null;
let lastStep = 0;

export function startConway() {
  if (active) return;
  active = true;
  cols = rows = 0;
  cur = next = obstacles = null;
  lastStep = 0;
  paused = false;
  unregisterKey = pushHandler('conway', (e) => {
    if (e.key === 'Escape') { stopConway(); return true; }
    if (e.key === ' ') { paused = !paused; return true; }
    return false;
  });
  unregister = registerLayer(draw);
}

export function stopConway() {
  if (!active) return;
  active = false;
  if (unregister) { unregister(); unregister = null; }
  if (unregisterKey) { unregisterKey(); unregisterKey = null; }
  cur = next = obstacles = null;
  cols = rows = 0;
}

export function isConwayActive() { return active; }

function reset(c, r) {
  cols = c;
  rows = r;
  cur = new Uint8Array(c * r);
  next = new Uint8Array(c * r);
  obstacles = new Uint8Array(c * r);
  for (let i = 0; i < cur.length; i++) {
    cur[i] = Math.random() < INIT_DENSITY ? 1 : 0;
  }
}

function recomputeObstacles(CELL) {
  obstacles.fill(0);
  for (const sel of OBSTACLE_SELECTORS) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cx0 = Math.max(0, Math.floor(r.left / CELL));
      const cx1 = Math.min(cols, Math.ceil(r.right / CELL));
      const cy0 = Math.max(0, Math.floor(r.top / CELL));
      const cy1 = Math.min(rows, Math.ceil(r.bottom / CELL));
      for (let y = cy0; y < cy1; y++) {
        for (let x = cx0; x < cx1; x++) {
          obstacles[y * cols + x] = 1;
        }
      }
    }
  }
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
      const n = cur[rowU + xl] + cur[rowU + x] + cur[rowU + xr]
              + cur[rowM + xl]                  + cur[rowM + xr]
              + cur[rowD + xl] + cur[rowD + x] + cur[rowD + xr];
      const idx = rowM + x;
      if (obstacles[idx]) {
        next[idx] = 1;
      } else {
        next[idx] = (cur[idx] ? (n === 2 || n === 3) : (n === 3)) ? 1 : 0;
      }
    }
  }
  const tmp = cur; cur = next; next = tmp;
}

function rgba(c, a) { return `rgba(${c[0]},${c[1]},${c[2]},${a})`; }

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
