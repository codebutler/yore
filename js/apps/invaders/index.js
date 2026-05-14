// Space Invaders. Mouse moves the player ship; click fires a single
// bullet (one in flight at a time). An alien fleet marches across the
// top, drops on edge contact, and rains bombs. Windows act as walls for
// the fleet and as cover for bullets/bombs in both directions. Esc to
// quit; click restarts on game-over/win.

const OBSTACLE_SELECTORS = ['cb-window:not(.minimized)'];
const POINTER_GUARD = 'cb-window, cb-dock, cb-dock-icon, a, button, input, textarea, select, label';

const PIXEL = 4;
const ALIEN_COUNT = 24;
const ALIEN_W = 8 * PIXEL;
const ALIEN_H = 8 * PIXEL;
const SPAWN_TOP_PX = 60;            // don't spawn within this much of the top
const SPAWN_AVOID_BOTTOM_PX = 140;  // ...or within this much of the player
const SPAWN_RETRIES = 40;
const ALIEN_DROP = 26;
const ALIEN_STEP_PX = 10;
const ALIEN_BASE_INTERVAL_MS = 700;
const ALIEN_MIN_INTERVAL_MS = 80;

const PLAYER_W = 9 * PIXEL;
const PLAYER_H = 5 * PIXEL;
const PLAYER_BOTTOM = 40;
const PLAYER_LIVES = 3;

const BULLET_W = 2;
const BULLET_H = 12;
const BULLET_SPEED = 540;
const BOMB_W = 3;
const BOMB_H = 12;
const BOMB_SPEED = 260;
const MAX_BOMBS = 3;
const BOMB_INTERVAL_MS = 900;

const EXPLOSION_LIFE_MS = 360;

// 8x8 pixel-art sprites (the classic invader silhouettes, flipped per frame).
const SPRITE_ALIEN_A0 = [
  '..XXXX..',
  '.XXXXXX.',
  'XXX.XXXX',
  'XXXXXXXX',
  '..X..X..',
  '.X.XX.X.',
  'X.X..X.X',
  '.X....X.',
];
const SPRITE_ALIEN_A1 = [
  '..XXXX..',
  '.XXXXXX.',
  'XXX.XXXX',
  'XXXXXXXX',
  '..X..X..',
  '.XX..XX.',
  'X.XXXX.X',
  '.X....X.',
];
const SPRITE_ALIEN_B0 = [
  '...XX...',
  '..XXXX..',
  '.XXXXXX.',
  'XX.XX.XX',
  'XXXXXXXX',
  '.X.XX.X.',
  'X.X..X.X',
  '.X....X.',
];
const SPRITE_ALIEN_B1 = [
  '...XX...',
  '..XXXX..',
  '.XXXXXX.',
  'XX.XX.XX',
  'XXXXXXXX',
  '.XX..XX.',
  'X..XX..X',
  'X.X..X.X',
];
const SPRITE_SHIP = [
  '....X....',
  '....X....',
  '..XXXXX..',
  'XXXXXXXXX',
  'XXXXXXXXX',
];

import { pushHandler } from '../../keyboard.js';

let active = false;
let canvas = null;
let ctx = null;
let dpr = 1;
let game = null;
let rafId = null;
let lastT = 0;
let unregisterKey = null;
let onMove = null;
let onDown = null;

export function startInvaders() {
  if (active) return;
  active = true;
  buildCanvas();
  resetGame();
  attachListeners();
  lastT = performance.now();
  rafId = requestAnimationFrame(loop);
}

export function stopInvaders() {
  if (!active) return;
  active = false;
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  detachListeners();
  if (canvas) { canvas.remove(); canvas = null; }
  ctx = null;
  game = null;
}

export function isInvadersActive() { return active; }

function buildCanvas() {
  canvas = document.createElement('canvas');
  canvas.id = 'invaders-canvas';
  // pointer-events: none so windows stay draggable mid-game (matches
  // arkanoid / chomp). Mouse listeners attach at window level and skip
  // events whose target is a window/dock/button (POINTER_GUARD).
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
  game = {
    phase: 'play',                // 'play' | 'gameover' | 'won'
    player: { x: W / 2 - PLAYER_W / 2, lives: PLAYER_LIVES },
    aliens: makeFleet(),
    bullets: [],                  // {x, y} — at most one in flight
    bombs: [],                    // {x, y}
    lastBombT: performance.now(),
    score: 0,
    explosions: [],               // {x, y, t}
  };
}

function makeFleet() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const playerY = H - PLAYER_BOTTOM - PLAYER_H;
  const obstacles = getObstacles();
  const yMin = SPAWN_TOP_PX;
  const yMax = Math.max(yMin + ALIEN_H, playerY - SPAWN_AVOID_BOTTOM_PX - ALIEN_H);
  const xMin = ALIEN_W;
  const xMax = Math.max(xMin + ALIEN_W, W - 2 * ALIEN_W);
  const out = [];
  for (let i = 0; i < ALIEN_COUNT; i++) {
    let x, y;
    for (let attempt = 0; attempt < SPAWN_RETRIES; attempt++) {
      x = xMin + Math.random() * (xMax - xMin);
      y = yMin + Math.random() * (yMax - yMin);
      if (!overlapsAnyObstacle(x, y, obstacles)) break;
    }
    out.push({
      x, y,
      alive: true,
      type: Math.random() < 0.25 ? 0 : 1,                    // ~1 in 4 is the rarer "squid"
      dx: Math.random() < 0.5 ? -1 : 1,
      lastStepT: performance.now() + Math.random() * 800,    // stagger so they don't all step in lockstep
      frame: Math.floor(Math.random() * 2),
    });
  }
  return out;
}

function attachListeners() {
  unregisterKey = pushHandler('invaders', (e) => {
    if (!active) return false;
    if (e.key === 'Escape') { stopInvaders(); return true; }
    return false;
  });
  onMove = (e) => {
    if (!game) return;
    const W = window.innerWidth;
    game.player.x = Math.max(0, Math.min(W - PLAYER_W, e.clientX - PLAYER_W / 2));
  };
  onDown = (e) => {
    if (!game) return;
    // Let clicks on windows/dock/buttons go through so they stay
    // interactive — fire/restart only on empty-desktop clicks.
    if (e.target.closest && e.target.closest(POINTER_GUARD)) return;
    if (e.button !== 0) return;
    if (game.phase === 'play') {
      if (game.bullets.length === 0) {
        const H = window.innerHeight;
        const playerY = H - PLAYER_BOTTOM - PLAYER_H;
        game.bullets.push({
          x: game.player.x + PLAYER_W / 2 - BULLET_W / 2,
          y: playerY - BULLET_H,
        });
      }
    } else {
      resetGame();
    }
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mousedown', onDown);
}

function detachListeners() {
  if (unregisterKey) { unregisterKey(); unregisterKey = null; }
  window.removeEventListener('mousemove', onMove);
  window.removeEventListener('mousedown', onDown);
  onMove = onDown = null;
}

function getObstacles() {
  const out = [];
  for (const sel of OBSTACLE_SELECTORS) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      out.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    }
  }
  return out;
}

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function overlapsAnyObstacle(x, y, obstacles) {
  const ar = { left: x, right: x + ALIEN_W, top: y, bottom: y + ALIEN_H };
  for (const o of obstacles) {
    if (rectsOverlap(ar, o)) return true;
  }
  return false;
}

function update(dt) {
  if (!game || game.phase !== 'play') return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const now = performance.now();
  const playerY = H - PLAYER_BOTTOM - PLAYER_H;

  const obstacles = getObstacles();

  // Per-alien step. Each alien marches sideways at its own pace; when
  // its next step would cross a viewport edge or any cb-window, only
  // *that* alien reverses + drops. Drops overshoot tall windows so an
  // alien never lands inside one. Interval scales with surviving count
  // for the classic acceleration as the screen clears.
  const alive = game.aliens.filter(a => a.alive);
  const ratio = alive.length / ALIEN_COUNT;
  const interval = ALIEN_MIN_INTERVAL_MS +
    (ALIEN_BASE_INTERVAL_MS - ALIEN_MIN_INTERVAL_MS) * ratio;
  for (const a of game.aliens) {
    if (!a.alive) continue;
    if (now - a.lastStepT < interval) continue;
    a.lastStepT = now;
    const stepDX = a.dx * ALIEN_STEP_PX;
    const nx = a.x + stepDX;
    const blocked = nx < 4 || nx + ALIEN_W > W - 4 ||
                    overlapsAnyObstacle(nx, a.y, obstacles);
    if (blocked) {
      a.dx = -a.dx;
      let drop = ALIEN_DROP;
      for (let safety = 0; safety < 12; safety++) {
        if (!overlapsAnyObstacle(a.x, a.y + drop, obstacles)) break;
        drop += ALIEN_DROP;
      }
      a.y += drop;
    } else {
      a.x = nx;
    }
    a.frame ^= 1;
    if (a.y + ALIEN_H >= playerY) { game.phase = 'gameover'; return; }
  }

  // Alien bombs — pick a random alive alien each interval. With aliens
  // scattered there's no "front line" to filter for, so just fire
  // anywhere; bombs phase through other aliens.
  if (alive.length > 0 &&
      game.bombs.length < MAX_BOMBS &&
      now - game.lastBombT >= BOMB_INTERVAL_MS) {
    game.lastBombT = now;
    const shooter = alive[Math.floor(Math.random() * alive.length)];
    game.bombs.push({
      x: shooter.x + ALIEN_W / 2 - BOMB_W / 2,
      y: shooter.y + ALIEN_H,
    });
  }

  // Player bullets travel up.
  for (let i = game.bullets.length - 1; i >= 0; i--) {
    const b = game.bullets[i];
    b.y -= BULLET_SPEED * dt;
    if (b.y + BULLET_H < 0) { game.bullets.splice(i, 1); continue; }
    const br = { left: b.x, right: b.x + BULLET_W, top: b.y, bottom: b.y + BULLET_H };
    // vs windows (cover).
    let blocked = false;
    for (const o of obstacles) {
      if (rectsOverlap(br, o)) { game.bullets.splice(i, 1); blocked = true; break; }
    }
    if (blocked) continue;
    // vs aliens.
    for (const a of game.aliens) {
      if (!a.alive) continue;
      const ar = { left: a.x, right: a.x + ALIEN_W, top: a.y, bottom: a.y + ALIEN_H };
      if (rectsOverlap(br, ar)) {
        a.alive = false;
        game.score += a.type === 0 ? 30 : 10;
        game.explosions.push({ x: a.x + ALIEN_W / 2, y: a.y + ALIEN_H / 2, t: now });
        game.bullets.splice(i, 1);
        break;
      }
    }
  }

  // Alien bombs travel down.
  for (let i = game.bombs.length - 1; i >= 0; i--) {
    const b = game.bombs[i];
    b.y += BOMB_SPEED * dt;
    if (b.y > H) { game.bombs.splice(i, 1); continue; }
    const br = { left: b.x, right: b.x + BOMB_W, top: b.y, bottom: b.y + BOMB_H };
    let blocked = false;
    for (const o of obstacles) {
      if (rectsOverlap(br, o)) { game.bombs.splice(i, 1); blocked = true; break; }
    }
    if (blocked) continue;
    const pr = {
      left: game.player.x, right: game.player.x + PLAYER_W,
      top: playerY,        bottom: playerY + PLAYER_H,
    };
    if (rectsOverlap(br, pr)) {
      game.bombs.splice(i, 1);
      game.player.lives--;
      game.explosions.push({ x: game.player.x + PLAYER_W / 2, y: playerY + PLAYER_H / 2, t: now });
      if (game.player.lives <= 0) game.phase = 'gameover';
    }
  }

  // Cull explosions.
  game.explosions = game.explosions.filter(e => now - e.t < EXPLOSION_LIFE_MS);

  // Win.
  if (alive.length === 0) game.phase = 'won';
}

function drawSprite(sprite, x, y, scale) {
  for (let row = 0; row < sprite.length; row++) {
    const line = sprite[row];
    for (let col = 0; col < line.length; col++) {
      if (line[col] === 'X') ctx.fillRect(x + col * scale, y + row * scale, scale, scale);
    }
  }
}

function render() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const playerY = H - PLAYER_BOTTOM - PLAYER_H;
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const accent     = isDark ? 'rgba(220, 240, 255, 1)'  : 'rgba(20, 50, 120, 1)';
  const accentDim  = isDark ? 'rgba(220, 240, 255, 0.55)' : 'rgba(20, 50, 120, 0.55)';
  const panelBg    = isDark ? 'rgba(20, 30, 50, 0.85)'  : 'rgba(242, 246, 250, 0.9)';
  const panelBorder= isDark ? 'rgba(140, 195, 255, 0.6)': 'rgba(40, 70, 140, 0.55)';
  const text       = isDark ? 'rgba(200, 225, 255, 0.95)': 'rgba(40, 60, 120, 0.9)';

  ctx.clearRect(0, 0, W, H);

  // Aliens — sprite frame toggles per-alien on each step, so they
  // animate independently.
  ctx.fillStyle = accent;
  for (const a of game.aliens) {
    if (!a.alive) continue;
    const sprite = a.type === 0
      ? (a.frame ? SPRITE_ALIEN_A1 : SPRITE_ALIEN_A0)
      : (a.frame ? SPRITE_ALIEN_B1 : SPRITE_ALIEN_B0);
    drawSprite(sprite, a.x, a.y, PIXEL);
  }

  // Player ship.
  if (game.phase !== 'gameover') {
    drawSprite(SPRITE_SHIP, game.player.x, playerY, PIXEL);
  }

  // Bullets + bombs.
  for (const b of game.bullets) ctx.fillRect(b.x, b.y, BULLET_W, BULLET_H);
  for (const b of game.bombs)   ctx.fillRect(b.x, b.y, BOMB_W,   BOMB_H);

  // Explosions — short outward burst of pixels.
  const now = performance.now();
  for (const e of game.explosions) {
    const age = now - e.t;
    const k = age / EXPLOSION_LIFE_MS;
    const r = 4 + k * 22;
    ctx.fillStyle = isDark
      ? `rgba(220, 240, 255, ${0.7 * (1 - k)})`
      : `rgba(20, 50, 120, ${0.7 * (1 - k)})`;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      ctx.fillRect(e.x + Math.cos(a) * r - 1.5, e.y + Math.sin(a) * r - 1.5, 3, 3);
    }
  }

  // HUD: score panel.
  ctx.fillStyle = panelBg;
  ctx.fillRect(20, 20, 280, 36);
  ctx.strokeStyle = panelBorder;
  ctx.strokeRect(20.5, 20.5, 280, 36);
  ctx.fillStyle = text;
  ctx.font = '20px "VT323", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('INVADERS · SCORE ' + game.score, 32, 38);

  // Lives — small ship icons on the top-right.
  ctx.fillStyle = accentDim;
  for (let i = 0; i < game.player.lives; i++) {
    drawSprite(SPRITE_SHIP, W - 36 - i * 26, 28, 2);
  }

  if (game.phase === 'gameover' || game.phase === 'won') {
    ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.55)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = text;
    ctx.textAlign = 'center';
    ctx.font = '64px "VT323", monospace';
    ctx.fillText(game.phase === 'won' ? 'EARTH SAVED' : 'GAME OVER', W / 2, H / 2 - 30);
    ctx.font = '28px "VT323", monospace';
    ctx.fillText('Score: ' + game.score, W / 2, H / 2 + 16);
    ctx.font = '20px "VT323", monospace';
    ctx.fillText('Click to restart  ·  ESC to quit', W / 2, H / 2 + 56);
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
