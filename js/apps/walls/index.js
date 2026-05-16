// Walls — JezzBall-style wallpaper. N balls bounce around the desktop;
// click to grow a horizontal or vertical wall outward from the click
// point. Walls advance until both ends lock against a boundary (viewport
// edge, locked wall, captured area, or visible window). When both ends
// lock, flood-fill from each ball's cell; any open cell the balls can't
// reach becomes captured. Capture ≥75% of the reachable area to clear
// the level. Balls touching a *growing* wall cost a life.
//
// Spacebar toggles wall direction. ESC quits. Click empty desktop to
// place a wall; clicks on windows/dock/buttons pass through so those
// stay interactive.

import { pushHandler } from '../../keyboard.js';
import { getObstacleRects } from '../../desktop-obstacles.js';

const CELL = 10;                  // 10px grid per CLAUDE.md
const BALL_R = 6;
const BALL_SPEED = 180;           // px/s
const WALL_SPEED = 700;           // px/s, each end of a growing wall
const TARGET_PCT = 0.75;
const START_LIVES = 3;
const LIFE_BONUS_PER_LEVEL = 1;
const POINTER_GUARD = 'cb-window, cb-taskbar, cb-desktop-icon, a, button, input, textarea, select, label';

// Cell states in the permanent bitmap.
const CELL_OPEN = 0;
const CELL_WALL = 2;
const CELL_CAPTURED = 3;

let active = false;
let canvas = null;
let ctx = null;
let dpr = 1;
let game = null;
let rafId = null;
let lastT = 0;
let unregisterKey = null;
let onDown = null;
let onMove = null;
let cols = 0;
let rows = 0;
let permanent = null;             // Uint8Array: 0=open, 2=wall, 3=captured
let obstacles = null;             // Uint8Array: 1 if cell is inside a window/dock/h1 this frame
let mouseX = 0;
let mouseY = 0;

export function startWalls() {
  if (active) return;
  active = true;
  buildCanvas();
  resizeGrid();
  resetGame();
  attachListeners();
  lastT = performance.now();
  rafId = requestAnimationFrame(loop);
}

export function stopWalls() {
  if (!active) return;
  active = false;
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  detachListeners();
  if (canvas) { canvas.remove(); canvas = null; }
  ctx = null;
  game = null;
  permanent = null;
  obstacles = null;
}

export function isWallsActive() { return active; }

function buildCanvas() {
  canvas = document.createElement('canvas');
  canvas.id = 'walls-canvas';
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:10000;pointer-events:none';
  document.body.appendChild(canvas);
  dpr = window.devicePixelRatio || 1;
  canvas.width = window.innerWidth * dpr;
  canvas.height = window.innerHeight * dpr;
  ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
}

function resizeGrid() {
  cols = Math.ceil(window.innerWidth / CELL);
  rows = Math.ceil(window.innerHeight / CELL);
  permanent = new Uint8Array(cols * rows);
  obstacles = new Uint8Array(cols * rows);
}

function resetGame() {
  game = {
    phase: 'play',                // 'play' | 'gameover' | 'levelclear'
    level: 1,
    lives: START_LIVES,
    score: 0,
    direction: 'v',               // 'v' | 'h' — orientation of the next wall
    wall: null,                   // current growing wall or null
    balls: [],
    coverage: 0,                  // 0..1 reported by last flood
    levelClearT: 0,
  };
  startLevel(1);
}

function startLevel(level) {
  game.level = level;
  game.phase = 'play';
  game.wall = null;
  permanent.fill(CELL_OPEN);
  refreshObstacles();
  spawnBalls(level + 1);          // level 1 → 2 balls, +1 per level
  game.coverage = 0;
}

function spawnBalls(n) {
  game.balls = [];
  const W = window.innerWidth;
  const H = window.innerHeight;
  for (let i = 0; i < n; i++) {
    let x, y, tries = 0;
    while (tries++ < 200) {
      x = BALL_R + Math.random() * (W - 2 * BALL_R);
      y = BALL_R + Math.random() * (H - 2 * BALL_R);
      if (!ballCollidesAt(x, y)) break;
    }
    // Random direction, fixed speed. 45°-ish angles so motion is
    // visually clearer than near-axis paths that look "stuck."
    const a = (Math.random() * 0.5 + 0.25) * Math.PI + (Math.floor(Math.random() * 4) * Math.PI / 2);
    game.balls.push({ x, y, vx: Math.cos(a) * BALL_SPEED, vy: Math.sin(a) * BALL_SPEED });
  }
}

function attachListeners() {
  unregisterKey = pushHandler('walls', (e) => {
    if (!active) return false;
    if (e.key === 'Escape') { stopWalls(); return true; }
    if (e.key === ' ' || e.code === 'Space') {
      if (game) game.direction = game.direction === 'v' ? 'h' : 'v';
      return true;
    }
    return false;
  });
  onMove = (e) => { mouseX = e.clientX; mouseY = e.clientY; };
  onDown = (e) => {
    if (!game) return;
    if (e.target.closest && e.target.closest(POINTER_GUARD)) return;
    if (e.button !== 0) return;
    if (game.phase === 'play') {
      if (game.wall) return;      // only one wall at a time
      startWall(e.clientX, e.clientY);
    } else {
      // game over or level clear → click to advance
      if (game.phase === 'gameover') {
        resetGame();
      } else if (game.phase === 'levelclear') {
        game.lives += LIFE_BONUS_PER_LEVEL;
        startLevel(game.level + 1);
      }
    }
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mousedown', onDown);
  window.addEventListener('resize', onResize);
}

function detachListeners() {
  if (unregisterKey) { unregisterKey(); unregisterKey = null; }
  window.removeEventListener('mousemove', onMove);
  window.removeEventListener('mousedown', onDown);
  window.removeEventListener('resize', onResize);
  onMove = onDown = null;
}

function onResize() {
  // Just resize the canvas — bitmaps would need careful reflow and the
  // game ends if you resize. Simpler: scale the canvas, keep the grid.
  if (!canvas) return;
  dpr = window.devicePixelRatio || 1;
  canvas.width = window.innerWidth * dpr;
  canvas.height = window.innerHeight * dpr;
  ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
}

function startWall(px, py) {
  refreshObstacles();
  const cx = Math.floor(px / CELL);
  const cy = Math.floor(py / CELL);
  if (cx < 0 || cx >= cols || cy < 0 || cy >= rows) return;
  if (isSolid(cx, cy)) return;    // clicked on something already solid
  game.wall = {
    dir: game.direction,
    cx, cy,
    // Floating-point cell offsets in each direction. end1 = negative
    // direction (up or left), end2 = positive direction (down or right).
    end1: 0, end2: 0,
    end1Locked: false,
    end2Locked: false,
  };
}

// Cell helpers ------------------------------------------------------------

function refreshObstacles() {
  obstacles.fill(0);
  for (const r of getObstacleRects()) {
    const c0 = Math.max(0, Math.floor(r.left / CELL));
    const c1 = Math.min(cols, Math.ceil(r.right / CELL));
    const r0 = Math.max(0, Math.floor(r.top / CELL));
    const r1 = Math.min(rows, Math.ceil(r.bottom / CELL));
    for (let y = r0; y < r1; y++) {
      for (let x = c0; x < c1; x++) obstacles[y * cols + x] = 1;
    }
  }
}

function isSolid(c, r) {
  if (c < 0 || c >= cols || r < 0 || r >= rows) return true;
  const i = r * cols + c;
  return permanent[i] !== CELL_OPEN || obstacles[i] === 1;
}

// Ball collision against permanent cells + obstacle bitmap + viewport.
function ballCollidesAt(x, y) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  if (x - BALL_R < 0 || x + BALL_R > W || y - BALL_R < 0 || y + BALL_R > H) return true;
  const c0 = Math.floor((x - BALL_R) / CELL);
  const c1 = Math.floor((x + BALL_R) / CELL);
  const r0 = Math.floor((y - BALL_R) / CELL);
  const r1 = Math.floor((y + BALL_R) / CELL);
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      if (isSolid(c, r)) return true;
    }
  }
  return false;
}

// Update ------------------------------------------------------------------

function update(dt) {
  if (!game || game.phase !== 'play') return;
  refreshObstacles();
  updateWall(dt);
  updateBalls(dt);
}

function updateWall(dt) {
  const w = game.wall;
  if (!w) return;

  // Advance unlocked ends.
  const stepCells = (WALL_SPEED * dt) / CELL;
  if (!w.end1Locked) w.end1 = advanceEnd(w, -1, w.end1, stepCells);
  if (!w.end2Locked) w.end2 = advanceEnd(w, +1, w.end2, stepCells);

  // Lock-check: if the next cell past current tip is solid, lock here.
  w.end1Locked = w.end1Locked || nextCellSolid(w, -1, w.end1);
  w.end2Locked = w.end2Locked || nextCellSolid(w, +1, w.end2);

  // Ball-vs-growing-wall collision. Any ball overlapping the wall's
  // pixel rect destroys the wall and costs a life. Checked BEFORE lock
  // commit so a ball that's currently passing through doesn't get
  // sealed inside on the same frame the wall locks.
  const wr = wallRect(w);
  for (const b of game.balls) {
    const br = { left: b.x - BALL_R, top: b.y - BALL_R, right: b.x + BALL_R, bottom: b.y + BALL_R };
    if (rectsOverlap(br, wr)) {
      game.wall = null;
      game.lives--;
      if (game.lives <= 0) game.phase = 'gameover';
      return;
    }
  }

  if (w.end1Locked && w.end2Locked) commitWall(w);
}

// Round end position to integer cell count when computing the next cell
// to check — fractional advancement means the "tip" lives between cells
// most of the time; we only lock when the next *integer* cell past the
// tip is solid.
function nextCellSolid(w, sign, end) {
  const tip = Math.floor(end);
  const next = tip + 1;
  if (w.dir === 'v') {
    const r = w.cy + sign * next;
    return isSolid(w.cx, r);
  } else {
    const c = w.cx + sign * next;
    return isSolid(c, w.cy);
  }
}

function advanceEnd(w, sign, end, stepCells) {
  // Walk one cell at a time so we never overshoot through a solid.
  let cur = end;
  let remaining = stepCells;
  while (remaining > 0) {
    const tip = Math.floor(cur);
    const nextInt = tip + 1;
    // If the next integer cell is solid, clamp progress to just before it.
    const nextSolid = w.dir === 'v'
      ? isSolid(w.cx, w.cy + sign * nextInt)
      : isSolid(w.cx + sign * nextInt, w.cy);
    if (nextSolid) {
      // Clamp to current integer tip (don't enter the solid cell).
      cur = tip;
      break;
    }
    const advance = Math.min(remaining, nextInt - cur);
    cur += advance;
    remaining -= advance;
  }
  return cur;
}

// Pixel rect for a wall (growing or fully grown), spanning origin ±
// integer end cells, 1 cell thick.
function wallRect(w) {
  const tip1 = Math.floor(w.end1);
  const tip2 = Math.floor(w.end2);
  if (w.dir === 'v') {
    return {
      left: w.cx * CELL,
      right: (w.cx + 1) * CELL,
      top: (w.cy - tip1) * CELL,
      bottom: (w.cy + tip2 + 1) * CELL,
    };
  }
  return {
    left: (w.cx - tip1) * CELL,
    right: (w.cx + tip2 + 1) * CELL,
    top: w.cy * CELL,
    bottom: (w.cy + 1) * CELL,
  };
}

function commitWall(w) {
  // Bake the wall into the permanent bitmap.
  const tip1 = Math.floor(w.end1);
  const tip2 = Math.floor(w.end2);
  if (w.dir === 'v') {
    for (let k = -tip1; k <= tip2; k++) {
      const r = w.cy + k;
      if (r >= 0 && r < rows) permanent[r * cols + w.cx] = CELL_WALL;
    }
  } else {
    for (let k = -tip1; k <= tip2; k++) {
      const c = w.cx + k;
      if (c >= 0 && c < cols) permanent[w.cy * cols + c] = CELL_WALL;
    }
  }
  game.wall = null;
  floodCapture();
  // Coverage check.
  const cov = computeCoverage();
  game.coverage = cov;
  if (cov >= TARGET_PCT) {
    game.phase = 'levelclear';
    game.levelClearT = performance.now();
    game.score += Math.floor(cov * 100) * 10 * game.level;
  }
}

// Flood-fill from each ball's cell across open, non-obstacle cells;
// anything not reached becomes captured. After this, balls trapped in a
// small region get squeezed.
function floodCapture() {
  const visited = new Uint8Array(cols * rows);
  const queue = [];
  let head = 0;
  for (const b of game.balls) {
    // If a window is currently sitting on top of the ball, the ball's
    // own cell is obstacle=1 and would fail to seed — meaning *no*
    // seeds, meaning the whole field gets captured spuriously. Fall
    // back to the nearest open non-obstacle cell via spiral search.
    const seed = findOpenSeed(Math.floor(b.x / CELL), Math.floor(b.y / CELL));
    if (seed < 0 || visited[seed]) continue;
    visited[seed] = 1;
    queue.push(seed);
  }
  while (head < queue.length) {
    const i = queue[head++];
    const c = i % cols;
    const r = (i - c) / cols;
    if (c > 0)        tryVisit(i - 1,         visited, queue);
    if (c < cols - 1) tryVisit(i + 1,         visited, queue);
    if (r > 0)        tryVisit(i - cols,      visited, queue);
    if (r < rows - 1) tryVisit(i + cols,      visited, queue);
  }
  for (let i = 0; i < cols * rows; i++) {
    if (!visited[i] && permanent[i] === CELL_OPEN && obstacles[i] === 0) {
      permanent[i] = CELL_CAPTURED;
    }
  }
}

function findOpenSeed(c, r) {
  // Spiral outward up to ~20 cells for an open, non-obstacle cell.
  for (let radius = 0; radius < 20; radius++) {
    for (let dr = -radius; dr <= radius; dr++) {
      for (let dc = -radius; dc <= radius; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== radius) continue;
        const nc = c + dc, nr = r + dr;
        if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
        const i = nr * cols + nc;
        if (permanent[i] === CELL_OPEN && obstacles[i] === 0) return i;
      }
    }
  }
  return -1;
}

function tryVisit(i, visited, queue) {
  if (visited[i]) return;
  if (permanent[i] !== CELL_OPEN) return;
  if (obstacles[i] === 1) return;
  visited[i] = 1;
  queue.push(i);
}

// Coverage = captured / (captured + reachable open). Window cells are
// excluded entirely so window placement neither helps nor hurts.
function computeCoverage() {
  let captured = 0, open = 0;
  for (let i = 0; i < cols * rows; i++) {
    if (obstacles[i] === 1) continue;
    const c = permanent[i];
    if (c === CELL_CAPTURED) captured++;
    else if (c === CELL_WALL) captured++; // walls count as captured for % purposes
    else if (c === CELL_OPEN) open++;
  }
  const denom = captured + open;
  return denom === 0 ? 1 : captured / denom;
}

function updateBalls(dt) {
  // X axis then Y axis. If the new position is solid, flip that velocity
  // component and don't advance on this axis. Inelegant for diagonal
  // grazes but handles cells-as-walls fine for small balls.
  for (const b of game.balls) {
    const nx = b.x + b.vx * dt;
    if (ballCollidesAt(nx, b.y)) {
      b.vx = -b.vx;
    } else {
      b.x = nx;
    }
    const ny = b.y + b.vy * dt;
    if (ballCollidesAt(b.x, ny)) {
      b.vy = -b.vy;
    } else {
      b.y = ny;
    }
    // Sanity nudge: if a window dragged onto the ball pushed it inside a
    // solid region, hop along axes to try to escape so we don't freeze
    // the ball forever.
    if (ballCollidesAt(b.x, b.y)) {
      for (let step = 1; step < 12; step++) {
        if (!ballCollidesAt(b.x + step, b.y)) { b.x += step; break; }
        if (!ballCollidesAt(b.x - step, b.y)) { b.x -= step; break; }
        if (!ballCollidesAt(b.x, b.y + step)) { b.y += step; break; }
        if (!ballCollidesAt(b.x, b.y - step)) { b.y -= step; break; }
      }
    }
  }
}

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

// Render ------------------------------------------------------------------

function render() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const accent      = isDark ? 'rgba(220, 240, 255, 1)'   : 'rgba(20, 50, 120, 1)';
  const accentDim   = isDark ? 'rgba(220, 240, 255, 0.55)': 'rgba(20, 50, 120, 0.55)';
  const capturedFill= isDark ? 'rgba(140, 195, 255, 0.18)': 'rgba(40, 70, 140, 0.12)';
  const panelBg     = isDark ? 'rgba(20, 30, 50, 0.85)'   : 'rgba(242, 246, 250, 0.9)';
  const panelBorder = isDark ? 'rgba(140, 195, 255, 0.6)' : 'rgba(40, 70, 140, 0.55)';
  const text        = isDark ? 'rgba(200, 225, 255, 0.95)': 'rgba(40, 60, 120, 0.9)';

  ctx.clearRect(0, 0, W, H);

  // Captured area — fill once per cell. Rendered as a big imageData
  // would be faster, but fillRect on a ~30k-cell grid is still <2ms.
  ctx.fillStyle = capturedFill;
  for (let r = 0; r < rows; r++) {
    let runStart = -1;
    for (let c = 0; c < cols; c++) {
      const v = permanent[r * cols + c];
      const isCap = v === CELL_CAPTURED;
      if (isCap && runStart < 0) runStart = c;
      else if (!isCap && runStart >= 0) {
        ctx.fillRect(runStart * CELL, r * CELL, (c - runStart) * CELL, CELL);
        runStart = -1;
      }
    }
    if (runStart >= 0) ctx.fillRect(runStart * CELL, r * CELL, (cols - runStart) * CELL, CELL);
  }

  // Locked walls.
  ctx.fillStyle = accent;
  for (let r = 0; r < rows; r++) {
    let runStart = -1;
    for (let c = 0; c < cols; c++) {
      const v = permanent[r * cols + c];
      const isWall = v === CELL_WALL;
      if (isWall && runStart < 0) runStart = c;
      else if (!isWall && runStart >= 0) {
        ctx.fillRect(runStart * CELL, r * CELL, (c - runStart) * CELL, CELL);
        runStart = -1;
      }
    }
    if (runStart >= 0) ctx.fillRect(runStart * CELL, r * CELL, (cols - runStart) * CELL, CELL);
  }

  // Growing wall.
  if (game.wall) {
    const wr = wallRect(game.wall);
    ctx.fillStyle = accentDim;
    ctx.fillRect(wr.left, wr.top, wr.right - wr.left, wr.bottom - wr.top);
    // Bright tips at each unlocked end.
    ctx.fillStyle = accent;
    if (!game.wall.end1Locked) {
      if (game.wall.dir === 'v') ctx.fillRect(wr.left, wr.top, CELL, CELL);
      else ctx.fillRect(wr.left, wr.top, CELL, CELL);
    }
    if (!game.wall.end2Locked) {
      if (game.wall.dir === 'v') ctx.fillRect(wr.left, wr.bottom - CELL, CELL, CELL);
      else ctx.fillRect(wr.right - CELL, wr.top, CELL, CELL);
    }
  }

  // Balls.
  ctx.fillStyle = accent;
  for (const b of game.balls) {
    ctx.beginPath();
    ctx.arc(b.x, b.y, BALL_R, 0, Math.PI * 2);
    ctx.fill();
  }

  // Cursor direction indicator.
  if (game.phase === 'play' && !game.wall) {
    ctx.strokeStyle = accentDim;
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (game.direction === 'v') {
      ctx.moveTo(mouseX, mouseY - 14);
      ctx.lineTo(mouseX, mouseY + 14);
    } else {
      ctx.moveTo(mouseX - 14, mouseY);
      ctx.lineTo(mouseX + 14, mouseY);
    }
    ctx.stroke();
  }

  // HUD.
  const pct = Math.floor(game.coverage * 100);
  const dirGlyph = game.direction === 'v' ? '↕' : '↔';
  const hudText = `WALLS · LV ${game.level} · ${pct}%/${Math.floor(TARGET_PCT * 100)}% · LIVES ${game.lives} · DIR ${dirGlyph} (space)`;
  ctx.fillStyle = panelBg;
  ctx.fillRect(20, 20, 460, 36);
  ctx.strokeStyle = panelBorder;
  ctx.strokeRect(20.5, 20.5, 460, 36);
  ctx.fillStyle = text;
  ctx.font = '20px "VT323", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(hudText, 32, 38);

  if (game.phase === 'gameover') {
    ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.55)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = text;
    ctx.textAlign = 'center';
    ctx.font = '64px "VT323", monospace';
    ctx.fillText('GAME OVER', W / 2, H / 2 - 30);
    ctx.font = '28px "VT323", monospace';
    ctx.fillText('Score: ' + game.score, W / 2, H / 2 + 16);
    ctx.font = '20px "VT323", monospace';
    ctx.fillText('Click to restart  ·  ESC to quit', W / 2, H / 2 + 56);
  } else if (game.phase === 'levelclear') {
    ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.55)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = text;
    ctx.textAlign = 'center';
    ctx.font = '64px "VT323", monospace';
    ctx.fillText('LEVEL ' + game.level + ' CLEARED', W / 2, H / 2 - 30);
    ctx.font = '28px "VT323", monospace';
    ctx.fillText(pct + '% captured  ·  Score ' + game.score, W / 2, H / 2 + 16);
    ctx.font = '20px "VT323", monospace';
    ctx.fillText('Click for next level  ·  ESC to quit', W / 2, H / 2 + 56);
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
