// Minesweeper as a desktop wallpaper. The minefield covers the visible
// desktop; any cell overlapping a window / dock / h1 is excluded from
// the playfield (its real estate stays available for the underlying UI).
//
// Same wiring trick as Chomp: the canvas itself is pointer-events:none
// so windows underneath stay draggable. We capture clicks at the
// document level, hit-test the cell, and only handle the click if it
// landed on an open (non-wall) cell. Right-click flags a cell *and*
// preempts the desktop context menu via capture-phase preventDefault.
//
// First click is always safe (mines are placed AFTER the first click,
// excluding the click + its 8 neighbours), so the opening move always
// expands a usable region. ESC quits, R restarts.

import { CELL } from '../../state.js';
import { pushHandler, isTextInput } from '../../keyboard.js';
import { getObstacleRects } from '../../desktop-obstacles.js';

const GCELL = CELL * 4;          // 40px game cells — readable, matches Chomp's coarseness
const MINE_DENSITY = 0.12;       // fraction of open cells that become mines

let active = false;
let canvas = null;
let ctx = null;
let dpr = 1;
let rafId = null;
let unregisterKey = null;
let onClick = null;
let onContext = null;
let onResize = null;
let state = null;

export function startMines() {
  if (active) return;
  active = true;
  buildCanvas();
  resetGame();
  attach();
  rafId = requestAnimationFrame(loop);
}

export function stopMines() {
  if (!active) return;
  active = false;
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  detach();
  if (canvas) { canvas.remove(); canvas = null; }
  ctx = null;
  state = null;
}

export function isMinesActive() { return active; }

function buildCanvas() {
  canvas = document.createElement('canvas');
  canvas.id = 'mines-canvas';
  // pointer-events: none so windows underneath stay draggable. We
  // listen for clicks/contextmenu on the document instead and hit-test
  // the cell ourselves — same trick Chomp uses.
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:10000;pointer-events:none';
  document.body.appendChild(canvas);
  sizeCanvas();
}

function sizeCanvas() {
  if (!canvas) return;
  dpr = window.devicePixelRatio || 1;
  canvas.width = window.innerWidth * dpr;
  canvas.height = window.innerHeight * dpr;
  ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function isWallRect(col, row, obstacles) {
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

function idx(c, r) { return r * state.cols + c; }
function inBounds(c, r) { return c >= 0 && c < state.cols && r >= 0 && r < state.rows; }

function neighbours(c, r) {
  const out = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nc = c + dx, nr = r + dy;
      if (inBounds(nc, nr)) out.push([nc, nr]);
    }
  }
  return out;
}

function resetGame() {
  const cols = Math.floor(window.innerWidth / GCELL);
  const rows = Math.floor(window.innerHeight / GCELL);
  const obstacles = getObstacleRects();

  // Snapshot wall cells once at game start. Moving a window mid-round
  // doesn't reshape the field — keeps the game coherent and avoids
  // mines silently appearing under newly-uncovered cells.
  const cells = new Array(cols * rows);
  let openCount = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const wall = isWallRect(c, r, obstacles);
      cells[r * cols + c] = { wall, mine: false, revealed: false, flagged: false, n: 0 };
      if (!wall) openCount++;
    }
  }

  state = {
    cols, rows, cells,
    totalOpen: openCount,
    totalMines: Math.max(1, Math.floor(openCount * MINE_DENSITY)),
    revealedCount: 0,
    flagCount: 0,
    phase: 'fresh',                 // 'fresh' | 'playing' | 'won' | 'lost'
    startedAt: 0,
    endedAt: 0,
    losingIdx: -1,
  };
}

function placeMines(safeC, safeR) {
  const forbidden = new Set();
  forbidden.add(idx(safeC, safeR));
  for (const [nc, nr] of neighbours(safeC, safeR)) forbidden.add(idx(nc, nr));
  // Open cells not in the safe zone form the candidate pool.
  const candidates = [];
  for (let i = 0; i < state.cells.length; i++) {
    if (state.cells[i].wall) continue;
    if (forbidden.has(i)) continue;
    candidates.push(i);
  }
  // Fisher-Yates partial shuffle: pick the first N indices.
  const want = Math.min(state.totalMines, candidates.length);
  for (let i = 0; i < want; i++) {
    const j = i + Math.floor(Math.random() * (candidates.length - i));
    const tmp = candidates[i]; candidates[i] = candidates[j]; candidates[j] = tmp;
    state.cells[candidates[i]].mine = true;
  }
  state.totalMines = want;

  // Compute neighbour counts for non-mine open cells.
  for (let r = 0; r < state.rows; r++) {
    for (let c = 0; c < state.cols; c++) {
      const cell = state.cells[idx(c, r)];
      if (cell.wall || cell.mine) continue;
      let n = 0;
      for (const [nc, nr] of neighbours(c, r)) {
        const nb = state.cells[idx(nc, nr)];
        if (nb && !nb.wall && nb.mine) n++;
      }
      cell.n = n;
    }
  }
}

function reveal(c, r) {
  const stack = [[c, r]];
  while (stack.length) {
    const [cc, rr] = stack.pop();
    const cell = state.cells[idx(cc, rr)];
    if (!cell || cell.wall || cell.revealed || cell.flagged) continue;
    cell.revealed = true;
    if (cell.mine) {
      state.phase = 'lost';
      state.losingIdx = idx(cc, rr);
      state.endedAt = performance.now();
      // Flip every mine open so the player sees the field.
      for (const m of state.cells) if (m.mine) m.revealed = true;
      return;
    }
    state.revealedCount++;
    if (cell.n === 0) {
      for (const [nc, nr] of neighbours(cc, rr)) stack.push([nc, nr]);
    }
  }
}

function checkWin() {
  return state.revealedCount === state.totalOpen - state.totalMines;
}

function cellAt(clientX, clientY) {
  const c = Math.floor(clientX / GCELL);
  const r = Math.floor(clientY / GCELL);
  if (!inBounds(c, r)) return null;
  return { c, r };
}

function handleClick(clientX, clientY, isRight) {
  if (!state) return false;
  if (state.phase === 'won' || state.phase === 'lost') {
    // Click anywhere on a finished round to start a new one.
    resetGame();
    return true;
  }
  const hit = cellAt(clientX, clientY);
  if (!hit) return false;
  const cell = state.cells[idx(hit.c, hit.r)];
  if (!cell || cell.wall) return false;          // window/dock area — let the click pass through

  if (isRight) {
    if (cell.revealed) return true;              // consume but no-op
    cell.flagged = !cell.flagged;
    state.flagCount += cell.flagged ? 1 : -1;
    return true;
  }

  if (cell.flagged) return true;                 // flagged cells can't be revealed by a left-click

  if (state.phase === 'fresh') {
    placeMines(hit.c, hit.r);
    state.phase = 'playing';
    state.startedAt = performance.now();
  }
  reveal(hit.c, hit.r);
  if (state.phase !== 'lost' && checkWin()) {
    state.phase = 'won';
    state.endedAt = performance.now();
    // Auto-flag remaining mines for a tidy finish.
    for (const m of state.cells) if (m.mine && !m.flagged) { m.flagged = true; state.flagCount++; }
  }
  return true;
}

function attach() {
  unregisterKey = pushHandler('mines', (e) => {
    if (!state) return false;
    if (e.key === 'Escape') { stopMines(); return true; }
    if ((e.key === 'r' || e.key === 'R') && !isTextInput(e)) { resetGame(); return true; }
    return false;
  });
  // Capture-phase so we get a chance to preventDefault BEFORE the desktop
  // context-menu handler at bubble phase fires its own preventDefault +
  // openMenu. Without capture, the desktop menu would briefly appear on
  // every flag.
  onClick = (e) => {
    if (e.button !== 0) return;
    if (handleClick(e.clientX, e.clientY, false)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  onContext = (e) => {
    if (handleClick(e.clientX, e.clientY, true)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  onResize = () => {
    sizeCanvas();
    // Field dimensions depend on viewport size — rebuild rather than try
    // to shoehorn old state into a different grid. Game in progress is
    // discarded, which is the same behaviour the Chomp wallpaper has.
    resetGame();
  };
  document.addEventListener('click', onClick, true);
  document.addEventListener('contextmenu', onContext, true);
  window.addEventListener('resize', onResize);
}

function detach() {
  if (unregisterKey) { unregisterKey(); unregisterKey = null; }
  document.removeEventListener('click', onClick, true);
  document.removeEventListener('contextmenu', onContext, true);
  window.removeEventListener('resize', onResize);
  onClick = onContext = onResize = null;
}

const NUMBER_COLORS_LIGHT = [
  null,
  'rgb(31, 95, 191)',   // 1 blue
  'rgb(47, 138, 58)',   // 2 green
  'rgb(201, 48, 48)',   // 3 red
  'rgb(91, 42, 140)',   // 4 purple
  'rgb(138, 58, 31)',   // 5 maroon
  'rgb(42, 140, 140)',  // 6 teal
  'rgb(20, 30, 50)',    // 7 ink
  'rgb(80, 80, 90)',    // 8 gray
];
const NUMBER_COLORS_DARK = [
  null,
  'rgb(122, 180, 255)',
  'rgb(111, 208, 120)',
  'rgb(255, 133, 133)',
  'rgb(195, 155, 255)',
  'rgb(255, 174, 124)',
  'rgb(123, 228, 228)',
  'rgb(225, 235, 250)',
  'rgb(170, 180, 200)',
];

function elapsedSec() {
  if (!state.startedAt) return 0;
  const end = state.endedAt || performance.now();
  return Math.min(999, Math.floor((end - state.startedAt) / 1000));
}

function render() {
  if (!state) return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const numberColors = isDark ? NUMBER_COLORS_DARK : NUMBER_COLORS_LIGHT;
  const unrevealedFill = isDark ? 'rgba(120, 180, 255, 0.10)' : 'rgba(50, 95, 175, 0.07)';
  const unrevealedStroke = isDark ? 'rgba(120, 180, 255, 0.22)' : 'rgba(50, 95, 175, 0.18)';
  const revealedFill = isDark ? 'rgba(120, 180, 255, 0.03)' : 'rgba(50, 95, 175, 0.025)';
  const flagColor = isDark ? 'rgba(255, 133, 133, 0.95)' : 'rgba(201, 48, 48, 0.9)';
  const mineHitFill = 'rgba(201, 48, 48, 0.85)';
  const textColor = isDark ? 'rgba(200, 225, 255, 0.95)' : 'rgba(40, 60, 120, 0.9)';
  const panelBg = isDark ? 'rgba(20, 30, 50, 0.85)' : 'rgba(242, 246, 250, 0.9)';
  const panelBorder = isDark ? 'rgba(140, 195, 255, 0.6)' : 'rgba(40, 70, 140, 0.55)';

  ctx.clearRect(0, 0, W, H);

  // One pass over the field. Wall cells render nothing — the underlying
  // window/dock is left visible.
  for (let r = 0; r < state.rows; r++) {
    for (let c = 0; c < state.cols; c++) {
      const cell = state.cells[idx(c, r)];
      if (cell.wall) continue;
      const x = c * GCELL;
      const y = r * GCELL;

      if (cell.revealed) {
        if (cell.mine) {
          ctx.fillStyle = (idx(c, r) === state.losingIdx) ? mineHitFill : unrevealedFill;
          ctx.fillRect(x, y, GCELL, GCELL);
          drawPixelBomb(x + GCELL / 2, y + GCELL / 2, 22, textColor);
        } else {
          ctx.fillStyle = revealedFill;
          ctx.fillRect(x, y, GCELL, GCELL);
          if (cell.n > 0) {
            drawGlyph(x + GCELL / 2, y + GCELL / 2, String(cell.n), numberColors[cell.n], 22, true);
          }
        }
      } else {
        ctx.fillStyle = unrevealedFill;
        ctx.fillRect(x, y, GCELL, GCELL);
        ctx.strokeStyle = unrevealedStroke;
        ctx.strokeRect(x + 0.5, y + 0.5, GCELL - 1, GCELL - 1);
        if (cell.flagged) {
          drawPixelFlag(x + GCELL / 2, y + GCELL / 2, 22, flagColor);
        }
      }
    }
  }

  // HUD top-left, identical placement to Chomp's score panel.
  const remaining = state.totalMines - state.flagCount;
  const sec = elapsedSec();
  const hud = `MINES · ${String(remaining).padStart(3, '0')}  ⏱ ${String(sec).padStart(3, '0')}  R restart · ESC quit`;
  ctx.font = '20px "VT323", monospace';
  const padX = 12;
  const w = ctx.measureText(hud).width + padX * 2;
  ctx.fillStyle = panelBg;
  ctx.fillRect(20, 20, w, 36);
  ctx.strokeStyle = panelBorder;
  ctx.strokeRect(20.5, 20.5, w, 36);
  ctx.fillStyle = textColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(hud, 20 + padX, 38);

  if (state.phase === 'won' || state.phase === 'lost') {
    ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.55)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.font = '64px "VT323", monospace';
    ctx.fillText(state.phase === 'won' ? 'CLEARED!' : 'BOOM', W / 2, H / 2 - 30);
    ctx.font = '24px "VT323", monospace';
    ctx.fillText(`Time: ${sec}s`, W / 2, H / 2 + 16);
    ctx.font = '20px "VT323", monospace';
    ctx.fillText('Click anywhere · R · ESC', W / 2, H / 2 + 56);
  }
}

function drawGlyph(cx, cy, text, color, sizePx, bold) {
  ctx.fillStyle = color;
  ctx.font = (bold ? '700 ' : '') + sizePx + 'px "VT323", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy);
}

// Pixel-art bomb in Pixelarticons style. Same shape as img/icons/bomb.svg.
// Drawn directly to canvas (vs. fetched+rasterized) because every glyph
// in mines is recoloured per-theme and per-mine, and the SVG would have
// to be re-rasterized for each color combination.
function drawPixelBomb(cx, cy, size, color) {
  ctx.fillStyle = color;
  const s = size / 24;
  const x0 = cx - size / 2;
  const y0 = cy - size / 2;
  const px = (x, y, w, h) => ctx.fillRect(x0 + x * s, y0 + y * s, w * s, h * s);
  // Body outline (chamfered round)
  px(8, 8, 8, 2);
  px(8, 18, 8, 2);
  px(6, 10, 2, 8);
  px(16, 10, 2, 8);
  // Body fill
  px(8, 10, 8, 8);
  // Fuse going up-right
  px(13, 6, 2, 2);
  px(14, 4, 2, 2);
  px(16, 2, 2, 2);
  // Spark
  px(18, 0, 2, 2);
}

// Pixel-art flag matching img/icons/flag.svg.
function drawPixelFlag(cx, cy, size, color) {
  ctx.fillStyle = color;
  const s = size / 24;
  const x0 = cx - size / 2;
  const y0 = cy - size / 2;
  const px = (x, y, w, h) => ctx.fillRect(x0 + x * s, y0 + y * s, w * s, h * s);
  // Pole
  px(4, 2, 2, 20);
  // Flag top edge
  px(4, 4, 16, 2);
  // Diagonal step + indent
  px(16, 6, 2, 2);
  px(14, 8, 2, 2);
  px(16, 10, 2, 2);
  // Bottom edge
  px(4, 12, 16, 2);
}

function loop() {
  if (!active) return;
  render();
  rafId = requestAnimationFrame(loop);
}
