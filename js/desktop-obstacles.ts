// Shared "what are the windows / dock / chrome doing right now" service.
// Every wallpaper game used to redefine the same OBSTACLE_SELECTORS array
// and the same querySelectorAll-and-rect loop; this centralises both.
//
// Two views into the same data:
//   getObstacleRects()        — bounding boxes for collision / raycasting
//                               (sonar, arkanoid, snow, mines, invaders).
//   getObstacleCellSet(cell)  — Set<"x,y"> for grid-based games
//                               (snake, chomp).
//   fillObstacleMask(buf, cell, cols, rows) — Uint8Array fill for
//                                              sims that need a per-cell
//                                              mask (conway, mandelbrot,
//                                              turing).
//
// The default selector covers the desktop chrome (windows, dock, dock
// icons, the watermark h1). Pass a custom array for games that want a
// narrower set — e.g. Invaders only treats windows as walls so its
// fleet can march over the dock.

import { getWindowsInGroup } from "./window-manager/index.ts";

const DEFAULT_SELECTORS = [".yore-window:not(.minimized)", "#yore-taskbar", "yore-desktop-icon"];

// A hit-able desktop window: an HTMLElement carrying the frame renderer's
// toggleCollapse expando (wallpaper "bricks" are real windows).
type WindowEl = HTMLElement & { toggleCollapse?: () => void };

const EDGE_MARGIN_PX = 30;

// A stable per-element identity string, so a caller that can't hold the element
// (a DOM-free toy game behind the toy-shell host, which only sees plain rects)
// can still correlate the SAME obstacle across frames — chomp keys its
// per-window pellet-rebalancing map on this. WeakMap-backed so entries vanish
// with their elements and never leak.
const obstacleIds = new WeakMap<Element, string>();
let nextObstacleId = 1;
function obstacleId(el: Element): string {
  let id = obstacleIds.get(el);
  if (!id) obstacleIds.set(el, (id = "obs" + nextObstacleId++));
  return id;
}

export function getObstacleRects(selectors = DEFAULT_SELECTORS) {
  const out = [];
  for (const sel of selectors) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      out.push({
        el,
        id: obstacleId(el),
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
      });
    }
  }
  return out;
}

// Per-cell occupancy set. Cells are identified as "col,row" strings; any
// game cell that overlaps an obstacle rect (even partially) is included.
export function getObstacleCellSet(cellSize: number, selectors = DEFAULT_SELECTORS) {
  const set = new Set<string>();
  for (const r of getObstacleRects(selectors)) {
    const cx0 = Math.floor(r.left / cellSize);
    const cx1 = Math.ceil(r.right / cellSize);
    const cy0 = Math.floor(r.top / cellSize);
    const cy1 = Math.ceil(r.bottom / cellSize);
    for (let x = cx0; x < cx1; x++) {
      for (let y = cy0; y < cy1; y++) set.add(x + "," + y);
    }
  }
  return set;
}

// Fill an existing Uint8Array (1 = blocked, 0 = open) for a fixed-grid
// sim. Caller owns the buffer; we only write to it. Out-of-bounds cells
// are clipped.
export function fillObstacleMask(
  buf: number[] | Uint8Array,
  cellSize: number,
  cols: number,
  rows: number,
  selectors = DEFAULT_SELECTORS,
) {
  buf.fill(0);
  for (const r of getObstacleRects(selectors)) {
    const cx0 = Math.max(0, Math.floor(r.left / cellSize));
    const cx1 = Math.min(cols, Math.ceil(r.right / cellSize));
    const cy0 = Math.max(0, Math.floor(r.top / cellSize));
    const cy1 = Math.min(rows, Math.ceil(r.bottom / cellSize));
    for (let y = cy0; y < cy1; y++) {
      for (let x = cx0; x < cx1; x++) buf[y * cols + x] = 1;
    }
  }
}

// Resolve an obstacle id (from getObstacleRects's stable id) back to its
// element and "punch" it — collapse the window and nudge it (+ its cluster
// group) by (dx, dy). This is the DOM-owning half of a wallpaper game's
// hit-obstacle reaction (Arkanoid): the game itself only ever sees id+bounds
// (ToyHost v2 is DOM-free), so it calls through this seam instead of holding
// an element reference.
export function punchObstacle(id: string, dx: number, dy: number) {
  const hit = getObstacleRects().find((r) => r.id === id);
  if (!hit) return;
  const el = hit.el as WindowEl;
  if (!el.classList.contains("yore-window")) return;
  if (typeof el.toggleCollapse === "function") el.toggleCollapse();
  const group = el.getAttribute("group");
  const members: WindowEl[] = group ? (getWindowsInGroup(group) as WindowEl[]) : [el];
  const W = window.innerWidth;
  const H = window.innerHeight;
  for (const m of members) {
    const left = parseFloat(m.style.left) || 0;
    const top = parseFloat(m.style.top) || 0;
    const newLeft = Math.max(
      -m.offsetWidth + EDGE_MARGIN_PX,
      Math.min(W - EDGE_MARGIN_PX, left + dx),
    );
    const newTop = Math.max(0, Math.min(H - EDGE_MARGIN_PX, top + dy));
    m.style.left = newLeft + "px";
    m.style.top = newTop + "px";
  }
}
