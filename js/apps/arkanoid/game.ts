// Arkanoid / Breakout — pure game logic. Built on top of a host
// (see lib/toy-shell.ts): the host owns the canvas, dimensions, obstacle
// source, and key registration. The game handles collision detection and
// scoring for both synthetic brick grids (app mode) and obstacle rects
// (wallpaper mode). In wallpaper mode, obstacles are real desktop windows —
// hitting one collapses it and nudges its cluster via host.punchObstacle
// (the DOM-owning half, see js/desktop-obstacles.ts). Opt into the synthetic
// grid with { bricks: true }.
//
// #627 Phase 3 §2 — DOM-free (#627). The game works purely through the
// ToyHost v2 API, which provides obstacle rects with stable ids but no
// elements — the game only ever passes an id + nudge vector to
// host.punchObstacle, never an element. All drawing goes through
// host.surface; all input through host callbacks. No direct DOM access.

import type {
  ToyHost,
  CreateGameOpts,
  ToyGameHandle,
  ObstacleRect,
} from "../../lib/toy-shell-types.ts";
import type { PointerSample } from "../../../sdk/platform/dom.ts";

type Brick = { left: number; top: number; right: number; bottom: number; row: number };
type Ball = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  lastHitObstacleId?: string | null;
  lastHitT?: number;
};
type GameState = { score: number; phase: string; paddleX: number; ball: Ball; bricks: Brick[] };

const BALL_R = 4;
const PADDLE_W = 90;
const PADDLE_H = 8;
const PADDLE_BOTTOM_PX = 30;
const INITIAL_SPEED_PX_S = 320;
const MAX_SPEED_PX_S = 720;
const SPEED_GAIN_PER_BOUNCE = 1.025;
const PADDLE_MAX_ANGLE_RAD = Math.PI / 3;
const NUDGE_PX = 20;

const BRICK_ROWS = 5;
const BRICK_COLS = 10;
const BRICK_H = 16;
const BRICK_GAP = 4;
const BRICK_TOP_PX = 70;
const BRICK_SIDE_PAD = 24;
const BRICK_COLORS_LIGHT = ["#e53935", "#fb8c00", "#fdd835", "#43a047", "#1e88e5"];
const BRICK_COLORS_DARK = ["#ef5350", "#ffa726", "#ffee58", "#66bb6a", "#42a5f5"];

export function createGame(host: ToyHost, opts: CreateGameOpts = {}): ToyGameHandle {
  const generateBricks = opts.bricks === true;
  const onState = opts.onState || null;
  let paused = false;
  let game: GameState | null = null;
  let rafId: number | null = null;
  let lastT = 0;
  let destroyed = false;

  function publishState() {
    if (!onState) return;
    onState({
      score: game?.score ?? 0,
      paused,
      phase: game?.phase ?? "aim",
    });
  }

  function buildBricks() {
    if (!generateBricks) return [];
    const W = host.getWidth();
    const usableW = W - 2 * BRICK_SIDE_PAD;
    if (usableW < BRICK_COLS * 8) return [];
    const brickW = (usableW - (BRICK_COLS - 1) * BRICK_GAP) / BRICK_COLS;
    const bricks = [];
    for (let r = 0; r < BRICK_ROWS; r++) {
      const top = BRICK_TOP_PX + r * (BRICK_H + BRICK_GAP);
      for (let c = 0; c < BRICK_COLS; c++) {
        const left = BRICK_SIDE_PAD + c * (brickW + BRICK_GAP);
        bricks.push({
          left,
          top,
          right: left + brickW,
          bottom: top + BRICK_H,
          row: r,
        });
      }
    }
    return bricks;
  }

  function resetGame() {
    const W = host.getWidth();
    const H = host.getHeight();
    game = {
      phase: "aim", // 'aim' | 'play' | 'gameover'
      paddleX: W / 2 - PADDLE_W / 2,
      ball: {
        x: W / 2,
        y: H - PADDLE_BOTTOM_PX - PADDLE_H - BALL_R - 2,
        vx: 0,
        vy: 0,
        speed: INITIAL_SPEED_PX_S,
      },
      score: 0,
      bricks: buildBricks(),
    };
  }

  function pointerToLocal(e: { clientX: number; clientY: number }) {
    // Wallpaper host: clientX/Y is already in viewport pixels which
    // matches the canvas. Windowed host: convert relative to the
    // canvas's bounding rect.
    const r = host.surface.clientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onMove(e: PointerSample) {
    if (!game) return;
    const W = host.getWidth();
    const p = pointerToLocal(e);
    game.paddleX = Math.max(0, Math.min(W - PADDLE_W, p.x - PADDLE_W / 2));
    if (game.phase === "aim") game.ball.x = game.paddleX + PADDLE_W / 2;
  }

  function onDown(e: PointerSample) {
    if (!game) return;
    // Wallpaper mode: the canvas is pointer-events:none so clicks land on real
    // desktop chrome (windows, dock, buttons) — those should go to the chrome,
    // not the game. Windowed mode scopes the stream to the canvas, so any click
    // there always launches (matching the old `target === canvas` exception).
    if (
      !host.isWindowed &&
      e.hits(
        ".yore-window, #yore-taskbar, yore-desktop-icon, a, button, input, textarea, select, label",
      )
    ) {
      return;
    }
    if (game.phase === "aim") {
      const a = -Math.PI / 2 + ((Math.random() - 0.5) * Math.PI) / 3;
      const s = game.ball.speed;
      game.ball.vx = Math.cos(a) * s;
      game.ball.vy = Math.sin(a) * s;
      game.phase = "play";
      publishState();
    } else if (game.phase === "gameover") {
      resetGame();
      publishState();
    }
  }

  function rectsOverlap(
    a: { left: number; right: number; top: number; bottom: number },
    b: { left: number; right: number; top: number; bottom: number },
  ) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function reflectOffPaddle(
    b: { x: number; speed: number; vx: number; vy: number },
    paddleX: number,
  ) {
    const hit = (b.x - (paddleX + PADDLE_W / 2)) / (PADDLE_W / 2);
    const clamped = Math.max(-1, Math.min(1, hit));
    const angle = -Math.PI / 2 + clamped * PADDLE_MAX_ANGLE_RAD;
    b.speed = Math.min(b.speed * SPEED_GAIN_PER_BOUNCE, MAX_SPEED_PX_S);
    b.vx = Math.cos(angle) * b.speed;
    b.vy = Math.sin(angle) * b.speed;
  }

  function update(dt: number) {
    if (!game || game.phase !== "play" || paused) return;
    const W = host.getWidth();
    const H = host.getHeight();
    const b = game.ball;
    const paddleY = H - PADDLE_BOTTOM_PX - PADDLE_H;

    let nx = b.x + b.vx * dt;
    let ny = b.y + b.vy * dt;

    if (nx - BALL_R < 0) {
      nx = BALL_R;
      b.vx = -b.vx;
    } else if (nx + BALL_R > W) {
      nx = W - BALL_R;
      b.vx = -b.vx;
    }
    if (ny - BALL_R < 0) {
      ny = BALL_R;
      b.vy = -b.vy;
    }

    if (ny - BALL_R > H) {
      b.x = nx;
      b.y = ny;
      game.phase = "gameover";
      publishState();
      return;
    }

    const ballRect = {
      left: nx - BALL_R,
      right: nx + BALL_R,
      top: ny - BALL_R,
      bottom: ny + BALL_R,
    };
    const paddleRect = {
      left: game.paddleX,
      right: game.paddleX + PADDLE_W,
      top: paddleY,
      bottom: paddleY + PADDLE_H,
    };
    if (b.vy > 0 && rectsOverlap(ballRect, paddleRect)) {
      ny = paddleY - BALL_R - 1;
      reflectOffPaddle(b, game.paddleX);
      game.score++;
      publishState();
    } else {
      // Synthetic brick grid (windowed app mode). Empty in wallpaper mode.
      let hitBrickIdx = -1;
      for (let i = 0; i < game.bricks.length; i++) {
        if (rectsOverlap(ballRect, game.bricks[i])) {
          hitBrickIdx = i;
          break;
        }
      }
      if (hitBrickIdx >= 0) {
        const r = game.bricks[hitBrickIdx];
        const oL = ballRect.right - r.left;
        const oR = r.right - ballRect.left;
        const oT = ballRect.bottom - r.top;
        const oB = r.bottom - ballRect.top;
        const min = Math.min(oL, oR, oT, oB);
        if (min === oL) {
          nx = r.left - BALL_R;
          if (b.vx > 0) b.vx = -b.vx;
        } else if (min === oR) {
          nx = r.right + BALL_R;
          if (b.vx < 0) b.vx = -b.vx;
        } else if (min === oT) {
          ny = r.top - BALL_R;
          if (b.vy > 0) b.vy = -b.vy;
        } else {
          ny = r.bottom + BALL_R;
          if (b.vy < 0) b.vy = -b.vy;
        }
        game.bricks.splice(hitBrickIdx, 1);
        game.score++;
        publishState();
        b.speed = Math.min(b.speed * SPEED_GAIN_PER_BOUNCE, MAX_SPEED_PX_S);
        const sp = Math.hypot(b.vx, b.vy);
        if (sp > 0) {
          b.vx = (b.vx / sp) * b.speed;
          b.vy = (b.vy / sp) * b.speed;
        }
        if (game.bricks.length === 0) game.bricks = buildBricks();
        b.x = nx;
        b.y = ny;
        return;
      }
      // Desktop-window obstacles (wallpaper mode). Empty in app mode. The
      // ToyHost v2 API provides obstacle rects with stable ids but no element
      // references — the DOM-owning "punch" reaction (collapse + nudge the
      // hit window's cluster) lives behind host.punchObstacle(id, dx, dy),
      // see js/desktop-obstacles.ts.
      const obstacles = host.isWindowed ? [] : host.getObstacleRects();
      let hitObs: ObstacleRect | null = null;
      for (let i = 0; i < obstacles.length; i++) {
        if (rectsOverlap(ballRect, obstacles[i])) {
          hitObs = obstacles[i];
          break;
        }
      }
      if (hitObs) {
        const r = hitObs;
        const oL = ballRect.right - r.left;
        const oR = r.right - ballRect.left;
        const oT = ballRect.bottom - r.top;
        const oB = r.bottom - ballRect.top;
        const min = Math.min(oL, oR, oT, oB);
        // Debounce: only score/punch once per 200ms against the same
        // obstacle, so a ball resting against it doesn't re-hit every frame.
        const now = performance.now();
        if (r.id !== b.lastHitObstacleId || now - (b.lastHitT || 0) > 200) {
          const speed = Math.hypot(b.vx, b.vy);
          if (speed > 0) {
            host.punchObstacle(r.id, (b.vx / speed) * NUDGE_PX, (b.vy / speed) * NUDGE_PX);
          }
          game.score++;
          publishState();
          b.lastHitT = now;
        }
        b.lastHitObstacleId = r.id;
        if (min === oL) {
          nx = r.left - BALL_R;
          if (b.vx > 0) b.vx = -b.vx;
        } else if (min === oR) {
          nx = r.right + BALL_R;
          if (b.vx < 0) b.vx = -b.vx;
        } else if (min === oT) {
          ny = r.top - BALL_R;
          if (b.vy > 0) b.vy = -b.vy;
        } else {
          ny = r.bottom + BALL_R;
          if (b.vy < 0) b.vy = -b.vy;
        }
      }

      if (nx - BALL_R < 0) {
        nx = BALL_R;
        if (b.vx < 0) b.vx = -b.vx;
      }
      if (nx + BALL_R > W) {
        nx = W - BALL_R;
        if (b.vx > 0) b.vx = -b.vx;
      }
      if (ny - BALL_R < 0) {
        ny = BALL_R;
        if (b.vy < 0) b.vy = -b.vy;
      }
    }

    b.x = nx;
    b.y = ny;
  }

  function render() {
    if (!game) return;
    const ctx = host.surface.ctx();
    const W = host.getWidth();
    const H = host.getHeight();
    const dark = host.isDark();
    const accent = dark ? "rgba(220, 240, 255, 1)" : "rgba(20, 50, 120, 1)";
    const panelBg = dark ? "rgba(20, 30, 50, 0.85)" : "rgba(242, 246, 250, 0.9)";
    const panelBorder = dark ? "rgba(140, 195, 255, 0.6)" : "rgba(40, 70, 140, 0.55)";
    const text = dark ? "rgba(200, 225, 255, 0.95)" : "rgba(40, 60, 120, 0.9)";

    ctx.clearRect(0, 0, W, H);

    if (game.bricks.length > 0) {
      const palette = dark ? BRICK_COLORS_DARK : BRICK_COLORS_LIGHT;
      for (const br of game.bricks) {
        ctx.fillStyle = palette[br.row % palette.length];
        ctx.fillRect(br.left, br.top, br.right - br.left, br.bottom - br.top);
      }
    }

    const paddleY = H - PADDLE_BOTTOM_PX - PADDLE_H;
    ctx.fillStyle = accent;
    ctx.fillRect(game.paddleX, paddleY, PADDLE_W, PADDLE_H);

    ctx.beginPath();
    ctx.arc(game.ball.x, game.ball.y, BALL_R, 0, Math.PI * 2);
    ctx.fill();

    // Score panel: wallpaper mode only — windowed mode uses yore-statusbar.
    if (!host.isWindowed) {
      ctx.fillStyle = panelBg;
      ctx.fillRect(20, 20, 240, 36);
      ctx.strokeStyle = panelBorder;
      ctx.strokeRect(20.5, 20.5, 240, 36);
      ctx.fillStyle = text;
      ctx.font = '20px "VT323", monospace';
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText("ARKANOID · SCORE " + game.score, 32, 38);
    }

    if (game.phase === "gameover") {
      ctx.fillStyle = dark ? "rgba(0, 0, 0, 0.55)" : "rgba(255, 255, 255, 0.55)";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = text;
      ctx.textAlign = "center";
      ctx.font = '64px "VT323", monospace';
      ctx.fillText("GAME OVER", W / 2, H / 2 - 30);
      ctx.font = '28px "VT323", monospace';
      ctx.fillText("Score: " + game.score, W / 2, H / 2 + 16);
      ctx.font = '20px "VT323", monospace';
      ctx.fillText("Click to restart  ·  ESC to quit", W / 2, H / 2 + 56);
    } else if (game.phase === "aim") {
      ctx.fillStyle = text;
      ctx.textAlign = "center";
      ctx.font = '20px "VT323", monospace';
      ctx.fillText("Move to aim · Click to launch", W / 2, H / 2);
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

  resetGame();
  publishState();
  host.onResize(() => {
    if (!destroyed) {
      resetGame();
      publishState();
    }
  });
  host.registerKeyHandler("arkanoid", (e: { key: string }) => {
    if (e.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if (e.key === " " && game) {
      paused = !paused;
      publishState();
      return true;
    }
    return false;
  });
  host.addPointer({ onMove, onDown });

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
    togglePause() {
      if (!game) return;
      if (game.phase === "gameover") {
        resetGame();
        publishState();
        return;
      }
      paused = !paused;
      publishState();
    },
  };
}
