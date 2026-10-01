// Snake — pure game logic. Built on top of a host (see lib/toy-shell.ts):
// the host owns the canvas, dimensions, obstacle source, and key
// registration. The wallpaper wrapper passes a host that draws fullscreen
// over the desktop and treats visible windows as obstacles; the windowed
// app wrapper passes a host whose canvas fits its yore-window and reports
// no obstacles.

import { CELL } from "../../sdk/system/windows/internal/state.ts";
import type { ToyHost } from "../../sdk/lib/toy-shell/internal/types.ts";
import type { KeySample } from "../../sdk/platform/input.ts";
import { rgbColor, type CanvasPrimitive } from "../../sdk/gui/toolkit.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

const TICK_MS = 110;

export function createGame(
  host: ToyHost,
  {
    clickX = null,
    clickY = null,
    onState = null,
  }: {
    clickX?: number | null;
    clickY?: number | null;
    onState?: ((s: { score: number; paused: boolean; dead: boolean }) => void) | null;
  } = {},
) {
  let dead = false;
  let paused = false;
  let score = 0;
  let snake: number[][] = [];
  let dir = [1, 0];
  let nextDir = [1, 0];
  let food: number[] | null = null;
  let obstacles = new Set<string>();
  let tickId: ReturnType<typeof setInterval> | null = null;
  let destroyed = false;

  function publishState() {
    if (!onState) return;
    onState({ score, paused, dead });
  }

  function cols() {
    return Math.floor(host.getWidth() / CELL);
  }
  function rows() {
    return Math.floor(host.getHeight() / CELL);
  }

  function recomputeObstacles() {
    obstacles = host.getObstacleCellSet(CELL);
  }

  function findClearSpawn(cx: number, cy: number) {
    const c = cols(),
      r = rows();
    const isClear = (x: number, y: number) =>
      !obstacles.has(x + "," + y) && x >= 0 && y >= 0 && x < c && y < r;
    // Returned (x, y) is the TAIL position; body occupies x..x+3 and the
    // next move needs x+4 clear, so check those 5 cells.
    const fits = (x: number, y: number) =>
      isClear(x, y) &&
      isClear(x + 1, y) &&
      isClear(x + 2, y) &&
      isClear(x + 3, y) &&
      isClear(x + 4, y);
    for (let rad = 0; rad < Math.max(c, r); rad++) {
      for (let dy = -rad; dy <= rad; dy++) {
        for (let dx = -rad; dx <= rad; dx++) {
          if (Math.abs(dx) !== rad && Math.abs(dy) !== rad) continue;
          const x = cx + dx,
            y = cy + dy;
          if (fits(x, y)) return [x, y];
        }
      }
    }
    return null;
  }

  function spawnFood() {
    const c = cols(),
      r = rows();
    for (let attempt = 0; attempt < 500; attempt++) {
      const x = Math.floor(Math.random() * c);
      const y = Math.floor(Math.random() * r);
      const k = x + "," + y;
      if (obstacles.has(k)) continue;
      if (snake.some((s) => s[0] === x && s[1] === y)) continue;
      return [x, y];
    }
    return [0, 0];
  }

  function reset() {
    score = 0;
    dead = false;
    paused = false;
    dir = [1, 0];
    nextDir = [1, 0];
    recomputeObstacles();
    const c = cols();
    const seedX = clickX != null ? Math.floor(clickX / CELL) : Math.floor(c / 2);
    const seedY = clickY != null ? Math.floor(clickY / CELL) : Math.floor(rows() / 2);
    const [tx, ty] = findClearSpawn(seedX, seedY) || [seedX, seedY];
    snake = [
      [tx + 3, ty],
      [tx + 2, ty],
      [tx + 1, ty],
      [tx, ty],
    ];
    food = spawnFood();
    // Subsequent restarts shouldn't reuse the original click position —
    // center the new game so it doesn't land off-screen if the user
    // resized the window since the first launch.
    clickX = clickY = null;
  }

  function die() {
    dead = true;
    publishState();
    draw(true);
  }

  function tick() {
    if (destroyed || dead || paused) return;
    recomputeObstacles();
    if (!food) food = spawnFood();
    if (obstacles.has(food[0] + "," + food[1])) food = spawnFood();
    dir = nextDir;
    const head = [snake[0][0] + dir[0], snake[0][1] + dir[1]];
    if (head[0] < 0 || head[0] >= cols() || head[1] < 0 || head[1] >= rows()) return die();
    if (snake.some((s) => s[0] === head[0] && s[1] === head[1])) return die();
    if (obstacles.has(head[0] + "," + head[1])) return die();
    snake.unshift(head);
    if (head[0] === food[0] && head[1] === food[1]) {
      score++;
      food = spawnFood();
      publishState();
    } else {
      snake.pop();
    }
    draw();
  }

  function draw(showDead = false) {
    const W = host.getWidth();
    const H = host.getHeight();
    const dark = host.isDark();
    const snakeColor = dark ? rgbColor(140, 195, 255, 0.92) : rgbColor(40, 70, 140, 0.88);
    const foodColor = rgbColor(255, 82, 82);
    const headColor = dark ? rgbColor(200, 230, 255) : rgbColor(20, 50, 120);
    const primitives: CanvasPrimitive[] = [];

    const pulse = 1 + 0.15 * Math.sin(Date.now() / 150);
    const fs = (CELL - 2) * pulse;
    if (food) {
      const fx = food[0] * CELL + (CELL - fs) / 2;
      const fy = food[1] * CELL + (CELL - fs) / 2;
      primitives.push({
        type: "rectangle",
        origin: [fx, fy],
        size: [fs, fs],
        fill: colorPaint(foodColor),
      });
    }

    snake.forEach((s, i) => {
      primitives.push({
        type: "rectangle",
        origin: [s[0] * CELL + 1, s[1] * CELL + 1],
        size: [CELL - 2, CELL - 2],
        fill: colorPaint(i === 0 ? headColor : snakeColor),
      });
    });

    // Score panel is only drawn in wallpaper mode — windowed mode shows
    // it in the surrounding yore-statusbar instead (see app.ts).
    if (!host.isWindowed) {
      primitives.push({
        type: "rectangle",
        origin: [20, 20],
        size: [180, 36],
        fill: colorPaint(dark ? rgbColor(20, 30, 50, 0.85) : rgbColor(242, 246, 250, 0.9)),
        stroke: colorPaint(dark ? rgbColor(140, 195, 255, 0.6) : rgbColor(40, 70, 140, 0.55)),
      });
      primitives.push({
        type: "text",
        at: [32, 38],
        text: "SNAKE · SCORE " + score,
        color: colorPaint(dark ? rgbColor(200, 225, 255, 0.95) : rgbColor(40, 60, 120, 0.9)),
        size: 20,
        family: "display",
        baseline: "middle",
      });
    }

    if (showDead) {
      primitives.push({
        type: "rectangle",
        origin: [0, 0],
        size: [W, H],
        fill: colorPaint(dark ? rgbColor(0, 0, 0, 0.55) : rgbColor(255, 255, 255, 0.55)),
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 - 30],
        text: "GAME OVER",
        color: colorPaint(dark ? rgbColor(200, 225, 255, 0.98) : rgbColor(40, 60, 120, 0.95)),
        size: 64,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 16],
        text: "Score: " + score,
        color: colorPaint(dark ? rgbColor(200, 225, 255, 0.98) : rgbColor(40, 60, 120, 0.95)),
        size: 28,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 56],
        text: "SPACE to restart  ·  ESC to quit",
        color: colorPaint(dark ? rgbColor(200, 225, 255, 0.98) : rgbColor(40, 60, 120, 0.95)),
        size: 20,
        family: "display",
        align: "center",
      });
    } else if (paused) {
      primitives.push({
        type: "rectangle",
        origin: [0, 0],
        size: [W, H],
        fill: colorPaint(dark ? rgbColor(0, 0, 0, 0.4) : rgbColor(255, 255, 255, 0.4)),
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 - 10],
        text: "PAUSED",
        color: colorPaint(dark ? rgbColor(200, 225, 255, 0.98) : rgbColor(40, 60, 120, 0.95)),
        size: 64,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 36],
        text: "SPACE to resume",
        color: colorPaint(dark ? rgbColor(200, 225, 255, 0.98) : rgbColor(40, 60, 120, 0.95)),
        size: 20,
        family: "display",
        align: "center",
      });
    }
    host.surface.scene(primitives, W, H);
  }

  host.registerKeyHandler("snake", (k: KeySample) => {
    if (k.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if (dead && (k.key === " " || k.key === "Enter")) {
      reset();
      publishState();
      draw();
      return true;
    }
    if (dead) return false;
    if (k.key === " ") {
      paused = !paused;
      publishState();
      draw();
      return true;
    }
    if (paused) return false;
    const d = dir;
    if (k.key === "ArrowUp" && d[1] === 0) {
      nextDir = [0, -1];
      return true;
    }
    if (k.key === "ArrowDown" && d[1] === 0) {
      nextDir = [0, 1];
      return true;
    }
    if (k.key === "ArrowLeft" && d[0] === 0) {
      nextDir = [-1, 0];
      return true;
    }
    if (k.key === "ArrowRight" && d[0] === 0) {
      nextDir = [1, 0];
      return true;
    }
    return false;
  });

  host.onResize(() => {
    if (!destroyed) reset();
  });

  reset();
  publishState();
  draw();
  tickId = setInterval(tick, TICK_MS);

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (tickId) {
        clearInterval(tickId);
        tickId = null;
      }
    },
    restart() {
      reset();
      publishState();
      draw();
    },
    togglePause() {
      if (dead) {
        reset();
        publishState();
        draw();
        return;
      }
      paused = !paused;
      publishState();
      draw();
    },
  };
}
