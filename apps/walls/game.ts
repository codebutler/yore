// Walls — JezzBall-style game. Click to grow a horizontal or vertical
// wall outward from the click point until both ends lock against the
// playfield boundary, a locked wall, captured territory, or an
// obstacle. When ≥75% of the open area is sealed off the level clears.
//
// Wallpaper host: obstacles include visible windows/dock/h1, so walls
// can lean against window edges and shape capture regions around the
// chrome.
// Windowed-app host: no obstacles — the playfield is the bare interior
// of the yore-window, just balls bouncing in a rectangle.

import type { ToyHost, CreateGameOpts } from "../../sdk/lib/toy-shell/internal/types.ts";
import type { KeySample, PointerSample } from "../../sdk/platform/input.ts";
import { rgbColor, type CanvasPrimitive } from "../../sdk/gui/toolkit.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

const CELL = 10;
const BALL_R = 6;
const BALL_SPEED = 180;
const WALL_SPEED = 700;
const TARGET_PCT = 0.75;
const START_LIVES = 3;
const LIFE_BONUS_PER_LEVEL = 1;
const CELL_OPEN = 0;
const CELL_WALL = 2;
const CELL_CAPTURED = 3;

interface WallsBall {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface WallsWall {
  dir: string;
  cx: number;
  cy: number;
  end1: number;
  end2: number;
  end1Locked: boolean;
  end2Locked: boolean;
}

interface WallsGameState {
  phase: string;
  level: number;
  lives: number;
  score: number;
  direction: "v" | "h";
  wall: WallsWall | null;
  balls: WallsBall[];
  coverage: number;
  levelClearT: number;
}

export function createGame(host: ToyHost, opts: CreateGameOpts = {}) {
  const onState = opts.onState || null;
  // game/permanent/obstacles are set for real by resizeGrid()+resetGame()
  // before any other function runs (see the bottom of this function) — the
  // null! placeholders match that "non-null in practice" contract without
  // threading null-guards through every read below.
  let game: WallsGameState = null!;
  let rafId: number | null = null;
  let lastT = 0;
  let destroyed = false;
  let cols = 0,
    rows = 0;
  let permanent: number[] | Uint8Array<ArrayBuffer> = null!;
  let obstacles: number[] | Uint8Array<ArrayBuffer> = null!;
  let mouseX = 0;
  let mouseY = 0;

  function publishState() {
    if (!onState || !game) return;
    onState({
      level: game.level,
      coveragePct: Math.floor(game.coverage * 100),
      targetPct: Math.floor(TARGET_PCT * 100),
      lives: game.lives,
      score: game.score,
      direction: game.direction,
      phase: game.phase,
    });
  }

  function resizeGrid() {
    cols = Math.ceil(host.getWidth() / CELL);
    rows = Math.ceil(host.getHeight() / CELL);
    permanent = new Uint8Array(cols * rows);
    obstacles = new Uint8Array(cols * rows);
  }

  function refreshObstacles() {
    obstacles.fill(0);
    for (const r of host.getObstacleRects()) {
      const c0 = Math.max(0, Math.floor(r.left / CELL));
      const c1 = Math.min(cols, Math.ceil(r.right / CELL));
      const r0 = Math.max(0, Math.floor(r.top / CELL));
      const r1 = Math.min(rows, Math.ceil(r.bottom / CELL));
      for (let y = r0; y < r1; y++) {
        for (let x = c0; x < c1; x++) obstacles[y * cols + x] = 1;
      }
    }
  }

  function isSolid(c: number, r: number) {
    if (c < 0 || c >= cols || r < 0 || r >= rows) return true;
    const i = r * cols + c;
    return permanent[i] !== CELL_OPEN || obstacles[i] === 1;
  }

  function ballCollidesAt(x: number, y: number) {
    const W = host.getWidth();
    const H = host.getHeight();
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

  function spawnBalls(n: number) {
    game.balls = [];
    const W = host.getWidth();
    const H = host.getHeight();
    for (let i = 0; i < n; i++) {
      let x = 0,
        y = 0,
        tries = 0;
      while (tries++ < 200) {
        x = BALL_R + Math.random() * (W - 2 * BALL_R);
        y = BALL_R + Math.random() * (H - 2 * BALL_R);
        if (!ballCollidesAt(x, y)) break;
      }
      const a =
        (Math.random() * 0.5 + 0.25) * Math.PI + (Math.floor(Math.random() * 4) * Math.PI) / 2;
      game.balls.push({ x, y, vx: Math.cos(a) * BALL_SPEED, vy: Math.sin(a) * BALL_SPEED });
    }
  }

  function startLevel(level: number) {
    game.level = level;
    game.phase = "play";
    game.wall = null;
    permanent.fill(CELL_OPEN);
    refreshObstacles();
    spawnBalls(level + 1);
    game.coverage = 0;
  }

  function resetGame() {
    game = {
      phase: "play",
      level: 1,
      lives: START_LIVES,
      score: 0,
      direction: "v",
      wall: null,
      balls: [],
      coverage: 0,
      levelClearT: 0,
    };
    startLevel(1);
  }

  function startWall(localX: number, localY: number) {
    refreshObstacles();
    const cx = Math.floor(localX / CELL);
    const cy = Math.floor(localY / CELL);
    if (cx < 0 || cx >= cols || cy < 0 || cy >= rows) return;
    if (isSolid(cx, cy)) return;
    game.wall = {
      dir: game.direction,
      cx,
      cy,
      end1: 0,
      end2: 0,
      end1Locked: false,
      end2Locked: false,
    };
  }

  function nextCellSolid(w: { dir: string; cy: number; cx: number }, sign: number, end: number) {
    const tip = Math.floor(end);
    const next = tip + 1;
    if (w.dir === "v") {
      const r = w.cy + sign * next;
      return isSolid(w.cx, r);
    } else {
      const c = w.cx + sign * next;
      return isSolid(c, w.cy);
    }
  }

  function advanceEnd(
    w: { dir: string; cx: number; cy: number },
    sign: number,
    end: number,
    stepCells: number,
  ) {
    let cur = end;
    let remaining = stepCells;
    while (remaining > 0) {
      const tip = Math.floor(cur);
      const nextInt = tip + 1;
      const nextSolid =
        w.dir === "v" ? isSolid(w.cx, w.cy + sign * nextInt) : isSolid(w.cx + sign * nextInt, w.cy);
      if (nextSolid) {
        cur = tip;
        break;
      }
      const advance = Math.min(remaining, nextInt - cur);
      cur += advance;
      remaining -= advance;
    }
    return cur;
  }

  function wallRect(w: { end1: number; end2: number; dir: string; cx: number; cy: number }) {
    const tip1 = Math.floor(w.end1);
    const tip2 = Math.floor(w.end2);
    if (w.dir === "v") {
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

  function rectsOverlap(
    a: { left: number; top: number; right: number; bottom: number },
    b: { left: number; top: number; right: number; bottom: number },
  ) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function commitWall(w: { end1: number; end2: number; dir: string; cy: number; cx: number }) {
    const tip1 = Math.floor(w.end1);
    const tip2 = Math.floor(w.end2);
    if (w.dir === "v") {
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
    const cov = computeCoverage();
    const coverageChanged = game.coverage !== cov;
    game.coverage = cov;
    if (cov >= TARGET_PCT) {
      game.phase = "levelclear";
      game.levelClearT = performance.now();
      game.score += Math.floor(cov * 100) * 10 * game.level;
      publishState();
    } else if (coverageChanged) {
      publishState();
    }
  }

  function findOpenSeed(c: number, r: number) {
    for (let radius = 0; radius < 20; radius++) {
      for (let dr = -radius; dr <= radius; dr++) {
        for (let dc = -radius; dc <= radius; dc++) {
          if (Math.max(Math.abs(dr), Math.abs(dc)) !== radius) continue;
          const nc = c + dc,
            nr = r + dr;
          if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
          const i = nr * cols + nc;
          if (permanent[i] === CELL_OPEN && obstacles[i] === 0) return i;
        }
      }
    }
    return -1;
  }

  function tryVisit(i: number, visited: Uint8Array<ArrayBuffer>, queue: number[]) {
    if (visited[i]) return;
    if (permanent[i] !== CELL_OPEN) return;
    if (obstacles[i] === 1) return;
    visited[i] = 1;
    queue.push(i);
  }

  function floodCapture() {
    const visited = new Uint8Array(cols * rows);
    const queue = [];
    let head = 0;
    for (const b of game.balls) {
      const seed = findOpenSeed(Math.floor(b.x / CELL), Math.floor(b.y / CELL));
      if (seed < 0 || visited[seed]) continue;
      visited[seed] = 1;
      queue.push(seed);
    }
    while (head < queue.length) {
      const i = queue[head++];
      const c = i % cols;
      const r = (i - c) / cols;
      if (c > 0) tryVisit(i - 1, visited, queue);
      if (c < cols - 1) tryVisit(i + 1, visited, queue);
      if (r > 0) tryVisit(i - cols, visited, queue);
      if (r < rows - 1) tryVisit(i + cols, visited, queue);
    }
    for (let i = 0; i < cols * rows; i++) {
      if (!visited[i] && permanent[i] === CELL_OPEN && obstacles[i] === 0) {
        permanent[i] = CELL_CAPTURED;
      }
    }
  }

  function computeCoverage() {
    let captured = 0,
      open = 0;
    for (let i = 0; i < cols * rows; i++) {
      if (obstacles[i] === 1) continue;
      const c = permanent[i];
      if (c === CELL_CAPTURED) captured++;
      else if (c === CELL_WALL) captured++;
      else if (c === CELL_OPEN) open++;
    }
    const denom = captured + open;
    return denom === 0 ? 1 : captured / denom;
  }

  function updateWall(dt: number) {
    const w = game.wall;
    if (!w) return;

    const stepCells = (WALL_SPEED * dt) / CELL;
    if (!w.end1Locked) w.end1 = advanceEnd(w, -1, w.end1, stepCells);
    if (!w.end2Locked) w.end2 = advanceEnd(w, +1, w.end2, stepCells);

    w.end1Locked = w.end1Locked || nextCellSolid(w, -1, w.end1);
    w.end2Locked = w.end2Locked || nextCellSolid(w, +1, w.end2);

    const wr = wallRect(w);
    for (const b of game.balls) {
      const br = {
        left: b.x - BALL_R,
        top: b.y - BALL_R,
        right: b.x + BALL_R,
        bottom: b.y + BALL_R,
      };
      if (rectsOverlap(br, wr)) {
        game.wall = null;
        game.lives--;
        if (game.lives <= 0) game.phase = "gameover";
        publishState();
        return;
      }
    }

    if (w.end1Locked && w.end2Locked) commitWall(w);
  }

  function updateBalls(dt: number) {
    for (const b of game.balls) {
      const nx = b.x + b.vx * dt;
      if (ballCollidesAt(nx, b.y)) b.vx = -b.vx;
      else b.x = nx;
      const ny = b.y + b.vy * dt;
      if (ballCollidesAt(b.x, ny)) b.vy = -b.vy;
      else b.y = ny;
      if (ballCollidesAt(b.x, b.y)) {
        for (let step = 1; step < 12; step++) {
          if (!ballCollidesAt(b.x + step, b.y)) {
            b.x += step;
            break;
          }
          if (!ballCollidesAt(b.x - step, b.y)) {
            b.x -= step;
            break;
          }
          if (!ballCollidesAt(b.x, b.y + step)) {
            b.y += step;
            break;
          }
          if (!ballCollidesAt(b.x, b.y - step)) {
            b.y -= step;
            break;
          }
        }
      }
    }
  }

  function update(dt: number) {
    if (!game || game.phase !== "play") return;
    refreshObstacles();
    updateWall(dt);
    updateBalls(dt);
  }

  function render() {
    const W = host.getWidth();
    const H = host.getHeight();
    const dark = host.isDark();
    const accent = dark ? rgbColor(220, 240, 255) : rgbColor(20, 50, 120);
    const accentDim = dark ? rgbColor(220, 240, 255, 0.55) : rgbColor(20, 50, 120, 0.55);
    const capturedFill = dark ? rgbColor(140, 195, 255, 0.18) : rgbColor(40, 70, 140, 0.12);
    const panelBg = dark ? rgbColor(20, 30, 50, 0.85) : rgbColor(242, 246, 250, 0.9);
    const panelBorder = dark ? rgbColor(140, 195, 255, 0.6) : rgbColor(40, 70, 140, 0.55);
    const text = dark ? rgbColor(200, 225, 255, 0.95) : rgbColor(40, 60, 120, 0.9);
    const primitives: CanvasPrimitive[] = [];

    primitives.push({
      type: "rectangle",
      origin: [0, 0],
      size: [W, H],
      fill: colorPaint(dark ? rgbColor(0, 0, 0, 0) : rgbColor(255, 255, 255, 0)),
    });

    for (let r = 0; r < rows; r++) {
      let runStart = -1;
      for (let c = 0; c < cols; c++) {
        const v = permanent[r * cols + c];
        const isCap = v === CELL_CAPTURED;
        if (isCap && runStart < 0) runStart = c;
        else if (!isCap && runStart >= 0) {
          primitives.push({
            type: "rectangle",
            origin: [runStart * CELL, r * CELL],
            size: [(c - runStart) * CELL, CELL],
            fill: colorPaint(capturedFill),
          });
          runStart = -1;
        }
      }
      if (runStart >= 0)
        primitives.push({
          type: "rectangle",
          origin: [runStart * CELL, r * CELL],
          size: [(cols - runStart) * CELL, CELL],
          fill: colorPaint(capturedFill),
        });
    }

    for (let r = 0; r < rows; r++) {
      let runStart = -1;
      for (let c = 0; c < cols; c++) {
        const v = permanent[r * cols + c];
        const isWall = v === CELL_WALL;
        if (isWall && runStart < 0) runStart = c;
        else if (!isWall && runStart >= 0) {
          primitives.push({
            type: "rectangle",
            origin: [runStart * CELL, r * CELL],
            size: [(c - runStart) * CELL, CELL],
            fill: colorPaint(accent),
          });
          runStart = -1;
        }
      }
      if (runStart >= 0)
        primitives.push({
          type: "rectangle",
          origin: [runStart * CELL, r * CELL],
          size: [(cols - runStart) * CELL, CELL],
          fill: colorPaint(accent),
        });
    }

    if (game.wall) {
      const wr = wallRect(game.wall);
      primitives.push({
        type: "rectangle",
        origin: [wr.left, wr.top],
        size: [wr.right - wr.left, wr.bottom - wr.top],
        fill: colorPaint(accentDim),
      });
      if (!game.wall.end1Locked) {
        primitives.push({
          type: "rectangle",
          origin: [wr.left, wr.top],
          size: [CELL, CELL],
          fill: colorPaint(accent),
        });
      }
      if (!game.wall.end2Locked) {
        primitives.push({
          type: "rectangle",
          origin: [
            game.wall.dir === "v" ? wr.left : wr.right - CELL,
            game.wall.dir === "v" ? wr.bottom - CELL : wr.top,
          ],
          size: [CELL, CELL],
          fill: colorPaint(accent),
        });
      }
    }

    for (const b of game.balls) {
      primitives.push({
        type: "circle",
        center: [b.x, b.y],
        radius: BALL_R,
        fill: colorPaint(accent),
      });
    }

    if (game.phase === "play" && !game.wall) {
      if (game.direction === "v") {
        primitives.push({
          type: "line",
          from: [mouseX, mouseY - 14],
          to: [mouseX, mouseY + 14],
          color: colorPaint(accentDim),
          width: 2,
        });
      } else {
        primitives.push({
          type: "line",
          from: [mouseX - 14, mouseY],
          to: [mouseX + 14, mouseY],
          color: colorPaint(accentDim),
          width: 2,
        });
      }
    }

    // HUD panel: wallpaper mode only. Windowed mode uses yore-statusbar
    // populated via publishState() — the coverage % is pushed when it
    // actually changes (see update()), not every frame.
    if (!host.isWindowed) {
      const pct = Math.floor(game.coverage * 100);
      const dirGlyph = game.direction === "v" ? "↕" : "↔";
      const hudText = `WALLS · LV ${game.level} · ${pct}%/${Math.floor(TARGET_PCT * 100)}% · LIVES ${game.lives} · DIR ${dirGlyph} (space)`;
      primitives.push({
        type: "rectangle",
        origin: [20, 20],
        size: [460, 36],
        fill: colorPaint(panelBg),
        stroke: colorPaint(panelBorder),
      });
      primitives.push({
        type: "text",
        at: [32, 38],
        text: hudText,
        color: colorPaint(text),
        size: 20,
        family: "display",
        align: "left",
        baseline: "middle",
      });
    }

    if (game.phase === "gameover") {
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
        color: colorPaint(text),
        size: 64,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 16],
        text: "Score: " + game.score,
        color: colorPaint(text),
        size: 28,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 56],
        text: "Click to restart  ·  ESC to quit",
        color: colorPaint(text),
        size: 20,
        family: "display",
        align: "center",
      });
    } else if (game.phase === "levelclear") {
      primitives.push({
        type: "rectangle",
        origin: [0, 0],
        size: [W, H],
        fill: colorPaint(dark ? rgbColor(0, 0, 0, 0.55) : rgbColor(255, 255, 255, 0.55)),
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 - 30],
        text: "LEVEL " + game.level + " CLEARED",
        color: colorPaint(text),
        size: 64,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 16],
        text: Math.floor(game.coverage * 100) + "% captured  ·  Score " + game.score,
        color: colorPaint(text),
        size: 28,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 56],
        text: "Click for next level  ·  ESC to quit",
        color: colorPaint(text),
        size: 20,
        family: "display",
        align: "center",
      });
    }
    host.surface.scene(primitives, W, H);
  }

  function loop(now: number) {
    if (destroyed) return;
    const dt = Math.min((now - lastT) / 1000, 0.033);
    lastT = now;
    update(dt);
    render();
    rafId = requestAnimationFrame(loop);
  }

  function pointerToLocal(e: { clientX: number; clientY: number }) {
    const r = host.surface.clientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  host.registerKeyHandler("walls", (k: KeySample) => {
    if (k.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if (k.key === " " || k.code === "Space") {
      if (game) {
        game.direction = game.direction === "v" ? "h" : "v";
        publishState();
      }
      return true;
    }
    return false;
  });
  host.addPointer({
    onMove(e: PointerSample) {
      const p = pointerToLocal(e);
      mouseX = p.x;
      mouseY = p.y;
    },
    onDown(e: PointerSample) {
      if (!game) return;
      // Wallpaper mode: canvas is pointer-events:none, so pointers land on real
      // desktop chrome — skip those so a window/button click doesn't drop a
      // wall. Windowed mode scopes the stream to the canvas already.
      if (!host.isWindowed && e.overInteractiveChrome) return;
      if (e.button !== 0) return;
      if (game.phase === "play") {
        if (game.wall) return;
        const p = pointerToLocal(e);
        startWall(p.x, p.y);
      } else if (game.phase === "gameover") {
        resetGame();
        publishState();
      } else if (game.phase === "levelclear") {
        game.lives += LIFE_BONUS_PER_LEVEL;
        startLevel(game.level + 1);
        publishState();
      }
    },
  });
  host.onResize(() => {
    if (!destroyed) {
      resizeGrid();
      resetGame();
      publishState();
    }
  });

  resizeGrid();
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
      game = null!;
      permanent = obstacles = null!;
    },
    restart() {
      resetGame();
      publishState();
    },
    toggleDirection() {
      if (!game) return;
      game.direction = game.direction === "v" ? "h" : "v";
      publishState();
    },
  };
}
