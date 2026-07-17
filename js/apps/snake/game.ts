// Snake — pure game logic. Built on top of a host (see lib/toy-shell.js):
// the host owns the canvas, dimensions, obstacle source, and key
// registration. The wallpaper wrapper passes a host that draws fullscreen
// over the desktop and treats visible windows as obstacles; the windowed
// app wrapper passes a host whose canvas fits its cb-window and reports
// no obstacles.

import { CELL } from "../../state.js";

const TICK_MS = 110;

export function createGame(
  host: {
    canvas?: HTMLCanvasElement;
    isWindowed: any;
    ctx: any;
    getWidth: any;
    getHeight: any;
    onResize: any;
    getObstacleRects?: (
      selectors: any,
    ) => { el: Element; left: number; top: number; right: number; bottom: number }[];
    getObstacleCellSet: any;
    fillObstacleMask?: (buf: any, cell: any, cols: any, rows: any, selectors: any) => void;
    registerKeyHandler: any;
    addPointerListener?: (type: any, fn: any, opts: any) => () => void;
    isDark: any;
    onQuit?: (fn: any) => void;
    teardown?: () => void;
    requestQuit?: any;
  },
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
  let snake: any[][] = [];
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
    const fits = (x: number, y: any) =>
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
    const ctx = host.ctx;
    const W = host.getWidth();
    const H = host.getHeight();
    const dark = host.isDark();
    const snakeColor = dark ? "rgba(140, 195, 255, 0.92)" : "rgba(40, 70, 140, 0.88)";
    const foodColor = "#ff5252";
    const headColor = dark ? "rgba(200, 230, 255, 1)" : "rgba(20, 50, 120, 1)";

    ctx.clearRect(0, 0, W, H);

    const pulse = 1 + 0.15 * Math.sin(Date.now() / 150);
    const fs = (CELL - 2) * pulse;
    if (food) {
      const fx = food[0] * CELL + (CELL - fs) / 2;
      const fy = food[1] * CELL + (CELL - fs) / 2;
      ctx.fillStyle = foodColor;
      ctx.fillRect(fx, fy, fs, fs);
    }

    snake.forEach((s, i) => {
      ctx.fillStyle = i === 0 ? headColor : snakeColor;
      ctx.fillRect(s[0] * CELL + 1, s[1] * CELL + 1, CELL - 2, CELL - 2);
    });

    // Score panel is only drawn in wallpaper mode — windowed mode shows
    // it in the surrounding cb-statusbar instead (see app.js).
    if (!host.isWindowed) {
      ctx.fillStyle = dark ? "rgba(20, 30, 50, 0.85)" : "rgba(242, 246, 250, 0.9)";
      ctx.fillRect(20, 20, 180, 36);
      ctx.strokeStyle = dark ? "rgba(140, 195, 255, 0.6)" : "rgba(40, 70, 140, 0.55)";
      ctx.strokeRect(20.5, 20.5, 180, 36);
      ctx.fillStyle = dark ? "rgba(200, 225, 255, 0.95)" : "rgba(40, 60, 120, 0.9)";
      ctx.font = '20px "VT323", monospace';
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText("SNAKE · SCORE " + score, 32, 38);
    }

    if (showDead) {
      ctx.fillStyle = dark ? "rgba(0, 0, 0, 0.55)" : "rgba(255, 255, 255, 0.55)";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = dark ? "rgba(200, 225, 255, 0.98)" : "rgba(40, 60, 120, 0.95)";
      ctx.textAlign = "center";
      ctx.font = '64px "VT323", monospace';
      ctx.fillText("GAME OVER", W / 2, H / 2 - 30);
      ctx.font = '28px "VT323", monospace';
      ctx.fillText("Score: " + score, W / 2, H / 2 + 16);
      ctx.font = '20px "VT323", monospace';
      ctx.fillText("SPACE to restart  ·  ESC to quit", W / 2, H / 2 + 56);
    } else if (paused) {
      ctx.fillStyle = dark ? "rgba(0, 0, 0, 0.4)" : "rgba(255, 255, 255, 0.4)";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = dark ? "rgba(200, 225, 255, 0.98)" : "rgba(40, 60, 120, 0.95)";
      ctx.textAlign = "center";
      ctx.font = '64px "VT323", monospace';
      ctx.fillText("PAUSED", W / 2, H / 2 - 10);
      ctx.font = '20px "VT323", monospace';
      ctx.fillText("SPACE to resume", W / 2, H / 2 + 36);
    }
  }

  host.registerKeyHandler("snake", (e: { key: string }) => {
    if (e.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if (dead && (e.key === " " || e.key === "Enter")) {
      reset();
      publishState();
      draw();
      return true;
    }
    if (dead) return false;
    if (e.key === " ") {
      paused = !paused;
      publishState();
      draw();
      return true;
    }
    if (paused) return false;
    const d = dir;
    if (e.key === "ArrowUp" && d[1] === 0) {
      nextDir = [0, -1];
      return true;
    }
    if (e.key === "ArrowDown" && d[1] === 0) {
      nextDir = [0, 1];
      return true;
    }
    if (e.key === "ArrowLeft" && d[0] === 0) {
      nextDir = [-1, 0];
      return true;
    }
    if (e.key === "ArrowRight" && d[0] === 0) {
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
