// Snake easter egg. Trigger by double-clicking on empty desktop (not on a
// window, dock icon, or other interactive element).
//
// Plays on the same 10px blueprint grid as the desktop. The snake dies if
// its head hits a wall, its own tail, or any visible window / dock icon /
// header — so the desktop layout doubles as the obstacle course. Obstacles
// are re-snapshotted on every tick so dragging a window mid-game shifts
// the playfield.

import { CELL } from '../../state.js';

const TICK_MS = 110;
const OBSTACLE_SELECTORS = [
  'cb-window:not(.minimized)',
  'cb-dock',
  'cb-dock-icon:not([empty])',
  '#content > h1',
];

// A double-click counts as "on the desktop" only if it didn't land inside
// any of these interactive elements.
const DESKTOP_GUARD = 'cb-window, cb-dock, cb-dock-icon, a, button, input, textarea, select, label, #content > h1';

let game = null;

export function initSnake() {
  document.addEventListener('dblclick', (e) => {
    if (game) return;
    if (e.target.closest && e.target.closest(DESKTOP_GUARD)) return;
    startGame(e.clientX, e.clientY);
  });
}

function startGame(clickX = null, clickY = null) {
  const canvas = document.createElement('canvas');
  canvas.id = 'snake-canvas';
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:10000';
  document.body.appendChild(canvas);

  const dpr = window.devicePixelRatio || 1;
  canvas.width = window.innerWidth * dpr;
  canvas.height = window.innerHeight * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  const cols = Math.floor(window.innerWidth / CELL);
  const rows = Math.floor(window.innerHeight / CELL);

  game = {
    canvas, ctx, cols, rows,
    snake: [],
    dir: [1, 0],
    nextDir: [1, 0],
    food: null,
    score: 0,
    tickId: null,
    dead: false,
    paused: false,
    obstacles: new Set(),
    onKey: null,
  };
  recomputeObstacles();
  // Spawn the snake's TAIL at the double-click position with its body
  // extending to the right and the head moving rightward into open cells.
  const seedX = clickX != null ? Math.floor(clickX / CELL) : Math.floor(cols / 2);
  const seedY = clickY != null ? Math.floor(clickY / CELL) : Math.floor(rows / 2);
  const [tx, ty] = findClearSpawn(cols, rows, seedX, seedY) || [seedX, seedY];
  game.snake = [[tx + 3, ty], [tx + 2, ty], [tx + 1, ty], [tx, ty]];
  game.food = spawnFood();

  game.onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); endGame(); return; }
    if (game.dead && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); endGame(); startGame(); return; }
    if (game.dead) return;
    if (e.key === ' ') { e.preventDefault(); game.paused = !game.paused; draw(); return; }
    if (game.paused) return;
    const d = game.dir;
    if (e.key === 'ArrowUp'    && d[1] === 0) game.nextDir = [0, -1];
    else if (e.key === 'ArrowDown'  && d[1] === 0) game.nextDir = [0, 1];
    else if (e.key === 'ArrowLeft'  && d[0] === 0) game.nextDir = [-1, 0];
    else if (e.key === 'ArrowRight' && d[0] === 0) game.nextDir = [1, 0];
    else return;
    e.preventDefault();
  };
  window.addEventListener('keydown', game.onKey);

  draw();
  game.tickId = setInterval(tick, TICK_MS);
}

function endGame() {
  if (!game) return;
  if (game.tickId) clearInterval(game.tickId);
  if (game.onKey) window.removeEventListener('keydown', game.onKey);
  if (game.canvas) game.canvas.remove();
  game = null;
}

function recomputeObstacles() {
  const set = new Set();
  for (const sel of OBSTACLE_SELECTORS) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cx0 = Math.floor(r.left / CELL);
      const cx1 = Math.ceil(r.right / CELL);
      const cy0 = Math.floor(r.top / CELL);
      const cy1 = Math.ceil(r.bottom / CELL);
      for (let x = cx0; x < cx1; x++) {
        for (let y = cy0; y < cy1; y++) {
          set.add(x + ',' + y);
        }
      }
    }
  }
  game.obstacles = set;
}

function findClearSpawn(cols, rows, cx, cy) {
  const isClear = (x, y) => !game.obstacles.has(x + ',' + y) && x >= 0 && y >= 0 && x < cols && y < rows;
  // Returned (x, y) is the TAIL position; body occupies x..x+3 and the next
  // move needs x+4 clear, so check those 5 cells.
  const fits = (x, y) =>
    isClear(x, y) && isClear(x + 1, y) && isClear(x + 2, y) &&
    isClear(x + 3, y) && isClear(x + 4, y);
  // Spiral outward from (cx, cy) looking for a clear run.
  for (let r = 0; r < Math.max(cols, rows); r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue; // ring boundary only
        const x = cx + dx;
        const y = cy + dy;
        if (fits(x, y)) return [x, y];
      }
    }
  }
  return null;
}

function spawnFood() {
  for (let attempt = 0; attempt < 500; attempt++) {
    const x = Math.floor(Math.random() * game.cols);
    const y = Math.floor(Math.random() * game.rows);
    const k = x + ',' + y;
    if (game.obstacles.has(k)) continue;
    if (game.snake.some(s => s[0] === x && s[1] === y)) continue;
    return [x, y];
  }
  return [0, 0]; // fallback (shouldn't happen)
}

function tick() {
  if (!game || game.dead || game.paused) return;
  recomputeObstacles();
  // Re-spawn food if a window slid over it since the last tick.
  if (game.food && game.obstacles.has(game.food[0] + ',' + game.food[1])) {
    game.food = spawnFood();
  }
  game.dir = game.nextDir;
  const head = [game.snake[0][0] + game.dir[0], game.snake[0][1] + game.dir[1]];
  if (head[0] < 0 || head[0] >= game.cols || head[1] < 0 || head[1] >= game.rows) return die();
  if (game.snake.some(s => s[0] === head[0] && s[1] === head[1])) return die();
  if (game.obstacles.has(head[0] + ',' + head[1])) return die();
  game.snake.unshift(head);
  if (head[0] === game.food[0] && head[1] === game.food[1]) {
    game.score++;
    game.food = spawnFood();
  } else {
    game.snake.pop();
  }
  draw();
}

function die() {
  game.dead = true;
  draw(true);
}

function draw(dead = false) {
  const { ctx } = game;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const snakeColor = isDark ? 'rgba(140, 195, 255, 0.92)' : 'rgba(40, 70, 140, 0.88)';
  const foodColor = '#ff5252';
  const headColor = isDark ? 'rgba(200, 230, 255, 1)' : 'rgba(20, 50, 120, 1)';

  ctx.clearRect(0, 0, W, H);

  // Food (slightly inset, with a pulse)
  const pulse = 1 + 0.15 * Math.sin(Date.now() / 150);
  const fs = (CELL - 2) * pulse;
  const fx = game.food[0] * CELL + (CELL - fs) / 2;
  const fy = game.food[1] * CELL + (CELL - fs) / 2;
  ctx.fillStyle = foodColor;
  ctx.fillRect(fx, fy, fs, fs);

  // Snake
  game.snake.forEach((s, i) => {
    ctx.fillStyle = i === 0 ? headColor : snakeColor;
    ctx.fillRect(s[0] * CELL + 1, s[1] * CELL + 1, CELL - 2, CELL - 2);
  });

  // Score (top-left, on a small panel)
  ctx.fillStyle = isDark ? 'rgba(20, 30, 50, 0.85)' : 'rgba(242, 246, 250, 0.9)';
  ctx.fillRect(20, 20, 180, 36);
  ctx.strokeStyle = isDark ? 'rgba(140, 195, 255, 0.6)' : 'rgba(40, 70, 140, 0.55)';
  ctx.strokeRect(20.5, 20.5, 180, 36);
  ctx.fillStyle = isDark ? 'rgba(200, 225, 255, 0.95)' : 'rgba(40, 60, 120, 0.9)';
  ctx.font = '20px "VT323", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('SNAKE · SCORE ' + game.score, 32, 38);

  if (dead) {
    ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.55)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = isDark ? 'rgba(200, 225, 255, 0.98)' : 'rgba(40, 60, 120, 0.95)';
    ctx.textAlign = 'center';
    ctx.font = '64px "VT323", monospace';
    ctx.fillText('GAME OVER', W / 2, H / 2 - 30);
    ctx.font = '28px "VT323", monospace';
    ctx.fillText('Score: ' + game.score, W / 2, H / 2 + 16);
    ctx.font = '20px "VT323", monospace';
    ctx.fillText('SPACE to restart  ·  ESC to quit', W / 2, H / 2 + 56);
  } else if (game.paused) {
    ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.4)' : 'rgba(255, 255, 255, 0.4)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = isDark ? 'rgba(200, 225, 255, 0.98)' : 'rgba(40, 60, 120, 0.95)';
    ctx.textAlign = 'center';
    ctx.font = '64px "VT323", monospace';
    ctx.fillText('PAUSED', W / 2, H / 2 - 10);
    ctx.font = '20px "VT323", monospace';
    ctx.fillText('SPACE to resume', W / 2, H / 2 + 36);
  }
}
