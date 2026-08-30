// Space Invaders. Pointer moves the player ship; click fires a single
// bullet (one in flight at a time). An alien fleet marches across the
// playfield, dropping on edge contact and raining bombs.
//
// Wallpaper host: visible windows are walls — the fleet bounces off
// them, and bullets/bombs are blocked by them as cover.
// Windowed-app host: no walls — bullets and bombs pass freely between
// player ship and aliens with only the four playfield edges to bound them.

import type {
  ToyHost,
  CreateGameOpts,
  ToyGameHandle,
  ObstacleRect,
} from "../../lib/toy-shell-types.ts";
import type { PointerSample } from "../../../sdk/platform/dom.ts";

// Wallpaper mode narrows obstacles to windows only so the fleet can march
// across the dock/watermark. The windowed host ignores selectors (always
// returns empty), so this is a no-op in app mode but reasonable as default.
const INVADERS_OBSTACLES = [".yore-window:not(.minimized)"];
const POINTER_GUARD =
  ".yore-window, #yore-taskbar, yore-desktop-icon, a, button, input, textarea, select, label";

const PIXEL = 4;
const ALIEN_COUNT = 24;
const ALIEN_W = 8 * PIXEL;
const ALIEN_H = 8 * PIXEL;
const SPAWN_TOP_PX = 60;
const SPAWN_AVOID_BOTTOM_PX = 140;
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

const SPRITE_ALIEN_A0 = [
  "..XXXX..",
  ".XXXXXX.",
  "XXX.XXXX",
  "XXXXXXXX",
  "..X..X..",
  ".X.XX.X.",
  "X.X..X.X",
  ".X....X.",
];
const SPRITE_ALIEN_A1 = [
  "..XXXX..",
  ".XXXXXX.",
  "XXX.XXXX",
  "XXXXXXXX",
  "..X..X..",
  ".XX..XX.",
  "X.XXXX.X",
  ".X....X.",
];
const SPRITE_ALIEN_B0 = [
  "...XX...",
  "..XXXX..",
  ".XXXXXX.",
  "XX.XX.XX",
  "XXXXXXXX",
  ".X.XX.X.",
  "X.X..X.X",
  ".X....X.",
];
const SPRITE_ALIEN_B1 = [
  "...XX...",
  "..XXXX..",
  ".XXXXXX.",
  "XX.XX.XX",
  "XXXXXXXX",
  ".XX..XX.",
  "X..XX..X",
  "X.X..X.X",
];
const SPRITE_SHIP = ["....X....", "....X....", "..XXXXX..", "XXXXXXXXX", "XXXXXXXXX"];

type InvadersPlayer = { x: number; lives: number };
type InvadersAlien = {
  x: number;
  y: number;
  alive: boolean;
  type: number;
  dx: number;
  lastStepT: number;
  frame: number;
};
type InvadersBomb = { x: number; y: number };
type InvadersBullet = { x: number; y: number };
type InvadersExplosion = { x: number; y: number; t: number };
type InvadersState = {
  score: number;
  player: InvadersPlayer;
  phase: string;
  aliens: InvadersAlien[];
  bombs: InvadersBomb[];
  lastBombT: number;
  bullets: InvadersBullet[];
  explosions: InvadersExplosion[];
};

export function createGame(host: ToyHost, opts: CreateGameOpts = {}): ToyGameHandle {
  const onState = opts.onState || null;
  let game: InvadersState | null = null;
  let rafId: number | null = null;
  let lastT = 0;
  let destroyed = false;

  function publishState() {
    if (!onState) return;
    onState({
      score: game?.score ?? 0,
      lives: game?.player?.lives ?? 0,
      phase: game?.phase ?? "play",
    });
  }

  function getObstacles() {
    return host.getObstacleRects(INVADERS_OBSTACLES);
  }

  function rectsOverlap(
    a: { left: number; right: number; top: number; bottom: number },
    b: { left: number; right: number; top: number; bottom: number },
  ) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function overlapsAnyObstacle(x: number, y: number, obstacles: ObstacleRect[]) {
    const ar = { left: x, right: x + ALIEN_W, top: y, bottom: y + ALIEN_H };
    for (const o of obstacles) {
      if (rectsOverlap(ar, o)) return true;
    }
    return false;
  }

  function makeFleet(): InvadersAlien[] {
    const W = host.getWidth();
    const H = host.getHeight();
    const playerY = H - PLAYER_BOTTOM - PLAYER_H;
    const obstacles = getObstacles();
    const yMin = SPAWN_TOP_PX;
    const yMax = Math.max(yMin + ALIEN_H, playerY - SPAWN_AVOID_BOTTOM_PX - ALIEN_H);
    const xMin = ALIEN_W;
    const xMax = Math.max(xMin + ALIEN_W, W - 2 * ALIEN_W);
    const out: InvadersAlien[] = [];
    for (let i = 0; i < ALIEN_COUNT; i++) {
      let x = 0,
        y = 0;
      for (let attempt = 0; attempt < SPAWN_RETRIES; attempt++) {
        x = xMin + Math.random() * (xMax - xMin);
        y = yMin + Math.random() * (yMax - yMin);
        if (!overlapsAnyObstacle(x, y, obstacles)) break;
      }
      out.push({
        x,
        y,
        alive: true,
        type: Math.random() < 0.25 ? 0 : 1,
        dx: Math.random() < 0.5 ? -1 : 1,
        lastStepT: performance.now() + Math.random() * 800,
        frame: Math.floor(Math.random() * 2),
      });
    }
    return out;
  }

  function resetGame() {
    const W = host.getWidth();
    game = {
      phase: "play",
      player: { x: W / 2 - PLAYER_W / 2, lives: PLAYER_LIVES },
      aliens: makeFleet(),
      bullets: [],
      bombs: [],
      lastBombT: performance.now(),
      score: 0,
      explosions: [],
    };
  }

  function pointerToLocal(e: { clientX: number; clientY: number }) {
    const r = host.surface.clientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function update(dt: number) {
    if (!game || game.phase !== "play") return;
    const W = host.getWidth();
    const H = host.getHeight();
    const now = performance.now();
    const playerY = H - PLAYER_BOTTOM - PLAYER_H;

    const obstacles = getObstacles();

    const alive = game.aliens.filter((a) => a.alive);
    const ratio = alive.length / ALIEN_COUNT;
    const interval =
      ALIEN_MIN_INTERVAL_MS + (ALIEN_BASE_INTERVAL_MS - ALIEN_MIN_INTERVAL_MS) * ratio;
    for (const a of game.aliens) {
      if (!a.alive) continue;
      if (now - a.lastStepT < interval) continue;
      a.lastStepT = now;
      const stepDX = a.dx * ALIEN_STEP_PX;
      const nx = a.x + stepDX;
      const blocked = nx < 4 || nx + ALIEN_W > W - 4 || overlapsAnyObstacle(nx, a.y, obstacles);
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
      if (a.y + ALIEN_H >= playerY) {
        game.phase = "gameover";
        publishState();
        return;
      }
    }

    if (
      alive.length > 0 &&
      game.bombs.length < MAX_BOMBS &&
      now - game.lastBombT >= BOMB_INTERVAL_MS
    ) {
      game.lastBombT = now;
      const shooter = alive[Math.floor(Math.random() * alive.length)];
      game.bombs.push({
        x: shooter.x + ALIEN_W / 2 - BOMB_W / 2,
        y: shooter.y + ALIEN_H,
      });
    }

    for (let i = game.bullets.length - 1; i >= 0; i--) {
      const b = game.bullets[i];
      b.y -= BULLET_SPEED * dt;
      if (b.y + BULLET_H < 0) {
        game.bullets.splice(i, 1);
        continue;
      }
      const br = { left: b.x, right: b.x + BULLET_W, top: b.y, bottom: b.y + BULLET_H };
      let blocked = false;
      for (const o of obstacles) {
        if (rectsOverlap(br, o)) {
          game.bullets.splice(i, 1);
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      for (const a of game.aliens) {
        if (!a.alive) continue;
        const ar = { left: a.x, right: a.x + ALIEN_W, top: a.y, bottom: a.y + ALIEN_H };
        if (rectsOverlap(br, ar)) {
          a.alive = false;
          game.score += a.type === 0 ? 30 : 10;
          publishState();
          game.explosions.push({ x: a.x + ALIEN_W / 2, y: a.y + ALIEN_H / 2, t: now });
          game.bullets.splice(i, 1);
          break;
        }
      }
    }

    for (let i = game.bombs.length - 1; i >= 0; i--) {
      const b = game.bombs[i];
      b.y += BOMB_SPEED * dt;
      if (b.y > H) {
        game.bombs.splice(i, 1);
        continue;
      }
      const br = { left: b.x, right: b.x + BOMB_W, top: b.y, bottom: b.y + BOMB_H };
      let blocked = false;
      for (const o of obstacles) {
        if (rectsOverlap(br, o)) {
          game.bombs.splice(i, 1);
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const pr = {
        left: game.player.x,
        right: game.player.x + PLAYER_W,
        top: playerY,
        bottom: playerY + PLAYER_H,
      };
      if (rectsOverlap(br, pr)) {
        game.bombs.splice(i, 1);
        game.player.lives--;
        game.explosions.push({
          x: game.player.x + PLAYER_W / 2,
          y: playerY + PLAYER_H / 2,
          t: now,
        });
        if (game.player.lives <= 0) game.phase = "gameover";
        publishState();
      }
    }

    game.explosions = game.explosions.filter((e: { t: number }) => now - e.t < EXPLOSION_LIFE_MS);

    if (alive.length === 0) {
      game.phase = "won";
      publishState();
    }
  }

  function drawSprite(sprite: string[], x: number, y: number, scale: number) {
    const ctx = host.surface.ctx();
    for (let row = 0; row < sprite.length; row++) {
      const line = sprite[row];
      for (let col = 0; col < line.length; col++) {
        if (line[col] === "X") ctx.fillRect(x + col * scale, y + row * scale, scale, scale);
      }
    }
  }

  function render() {
    if (!game) return;
    const g = game;
    const ctx = host.surface.ctx();
    const W = host.getWidth();
    const H = host.getHeight();
    const playerY = H - PLAYER_BOTTOM - PLAYER_H;
    const dark = host.isDark();
    const accent = dark ? "rgba(220, 240, 255, 1)" : "rgba(20, 50, 120, 1)";
    const accentDim = dark ? "rgba(220, 240, 255, 0.55)" : "rgba(20, 50, 120, 0.55)";
    const panelBg = dark ? "rgba(20, 30, 50, 0.85)" : "rgba(242, 246, 250, 0.9)";
    const panelBorder = dark ? "rgba(140, 195, 255, 0.6)" : "rgba(40, 70, 140, 0.55)";
    const text = dark ? "rgba(200, 225, 255, 0.95)" : "rgba(40, 60, 120, 0.9)";

    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = accent;
    for (const a of g.aliens) {
      if (!a.alive) continue;
      const sprite =
        a.type === 0
          ? a.frame
            ? SPRITE_ALIEN_A1
            : SPRITE_ALIEN_A0
          : a.frame
            ? SPRITE_ALIEN_B1
            : SPRITE_ALIEN_B0;
      drawSprite(sprite, a.x, a.y, PIXEL);
    }

    if (g.phase !== "gameover") {
      drawSprite(SPRITE_SHIP, g.player.x, playerY, PIXEL);
    }

    for (const b of g.bullets) ctx.fillRect(b.x, b.y, BULLET_W, BULLET_H);
    for (const b of g.bombs) ctx.fillRect(b.x, b.y, BOMB_W, BOMB_H);

    const now = performance.now();
    for (const e of g.explosions) {
      const age = now - e.t;
      const k = age / EXPLOSION_LIFE_MS;
      const r = 4 + k * 22;
      ctx.fillStyle = dark
        ? `rgba(220, 240, 255, ${0.7 * (1 - k)})`
        : `rgba(20, 50, 120, ${0.7 * (1 - k)})`;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        ctx.fillRect(e.x + Math.cos(a) * r - 1.5, e.y + Math.sin(a) * r - 1.5, 3, 3);
      }
    }

    // Score panel + lives glyphs: wallpaper mode only — windowed mode
    // shows them in yore-statusbar.
    if (!host.isWindowed) {
      ctx.fillStyle = panelBg;
      ctx.fillRect(20, 20, 280, 36);
      ctx.strokeStyle = panelBorder;
      ctx.strokeRect(20.5, 20.5, 280, 36);
      ctx.fillStyle = text;
      ctx.font = '20px "VT323", monospace';
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText("INVADERS · SCORE " + g.score, 32, 38);

      ctx.fillStyle = accentDim;
      for (let i = 0; i < g.player.lives; i++) {
        drawSprite(SPRITE_SHIP, W - 36 - i * 26, 28, 2);
      }
    }

    if (g.phase === "gameover" || g.phase === "won") {
      ctx.fillStyle = dark ? "rgba(0, 0, 0, 0.55)" : "rgba(255, 255, 255, 0.55)";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = text;
      ctx.textAlign = "center";
      ctx.font = '64px "VT323", monospace';
      ctx.fillText(g.phase === "won" ? "EARTH SAVED" : "GAME OVER", W / 2, H / 2 - 30);
      ctx.font = '28px "VT323", monospace';
      ctx.fillText("Score: " + g.score, W / 2, H / 2 + 16);
      ctx.font = '20px "VT323", monospace';
      ctx.fillText("Click to restart  ·  ESC to quit", W / 2, H / 2 + 56);
    }
  }

  function loop(now: number) {
    if (destroyed) return;
    const dt = Math.min((now - lastT) / 1000, 0.033);
    lastT = now;
    update(dt);
    render();
    rafId = requestAnimationFrame(loop);
  }

  function onMove(e: PointerSample) {
    if (!game) return;
    const W = host.getWidth();
    const p = pointerToLocal(e);
    game.player.x = Math.max(0, Math.min(W - PLAYER_W, p.x - PLAYER_W / 2));
  }

  function onDown(e: PointerSample) {
    if (!game) return;
    // Wallpaper mode: the canvas is pointer-events:none, so pointers land on
    // real desktop chrome — skip those so a click on a window/button doesn't
    // fire the cannon. Windowed mode scopes the stream to the canvas already.
    if (!host.isWindowed && e.hits(POINTER_GUARD)) return;
    if (e.button !== 0) return;
    if (game.phase === "play") {
      if (game.bullets.length === 0) {
        const H = host.getHeight();
        const playerY = H - PLAYER_BOTTOM - PLAYER_H;
        game.bullets.push({
          x: game.player.x + PLAYER_W / 2 - BULLET_W / 2,
          y: playerY - BULLET_H,
        });
      }
    } else {
      resetGame();
    }
  }

  host.registerKeyHandler("invaders", (e: { key: string }) => {
    if (e.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    return false;
  });
  host.addPointer({ onMove, onDown });
  host.onResize(() => {
    if (!destroyed) {
      resetGame();
      publishState();
    }
  });

  resetGame();
  publishState();
  lastT = performance.now();
  rafId = requestAnimationFrame(loop);

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      game = null;
    },
    restart() {
      resetGame();
      publishState();
    },
  };
}
