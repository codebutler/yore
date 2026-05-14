// Chomp — a maze-chase wallpaper game. The maze is whatever the windows
// happen to form: any 10px cell that overlaps a window / dock / h1 is a
// wall, and open cells fill with pellets. Drag windows mid-game and the
// maze reshapes (obstacles are re-snapshotted each frame). Arrow keys
// to move; touch a ghost and the round ends.

import { CELL } from '../../state.js';
import { pushHandler } from '../../keyboard.js';

const OBSTACLE_SELECTORS = [
  'cb-window:not(.minimized)',
  'cb-dock',
  'cb-dock-icon:not([empty])',
  '#content > h1',
];

// Game grid is 4× the desktop 10px grid — coarser corridors, fewer
// pellets, more navigable maze. Pellets render as 10×10 colored
// squares centered in each game cell, matching the pixel-art look.
const GCELL = CELL * 4;              // 40px per game cell
const CHOMPER_SPEED = 180;           // px/sec — scaled for the larger cells
const GHOST_SPEED = 150;
const CHOMPER_R = 12;                // fits comfortably in a 40px corridor
const GHOST_R = 12;
const COLLISION_DIST = CHOMPER_R + GHOST_R;
const PELLET_SIZE = 20;              // 2×2 desktop cells of color, centered in the 40px game cell
const PELLET_INSET = (40 - PELLET_SIZE) / 2;  // = 10 — aligns to desktop grid lines
const N_GHOSTS = 2;
const ALIGN_TOL = 3;                 // px — alignment slack for turning
const GHOST_SAFE_DIST_CELLS = 6;     // measured in game cells (40px each)

let active = false;
let canvas = null;
let ctx = null;
let dpr = 1;
let rafId = null;
let lastT = 0;
let unregisterKey = null;
let onResize = null;
let state = null;
let paused = false;

export function startChomp() {
  if (active) return;
  active = true;
  buildCanvas();
  resetGame();
  attach();
  lastT = performance.now();
  rafId = requestAnimationFrame(loop);
}

export function stopChomp() {
  if (!active) return;
  active = false;
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  detach();
  if (canvas) { canvas.remove(); canvas = null; }
  ctx = null;
  state = null;
}

export function isChompActive() { return active; }

function buildCanvas() {
  canvas = document.createElement('canvas');
  canvas.id = 'chomp-canvas';
  // pointer-events: none so windows underneath are still draggable —
  // dragging windows mid-game intentionally reshapes the maze.
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:10000;pointer-events:none';
  document.body.appendChild(canvas);
  dpr = window.devicePixelRatio || 1;
  canvas.width = window.innerWidth * dpr;
  canvas.height = window.innerHeight * dpr;
  ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
}

function getObstacleRects() {
  const out = [];
  for (const sel of OBSTACLE_SELECTORS) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        out.push({ el, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      }
    }
  }
  return out;
}

// A cell is a wall if its rect overlaps any obstacle rect. This is
// stricter than testing the center — it keeps the chomper from clipping
// the chrome of windows whose edges fall mid-cell.
function isWallCell(col, row, obstacles) {
  const x1 = col * GCELL;
  const y1 = row * GCELL;
  const x2 = x1 + GCELL;
  const y2 = y1 + GCELL;
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    if (x1 < o.right && x2 > o.left && y1 < o.bottom && y2 > o.top) return true;
  }
  return false;
}

function cellOf(x, y) {
  return { col: Math.floor(x / GCELL), row: Math.floor(y / GCELL) };
}

// The playfield wraps torus-style. Any entity that walks off one edge
// appears on the opposite side. Also clears the per-cell decision cache
// so the entity picks a fresh direction at the cell it lands in.
function wrap(e) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  let wrapped = false;
  if (e.x < 0)       { e.x += W; wrapped = true; }
  else if (e.x > W)  { e.x -= W; wrapped = true; }
  if (e.y < 0)       { e.y += H; wrapped = true; }
  else if (e.y > H)  { e.y -= H; wrapped = true; }
  if (wrapped) e.decidedAt = null;
}

function resetGame() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const cols = Math.floor(W / GCELL);
  const rows = Math.floor(H / GCELL);
  const obstacles = getObstacleRects();

  // Pick a starting cell for the chomper: spiral out from center.
  let startCol = Math.floor(cols / 2);
  let startRow = Math.floor(rows / 2);
  if (isWallCell(startCol, startRow, obstacles)) {
    outer: for (let r = 1; r < Math.max(cols, rows); r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const c = startCol + dx;
          const rr = startRow + dy;
          if (c >= 0 && c < cols && rr >= 0 && rr < rows && !isWallCell(c, rr, obstacles)) {
            startCol = c; startRow = rr;
            break outer;
          }
        }
      }
    }
  }

  // Pellets at every open cell.
  const pellets = new Set();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!isWallCell(c, r, obstacles)) pellets.add(c + ',' + r);
    }
  }
  pellets.delete(startCol + ',' + startRow);

  // Ghosts: random open cells far from the chomper.
  const ghosts = [];
  for (let i = 0; i < N_GHOSTS; i++) {
    let gc = startCol, gr = startRow;
    for (let a = 0; a < 200; a++) {
      const tc = Math.floor(Math.random() * cols);
      const tr = Math.floor(Math.random() * rows);
      if (isWallCell(tc, tr, obstacles)) continue;
      if (Math.hypot(tc - startCol, tr - startRow) < GHOST_SAFE_DIST_CELLS) continue;
      gc = tc; gr = tr; break;
    }
    ghosts.push({
      x: gc * GCELL + GCELL / 2,
      y: gr * GCELL + GCELL / 2,
      dirX: 0, dirY: 0,
    });
    pellets.delete(gc + ',' + gr);
  }

  state = {
    chomper: {
      x: startCol * GCELL + GCELL / 2,
      y: startRow * GCELL + GCELL / 2,
      dirX: 0, dirY: 0,
      queuedDirX: 0, queuedDirY: 0,
    },
    ghosts,
    pellets,
    obstacles,
    cols, rows,
    score: 0,
    totalPellets: pellets.size,
    phase: 'playing',                // 'playing' | 'won' | 'gameover'
  };
}

function attach() {
  unregisterKey = pushHandler('chomp', (e) => {
    if (!state) return false;
    if (e.key === 'Escape') { stopChomp(); return true; }
    if (state.phase !== 'playing') {
      if (e.key === ' ' || e.key === 'Enter') { resetGame(); paused = false; return true; }
      return false;
    }
    if (e.key === ' ') { paused = !paused; return true; }
    if (paused) return false;
    let dx = 0, dy = 0;
    if (e.key === 'ArrowUp') dy = -1;
    else if (e.key === 'ArrowDown') dy = 1;
    else if (e.key === 'ArrowLeft') dx = -1;
    else if (e.key === 'ArrowRight') dx = 1;
    else return false;
    state.chomper.queuedDirX = dx;
    state.chomper.queuedDirY = dy;
    return true;
  });
  onResize = () => {
    if (!canvas) return;
    dpr = window.devicePixelRatio || 1;
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  window.addEventListener('resize', onResize);
}

function detach() {
  if (unregisterKey) { unregisterKey(); unregisterKey = null; }
  window.removeEventListener('resize', onResize);
  onResize = null;
}

function isAxisAligned(coord) {
  const k = (coord - GCELL / 2) / GCELL;
  return Math.abs(k - Math.round(k)) * GCELL < ALIGN_TOL;
}

function snapToAxis(coord) {
  const k = (coord - GCELL / 2) / GCELL;
  return Math.round(k) * GCELL + GCELL / 2;
}

function updateChomper(dt) {
  const p = state.chomper;
  const obstacles = state.obstacles;
  const curCol = Math.floor(p.x / GCELL);
  const curRow = Math.floor(p.y / GCELL);
  const curKey = curCol + ',' + curRow;
  const aligned = isAxisAligned(p.x) && isAxisAligned(p.y);

  // 180° reversal: same axis, apply immediately so taps feel responsive.
  if (p.queuedDirX !== 0 && p.dirX !== 0 && p.queuedDirX === -p.dirX) {
    p.dirX = p.queuedDirX; p.queuedDirX = p.queuedDirY = 0;
  } else if (p.queuedDirY !== 0 && p.dirY !== 0 && p.queuedDirY === -p.dirY) {
    p.dirY = p.queuedDirY; p.queuedDirX = p.queuedDirY = 0;
  }

  // At a new cell center: snap, try queued direction, and stop if the
  // current direction hits a wall.
  if (aligned && p.decidedAt !== curKey) {
    p.x = curCol * GCELL + GCELL / 2;
    p.y = curRow * GCELL + GCELL / 2;
    p.decidedAt = curKey;

    if (p.queuedDirX !== 0 || p.queuedDirY !== 0) {
      if (!isWallCell(curCol + p.queuedDirX, curRow + p.queuedDirY, obstacles)) {
        p.dirX = p.queuedDirX; p.dirY = p.queuedDirY;
        p.queuedDirX = p.queuedDirY = 0;
      }
    }
    if (p.dirX || p.dirY) {
      if (isWallCell(curCol + p.dirX, curRow + p.dirY, obstacles)) {
        p.dirX = p.dirY = 0;
      }
    }
  } else if ((p.dirX === 0 && p.dirY === 0) && (p.queuedDirX || p.queuedDirY)) {
    // Stopped at a cell center waiting for input — try the queued direction now.
    if (!isWallCell(curCol + p.queuedDirX, curRow + p.queuedDirY, obstacles)) {
      p.x = curCol * GCELL + GCELL / 2;
      p.y = curRow * GCELL + GCELL / 2;
      p.dirX = p.queuedDirX; p.dirY = p.queuedDirY;
      p.queuedDirX = p.queuedDirY = 0;
    }
  }

  if (p.dirX || p.dirY) {
    p.x += p.dirX * CHOMPER_SPEED * dt;
    p.y += p.dirY * CHOMPER_SPEED * dt;
    wrap(p);
  }
}

function updateGhost(g, dt) {
  const obstacles = state.obstacles;
  // Re-decide direction only when we ENTER a new cell. The previous
  // code re-decided every frame while inside the alignment window
  // (which lasts a few frames), randomizing direction so often that
  // ghosts visually didn't move. Tracking `decidedAt` as the cell key
  // gates the decision to once per cell.
  const curCol = Math.floor(g.x / GCELL);
  const curRow = Math.floor(g.y / GCELL);
  const curKey = curCol + ',' + curRow;
  const aligned = isAxisAligned(g.x) && isAxisAligned(g.y);
  if (aligned && g.decidedAt !== curKey) {
    g.x = curCol * GCELL + GCELL / 2;
    g.y = curRow * GCELL + GCELL / 2;
    g.decidedAt = curKey;
    const opts = [];
    if (!isWallCell(curCol - 1, curRow, obstacles)) opts.push([-1, 0]);
    if (!isWallCell(curCol + 1, curRow, obstacles)) opts.push([ 1, 0]);
    if (!isWallCell(curCol, curRow - 1, obstacles)) opts.push([ 0,-1]);
    if (!isWallCell(curCol, curRow + 1, obstacles)) opts.push([ 0, 1]);
    const forward = opts.filter(([dx, dy]) => !(dx === -g.dirX && dy === -g.dirY));
    const pool = forward.length > 0 ? forward : opts;
    if (pool.length > 0) {
      const [dx, dy] = pool[(Math.random() * pool.length) | 0];
      g.dirX = dx; g.dirY = dy;
    } else {
      g.dirX = g.dirY = 0;
    }
  }

  if (g.dirX || g.dirY) {
    g.x += g.dirX * GHOST_SPEED * dt;
    g.y += g.dirY * GHOST_SPEED * dt;
    wrap(g);
  }
}

// Per-obstacle rebalance: when a window moves by (dx, dy), shift
// pellets — and the chomper / ghosts caught inside it — by the exact
// motion vector, so they emerge on the opposite side of the window.
// Net total pellets is preserved. The axes are handled independently:
// a window moved diagonally produces a clean horizontal-then-vertical
// pair of strip swaps instead of an L-shape that mismatches under a
// single global sort.

function rangeArr(a, b) {
  const out = [];
  for (let i = a; i < b; i++) out.push(i);
  return out;
}

function shiftPelletsStrip(leavingKeys, arrivingKeys) {
  const n = Math.min(leavingKeys.length, arrivingKeys.length);
  for (let i = 0; i < n; i++) {
    const ak = arrivingKeys[i];
    if (state.pellets.has(ak)) {
      state.pellets.delete(ak);
      state.pellets.add(leavingKeys[i]);
    }
  }
}

// Bounding-box overlap test (radius-aware). The chomper / ghosts are
// circles of radius R, so we need their whole body to clear the window,
// not just their center point.
function entityOverlapsRect(e, r, radius) {
  return e.x + radius > r.left && e.x - radius < r.right &&
         e.y + radius > r.top  && e.y - radius < r.bottom;
}

function shiftEntitiesByObstacle(prev, curr) {
  // Every frame the obstacle moves, check if it's now overlapping an
  // entity's body — and if so, pop the entity out to the opposite side
  // of the obstacle relative to the motion direction. Fires on any
  // motion, including sub-pixel drags.
  const dx = curr.left - prev.left;
  const dy = curr.top  - prev.top;
  if (dx === 0 && dy === 0) return;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const all = [
    { e: state.chomper, r: CHOMPER_R },
    ...state.ghosts.map(g => ({ e: g, r: GHOST_R })),
  ];
  for (const { e, r } of all) {
    if (!entityOverlapsRect(e, curr, r)) continue;
    // Snap the entity onto a game-cell center on the leaving side of
    // the obstacle. Both axes must land on cell centers — otherwise the
    // ghost AI never sees "aligned" again and gets stuck without a
    // direction.
    if (horizontal) {
      const targetCol = dx > 0
        ? Math.floor((curr.left  - r - 1) / GCELL)
        : Math.floor((curr.right + r) / GCELL);
      e.x = targetCol * GCELL + GCELL / 2;
      const otherRow = Math.round((e.y - GCELL / 2) / GCELL);
      e.y = otherRow * GCELL + GCELL / 2;
    } else {
      const targetRow = dy > 0
        ? Math.floor((curr.top    - r - 1) / GCELL)
        : Math.floor((curr.bottom + r) / GCELL);
      e.y = targetRow * GCELL + GCELL / 2;
      const otherCol = Math.round((e.x - GCELL / 2) / GCELL);
      e.x = otherCol * GCELL + GCELL / 2;
    }
    // Reset direction so the entity doesn't immediately walk back into
    // the window on its prior velocity. The decidedAt clear lets the
    // ghost (or chomper) re-pick a direction now that it's at a fresh
    // cell center.
    e.dirX = e.dirY = 0;
    if (e === state.chomper) e.queuedDirX = e.queuedDirY = 0;
    e.decidedAt = null;
    wrap(e);
  }
}

// Each obstacle has an "effective cell position" — floor(left / GCELL),
// floor(top / GCELL). This only changes when the window's edge crosses
// a 40px grid line. We only swap pellets on those crossings, so the
// shift fires once per cell-step regardless of sub-pixel drag motion.
// The obstacle's cell width/height is treated as constant during a drag
// (round of curr's pixel size), so leaving and arriving strips are
// always the same shape — a clean 1:1 swap.
function shiftPelletsAlongObstacle(prev, curr) {
  const prevCL = Math.floor(prev.left / GCELL);
  const prevCT = Math.floor(prev.top  / GCELL);
  const currCL = Math.floor(curr.left / GCELL);
  const currCT = Math.floor(curr.top  / GCELL);
  const cw = Math.max(1, Math.round((curr.right - curr.left) / GCELL));
  const ch = Math.max(1, Math.round((curr.bottom - curr.top) / GCELL));

  // X-phase
  const dx = currCL - prevCL;
  if (dx !== 0) {
    const absDx = Math.abs(dx);
    for (let i = 0; i < absDx; i++) {
      const leavingCol  = dx > 0 ? prevCL + i             : prevCL + cw - 1 - i;
      const arrivingCol = dx > 0 ? prevCL + cw + i        : prevCL - 1 - i;
      const leaving = [], arriving = [];
      for (let r = prevCT; r < prevCT + ch; r++) {
        leaving.push(leavingCol + ',' + r);
        arriving.push(arrivingCol + ',' + r);
      }
      shiftPelletsStrip(leaving, arriving);
    }
  }

  // Y-phase (uses curr's x range so it composes after the x shift)
  const dy = currCT - prevCT;
  if (dy !== 0) {
    const absDy = Math.abs(dy);
    for (let i = 0; i < absDy; i++) {
      const leavingRow  = dy > 0 ? prevCT + i             : prevCT + ch - 1 - i;
      const arrivingRow = dy > 0 ? prevCT + ch + i        : prevCT - 1 - i;
      const leaving = [], arriving = [];
      for (let c = currCL; c < currCL + cw; c++) {
        leaving.push(c + ',' + leavingRow);
        arriving.push(c + ',' + arrivingRow);
      }
      shiftPelletsStrip(leaving, arriving);
    }
  }
}

function rebalancePellets() {
  if (!state.prevObs) state.prevObs = new Map();
  for (const o of state.obstacles) {
    const prev = state.prevObs.get(o.el);
    if (prev) {
      const prevCL = Math.floor(prev.left / GCELL);
      const prevCT = Math.floor(prev.top  / GCELL);
      const currCL = Math.floor(o.left   / GCELL);
      const currCT = Math.floor(o.top    / GCELL);
      // Pellet swap on cell-step boundaries (so sub-pixel drag doesn't
      // double-trigger), entity push on any motion (so a slow drag
      // doesn't slide the window straight through the chomper).
      if (prevCL !== currCL || prevCT !== currCT) {
        shiftPelletsAlongObstacle(prev, o);
      }
      if (prev.left !== o.left || prev.top !== o.top) {
        shiftEntitiesByObstacle(prev, o);
      }
    }
  }
  state.prevObs.clear();
  for (const o of state.obstacles) {
    state.prevObs.set(o.el, { left: o.left, top: o.top, right: o.right, bottom: o.bottom });
  }
}

function update(dt) {
  if (!state) return;
  // Always refresh obstacles + run pellet rebalance — even in 'gameover'
  // or 'won' states. Otherwise dragging a window over stale pellets on
  // the end-screen leaves them visible on top of the moved window
  // (the canvas sits at z-index 10000, above all windows).
  state.obstacles = getObstacleRects();
  rebalancePellets();
  if (state.phase !== 'playing' || paused) return;

  updateChomper(dt);

  // Pellet eat (cell the chomper's center is in).
  const p = state.chomper;
  const c = cellOf(p.x, p.y);
  const k = c.col + ',' + c.row;
  if (state.pellets.has(k)) {
    state.pellets.delete(k);
    state.score++;
    if (state.pellets.size === 0) { state.phase = 'won'; return; }
  }

  for (let i = 0; i < state.ghosts.length; i++) {
    const g = state.ghosts[i];
    updateGhost(g, dt);
    if (Math.hypot(g.x - p.x, g.y - p.y) < COLLISION_DIST) {
      state.phase = 'gameover';
      return;
    }
  }
}

function render() {
  if (!state) return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const chomperColor = 'rgba(255, 220, 60, 0.95)';
  const ghostColor = isDark ? 'rgba(255, 110, 110, 0.92)' : 'rgba(200, 60, 60, 0.9)';
  // Slightly brighter than theme.fill, but at low alpha so a screen
  // full of pellets reads as a quiet background rather than a wall of
  // saturated cells.
  const pelletColor = isDark ? 'rgba(110, 180, 245, 0.4)' : 'rgba(50, 95, 175, 0.4)';
  const textColor   = isDark ? 'rgba(200, 225, 255, 0.95)' : 'rgba(40, 60, 120, 0.9)';
  const panelBg     = isDark ? 'rgba(20, 30, 50, 0.85)' : 'rgba(242, 246, 250, 0.9)';
  const panelBorder = isDark ? 'rgba(140, 195, 255, 0.6)' : 'rgba(40, 70, 140, 0.55)';

  ctx.clearRect(0, 0, W, H);

  // Pellets — colored squares centered in each game cell, sized so
  // edges land on desktop grid lines (PELLET_INSET is a multiple of
  // the 10px CELL).
  ctx.fillStyle = pelletColor;
  for (const key of state.pellets) {
    const ci = key.indexOf(',');
    const col = +key.slice(0, ci);
    const row = +key.slice(ci + 1);
    // Skip pellets whose cell visually overlaps any obstacle. Pellets
    // stay in state.pellets through window movement (so the count is
    // preserved by the swap), but at render time we hide any that
    // happen to share a cell with a window's actual rect — even partial
    // overlap — so nothing is ever drawn over chrome.
    if (isWallCell(col, row, state.obstacles)) continue;
    const x = col * GCELL + PELLET_INSET;
    const y = row * GCELL + PELLET_INSET;
    ctx.fillRect(x, y, PELLET_SIZE, PELLET_SIZE);
  }

  ctx.fillStyle = chomperColor;
  ctx.beginPath();
  ctx.arc(state.chomper.x, state.chomper.y, CHOMPER_R, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = ghostColor;
  for (let i = 0; i < state.ghosts.length; i++) {
    const g = state.ghosts[i];
    ctx.beginPath();
    ctx.arc(g.x, g.y, GHOST_R, 0, Math.PI * 2);
    ctx.fill();
  }

  // Score panel
  ctx.fillStyle = panelBg;
  ctx.fillRect(20, 20, 260, 36);
  ctx.strokeStyle = panelBorder;
  ctx.strokeRect(20.5, 20.5, 260, 36);
  ctx.fillStyle = textColor;
  ctx.font = '20px "VT323", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('CHOMP · ' + state.score + ' / ' + state.totalPellets, 32, 38);

  if (state.phase === 'gameover' || state.phase === 'won') {
    ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.55)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.font = '64px "VT323", monospace';
    ctx.fillText(state.phase === 'won' ? 'CLEARED!' : 'GAME OVER', W / 2, H / 2 - 30);
    ctx.font = '28px "VT323", monospace';
    ctx.fillText('Score: ' + state.score, W / 2, H / 2 + 16);
    ctx.font = '20px "VT323", monospace';
    ctx.fillText('Space to restart  ·  ESC to quit', W / 2, H / 2 + 56);
  } else if (paused) {
    ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.4)' : 'rgba(255, 255, 255, 0.4)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.font = '64px "VT323", monospace';
    ctx.fillText('PAUSED', W / 2, H / 2 - 10);
    ctx.font = '20px "VT323", monospace';
    ctx.fillText('SPACE to resume', W / 2, H / 2 + 36);
  }
}

function loop(now) {
  if (!active) return;
  const dt = Math.min((now - lastT) / 1000, 0.033);
  lastT = now;
  update(dt);
  render();
  rafId = requestAnimationFrame(loop);
}
