// Arkanoid / Breakout. Paddle follows the mouse, ball bounces off the
// viewport edges, the paddle, and every visible window/dock/h1 — those
// are the "bricks." Bricks are unbreakable; the goal is just to keep
// the ball alive. Score increments on every paddle or brick bounce.
//
// Game lives in its own full-screen canvas overlay so it can capture
// mouse input (pointer-events: auto). Press Escape to quit, click to
// launch or restart after a miss.

const OBSTACLE_SELECTORS = [
  'cb-window:not(.minimized)',
  'cb-dock',
  'cb-dock-icon:not([empty])',
  '#content > h1',
];

const BALL_R = 4;
const PADDLE_W = 90;
const PADDLE_H = 8;
const PADDLE_BOTTOM_PX = 30;
const INITIAL_SPEED_PX_S = 320;
const MAX_SPEED_PX_S = 720;
const SPEED_GAIN_PER_BOUNCE = 1.025;
const PADDLE_MAX_ANGLE_RAD = Math.PI / 3; // ±60° on a perfect-edge hit
const NUDGE_PX = 20;                       // how far a window slides on a ball hit (snaps to ~2 cells)
const EDGE_MARGIN_PX = 30;                 // minimum visible chrome to keep when nudging

import { pushHandler } from '../../keyboard.js';

let active = false;
let canvas = null;
let ctx = null;
let dpr = 1;
let game = null;
let rafId = null;
let lastT = 0;
let onMove = null;
let onDown = null;
let unregisterKey = null;
let paused = false;

export function startArkanoid() {
  if (active) return;
  active = true;
  buildCanvas();
  resetGame();
  attachListeners();
  lastT = performance.now();
  rafId = requestAnimationFrame(loop);
}

export function stopArkanoid() {
  if (!active) return;
  active = false;
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  detachListeners();
  if (canvas) { canvas.remove(); canvas = null; }
  ctx = null;
  game = null;
}

export function isArkanoidActive() { return active; }

function buildCanvas() {
  canvas = document.createElement('canvas');
  canvas.id = 'arkanoid-canvas';
  // pointer-events: none so windows underneath remain fully interactive
  // — you can drag a window mid-game and the ball will start bouncing
  // off its new position. Paddle tracking + launch use window-level
  // listeners that filter by event target.
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:10000;pointer-events:none';
  document.body.appendChild(canvas);
  dpr = window.devicePixelRatio || 1;
  canvas.width = window.innerWidth * dpr;
  canvas.height = window.innerHeight * dpr;
  ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
}

function resetGame() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  game = {
    phase: 'aim',                // 'aim' | 'play' | 'gameover'
    paddleX: W / 2 - PADDLE_W / 2,
    ball: {
      x: W / 2,
      y: H - PADDLE_BOTTOM_PX - PADDLE_H - BALL_R - 2,
      vx: 0, vy: 0, speed: INITIAL_SPEED_PX_S,
    },
    score: 0,
  };
}

function attachListeners() {
  onMove = (e) => {
    if (!game) return;
    const W = window.innerWidth;
    game.paddleX = Math.max(0, Math.min(W - PADDLE_W, e.clientX - PADDLE_W / 2));
    if (game.phase === 'aim') {
      game.ball.x = game.paddleX + PADDLE_W / 2;
    }
  };
  onDown = (e) => {
    if (!game) return;
    // Clicks on windows / dock / dock-icons go to those elements (so
    // dragging titlebars and clicking buttons still works). Launch
    // only on empty-desktop clicks.
    if (e.target.closest && e.target.closest('cb-window, cb-dock, cb-dock-icon, a, button, input, textarea, select, label')) return;
    if (game.phase === 'aim') {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI / 3;
      const s = game.ball.speed;
      game.ball.vx = Math.cos(a) * s;
      game.ball.vy = Math.sin(a) * s;
      game.phase = 'play';
    } else if (game.phase === 'gameover') {
      resetGame();
    }
  };
  unregisterKey = pushHandler('arkanoid', (e) => {
    if (e.key === 'Escape') { stopArkanoid(); return true; }
    if (e.key === ' ' && game) { paused = !paused; return true; }
    return false;
  });
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mousedown', onDown);
}

function detachListeners() {
  window.removeEventListener('mousemove', onMove);
  window.removeEventListener('mousedown', onDown);
  if (unregisterKey) { unregisterKey(); unregisterKey = null; }
  onMove = onDown = null;
}

function getObstacles() {
  const out = [];
  for (const sel of OBSTACLE_SELECTORS) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      out.push({ el, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    }
  }
  return out;
}

function nudgeCluster(el, dx, dy) {
  // Move the window — if it's a docked group member, slide the whole
  // cluster together so the trio doesn't shear apart.
  const group = el.getAttribute('group');
  const members = group
    ? [...document.querySelectorAll(`cb-window[group="${group}"]:not([data-detached])`)]
    : [el];
  const W = window.innerWidth;
  const H = window.innerHeight;
  for (const m of members) {
    const left = parseFloat(m.style.left) || 0;
    const top = parseFloat(m.style.top) || 0;
    const newLeft = Math.max(-m.offsetWidth + EDGE_MARGIN_PX,
                             Math.min(W - EDGE_MARGIN_PX, left + dx));
    const newTop = Math.max(0,
                            Math.min(H - EDGE_MARGIN_PX, top + dy));
    m.style.left = newLeft + 'px';
    m.style.top = newTop + 'px';
  }
}

function hitObstacle(el, b) {
  // Only cb-windows react to ball hits. Dock + dock-icons + h1 stay put.
  if (el.tagName !== 'CB-WINDOW') return;
  // Toggle expand/collapse on the hit window itself.
  if (typeof el.toggleCollapse === 'function') el.toggleCollapse();
  // Nudge in the ball's pre-bounce direction (we're called BEFORE the
  // velocity flip, so b.vx/b.vy point INTO the window — that's the way
  // we want to shove it).
  const speed = Math.hypot(b.vx, b.vy);
  if (speed > 0) {
    nudgeCluster(el, (b.vx / speed) * NUDGE_PX, (b.vy / speed) * NUDGE_PX);
  }
}

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function reflectOffPaddle(b, paddleX) {
  // Hit position relative to paddle center maps to outgoing angle —
  // hitting the edge sends the ball to the side, hitting the middle
  // sends it nearly straight up.
  const hit = (b.x - (paddleX + PADDLE_W / 2)) / (PADDLE_W / 2);
  const clamped = Math.max(-1, Math.min(1, hit));
  const angle = -Math.PI / 2 + clamped * PADDLE_MAX_ANGLE_RAD;
  b.speed = Math.min(b.speed * SPEED_GAIN_PER_BOUNCE, MAX_SPEED_PX_S);
  b.vx = Math.cos(angle) * b.speed;
  b.vy = Math.sin(angle) * b.speed;
}

function update(dt) {
  if (!game || game.phase !== 'play' || paused) return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const b = game.ball;
  const paddleY = H - PADDLE_BOTTOM_PX - PADDLE_H;

  let nx = b.x + b.vx * dt;
  let ny = b.y + b.vy * dt;

  // Walls (left, right, top).
  if (nx - BALL_R < 0) { nx = BALL_R; b.vx = -b.vx; }
  else if (nx + BALL_R > W) { nx = W - BALL_R; b.vx = -b.vx; }
  if (ny - BALL_R < 0) { ny = BALL_R; b.vy = -b.vy; }

  // Fell past the paddle — game over.
  if (ny - BALL_R > H) {
    b.x = nx; b.y = ny;
    game.phase = 'gameover';
    return;
  }

  const ballRect = {
    left: nx - BALL_R, right: nx + BALL_R,
    top: ny - BALL_R, bottom: ny + BALL_R,
  };

  // Paddle — only deflect if the ball is moving downward (avoids
  // double-hits while the ball is leaving the paddle's surface).
  const paddleRect = {
    left: game.paddleX, right: game.paddleX + PADDLE_W,
    top: paddleY, bottom: paddleY + PADDLE_H,
  };
  if (b.vy > 0 && rectsOverlap(ballRect, paddleRect)) {
    ny = paddleY - BALL_R - 1;
    reflectOffPaddle(b, game.paddleX);
    game.score++;
  } else {
    // Brick (window) collisions. Find any overlapping obstacle, then:
    //   - ALWAYS eject the ball to the nearest edge, even if velocity
    //     points outward — this catches the case where a window was
    //     dragged onto the ball and engulfed it, so the ball isn't
    //     left stranded inside.
    //   - Flip velocity only if it points INTO the wall (so an
    //     already-outbound ball isn't sent back in).
    //   - Side effects (toggle / nudge / score) fire only on the first
    //     frame of contact with a given element, debounced via
    //     b.lastHitEl. Otherwise an engulfed ball would re-toggle every
    //     frame while it's still inside.
    const obstacles = getObstacles();
    let hitObs = null;
    for (let i = 0; i < obstacles.length; i++) {
      if (rectsOverlap(ballRect, obstacles[i])) { hitObs = obstacles[i]; break; }
    }
    if (hitObs) {
      const r = hitObs;
      const oL = ballRect.right - r.left;
      const oR = r.right - ballRect.left;
      const oT = ballRect.bottom - r.top;
      const oB = r.bottom - ballRect.top;
      const min = Math.min(oL, oR, oT, oB);
      // Side effects FIRST, with the pre-bounce velocity still pointing
      // INTO the window. hitObstacle uses (b.vx, b.vy) to decide which
      // direction to nudge — flipping velocity first sent the window
      // the opposite way (pulled toward the ball instead of pushed).
      // Debounced by element + time so an oscillating ball doesn't
      // retrigger toggle/nudge every other frame.
      const now = performance.now();
      if (r.el !== b.lastHitEl || now - (b.lastHitT || 0) > 200) {
        hitObstacle(r.el, b);
        game.score++;
        b.lastHitT = now;
      }
      b.lastHitEl = r.el;
      if (min === oL)      { nx = r.left - BALL_R;   if (b.vx > 0) b.vx = -b.vx; }
      else if (min === oR) { nx = r.right + BALL_R;  if (b.vx < 0) b.vx = -b.vx; }
      else if (min === oT) { ny = r.top - BALL_R;    if (b.vy > 0) b.vy = -b.vy; }
      else                  { ny = r.bottom + BALL_R; if (b.vy < 0) b.vy = -b.vy; }
    }

    // Re-clamp to viewport AFTER brick collisions. Without this, an
    // eject that lands the ball at ny < 0 (e.g., the window's top edge
    // is near the screen top) leaves the ball above the visible area
    // with no wall check to bring it back, so it disappears.
    if (nx - BALL_R < 0)  { nx = BALL_R;     if (b.vx < 0) b.vx = -b.vx; }
    if (nx + BALL_R > W)  { nx = W - BALL_R; if (b.vx > 0) b.vx = -b.vx; }
    if (ny - BALL_R < 0)  { ny = BALL_R;     if (b.vy < 0) b.vy = -b.vy; }
  }

  b.x = nx;
  b.y = ny;
}

function render() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const accent = isDark ? 'rgba(220, 240, 255, 1)' : 'rgba(20, 50, 120, 1)';
  const panelBg = isDark ? 'rgba(20, 30, 50, 0.85)' : 'rgba(242, 246, 250, 0.9)';
  const panelBorder = isDark ? 'rgba(140, 195, 255, 0.6)' : 'rgba(40, 70, 140, 0.55)';
  const text = isDark ? 'rgba(200, 225, 255, 0.95)' : 'rgba(40, 60, 120, 0.9)';

  ctx.clearRect(0, 0, W, H);

  const paddleY = H - PADDLE_BOTTOM_PX - PADDLE_H;
  ctx.fillStyle = accent;
  ctx.fillRect(game.paddleX, paddleY, PADDLE_W, PADDLE_H);

  ctx.beginPath();
  ctx.arc(game.ball.x, game.ball.y, BALL_R, 0, Math.PI * 2);
  ctx.fill();

  // Score panel
  ctx.fillStyle = panelBg;
  ctx.fillRect(20, 20, 240, 36);
  ctx.strokeStyle = panelBorder;
  ctx.strokeRect(20.5, 20.5, 240, 36);
  ctx.fillStyle = text;
  ctx.font = '20px "VT323", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('ARKANOID · SCORE ' + game.score, 32, 38);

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
  } else if (game.phase === 'aim') {
    ctx.fillStyle = text;
    ctx.textAlign = 'center';
    ctx.font = '20px "VT323", monospace';
    ctx.fillText('Move to aim · Click to launch', W / 2, H / 2);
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
