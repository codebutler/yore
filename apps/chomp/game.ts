// Chomp — maze-chase game. Walls are whatever the host says are walls.
//
// Wallpaper host: walls = currently-visible windows / dock / chrome.
// Dragging a window mid-game reshapes the maze and pellets re-balance.
//
// Windowed-app host: walls = none (host obstacle queries return empty),
// so the entire window is one big open arena; pellets fill every cell
// and ghosts can roam freely.

import { CELL } from "../../sdk/system/windows/internal/state.ts";
import type {
  ToyHost,
  CreateGameOpts,
  ToyGameHandle,
  ObstacleRect,
} from "../../sdk/lib/toy-shell/internal/types.ts";
import type { KeySample } from "../../sdk/platform/input.ts";
import { rgbColor, type CanvasPrimitive } from "../../sdk/gui/toolkit.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

const GCELL = CELL * 4;
const CHOMPER_SPEED = 180;
const GHOST_SPEED = 150;
const CHOMPER_R = 12;
const GHOST_R = 12;
const COLLISION_DIST = CHOMPER_R + GHOST_R;
const PELLET_SIZE = 20;
const PELLET_INSET = (40 - PELLET_SIZE) / 2;
const N_GHOSTS = 2;
const ALIGN_TOL = 3;
const GHOST_SAFE_DIST_CELLS = 6;

interface ChompEntity {
  x: number;
  y: number;
  dirX: number;
  dirY: number;
  decidedAt?: string | null;
  queuedDirX: number;
  queuedDirY: number;
}

type ObsSnapshot = { left: number; top: number; right: number; bottom: number };

interface ChompState {
  score: number;
  totalPellets: number;
  phase: string;
  chomper: ChompEntity;
  obstacles: ObstacleRect[];
  pellets: Set<string>;
  ghosts: ChompEntity[];
  prevObs?: Map<string, ObsSnapshot>;
  cols?: number;
  rows?: number;
}

export function createGame(host: ToyHost, opts: CreateGameOpts = {}): ToyGameHandle {
  const onState = opts.onState || null;
  let state: ChompState | null = null;
  let paused = false;
  let rafId: number | null = null;
  let lastT = 0;
  let destroyed = false;

  function publishState() {
    if (!onState) return;
    onState({
      score: state?.score ?? 0,
      total: state?.totalPellets ?? 0,
      paused,
      phase: state?.phase ?? "playing",
    });
  }

  function isWallCell(col: number, row: number, obstacles: ObstacleRect[]) {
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

  function cellOf(x: number, y: number) {
    return { col: Math.floor(x / GCELL), row: Math.floor(y / GCELL) };
  }

  function wrap(e: ChompEntity) {
    const W = host.getWidth();
    const H = host.getHeight();
    let wrapped = false;
    if (e.x < 0) {
      e.x += W;
      wrapped = true;
    } else if (e.x > W) {
      e.x -= W;
      wrapped = true;
    }
    if (e.y < 0) {
      e.y += H;
      wrapped = true;
    } else if (e.y > H) {
      e.y -= H;
      wrapped = true;
    }
    if (wrapped) e.decidedAt = null;
  }

  function resetGame() {
    const W = host.getWidth();
    const H = host.getHeight();
    const cols = Math.floor(W / GCELL);
    const rows = Math.floor(H / GCELL);
    const obstacles = host.getObstacleRects();

    let startCol = Math.floor(cols / 2);
    let startRow = Math.floor(rows / 2);
    if (isWallCell(startCol, startRow, obstacles)) {
      outer: for (let r = 1; r < Math.max(cols, rows); r++) {
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
            const c = startCol + dx;
            const rr = startRow + dy;
            if (c >= 0 && c < cols && rr >= 0 && rr < rows && !isWallCell(c, rr, obstacles)) {
              startCol = c;
              startRow = rr;
              break outer;
            }
          }
        }
      }
    }

    const pellets = new Set<string>();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!isWallCell(c, r, obstacles)) pellets.add(c + "," + r);
      }
    }
    pellets.delete(startCol + "," + startRow);

    const ghosts = [];
    for (let i = 0; i < N_GHOSTS; i++) {
      let gc = startCol,
        gr = startRow;
      for (let a = 0; a < 200; a++) {
        const tc = Math.floor(Math.random() * cols);
        const tr = Math.floor(Math.random() * rows);
        if (isWallCell(tc, tr, obstacles)) continue;
        if (Math.hypot(tc - startCol, tr - startRow) < GHOST_SAFE_DIST_CELLS) continue;
        gc = tc;
        gr = tr;
        break;
      }
      ghosts.push({
        x: gc * GCELL + GCELL / 2,
        y: gr * GCELL + GCELL / 2,
        dirX: 0,
        dirY: 0,
        queuedDirX: 0,
        queuedDirY: 0,
      });
      pellets.delete(gc + "," + gr);
    }

    state = {
      chomper: {
        x: startCol * GCELL + GCELL / 2,
        y: startRow * GCELL + GCELL / 2,
        dirX: 0,
        dirY: 0,
        queuedDirX: 0,
        queuedDirY: 0,
      },
      ghosts,
      pellets,
      obstacles,
      cols,
      rows,
      score: 0,
      totalPellets: pellets.size,
      phase: "playing",
    };
  }

  function isAxisAligned(coord: number) {
    const k = (coord - GCELL / 2) / GCELL;
    return Math.abs(k - Math.round(k)) * GCELL < ALIGN_TOL;
  }

  function updateChomper(dt: number) {
    const p = state!.chomper;
    const obstacles = state!.obstacles;
    const curCol = Math.floor(p.x / GCELL);
    const curRow = Math.floor(p.y / GCELL);
    const curKey = curCol + "," + curRow;
    const aligned = isAxisAligned(p.x) && isAxisAligned(p.y);

    if (p.queuedDirX !== 0 && p.dirX !== 0 && p.queuedDirX === -p.dirX) {
      p.dirX = p.queuedDirX;
      p.queuedDirX = p.queuedDirY = 0;
    } else if (p.queuedDirY !== 0 && p.dirY !== 0 && p.queuedDirY === -p.dirY) {
      p.dirY = p.queuedDirY;
      p.queuedDirX = p.queuedDirY = 0;
    }

    if (aligned && p.decidedAt !== curKey) {
      p.x = curCol * GCELL + GCELL / 2;
      p.y = curRow * GCELL + GCELL / 2;
      p.decidedAt = curKey;

      if (p.queuedDirX !== 0 || p.queuedDirY !== 0) {
        if (!isWallCell(curCol + p.queuedDirX, curRow + p.queuedDirY, obstacles)) {
          p.dirX = p.queuedDirX;
          p.dirY = p.queuedDirY;
          p.queuedDirX = p.queuedDirY = 0;
        }
      }
      if (p.dirX || p.dirY) {
        if (isWallCell(curCol + p.dirX, curRow + p.dirY, obstacles)) {
          p.dirX = p.dirY = 0;
        }
      }
    } else if (p.dirX === 0 && p.dirY === 0 && (p.queuedDirX || p.queuedDirY)) {
      if (!isWallCell(curCol + p.queuedDirX, curRow + p.queuedDirY, obstacles)) {
        p.x = curCol * GCELL + GCELL / 2;
        p.y = curRow * GCELL + GCELL / 2;
        p.dirX = p.queuedDirX;
        p.dirY = p.queuedDirY;
        p.queuedDirX = p.queuedDirY = 0;
      }
    }

    if (p.dirX || p.dirY) {
      p.x += p.dirX * CHOMPER_SPEED * dt;
      p.y += p.dirY * CHOMPER_SPEED * dt;
      wrap(p);
    }
  }

  function updateGhost(g: ChompEntity, dt: number) {
    const obstacles = state!.obstacles;
    const curCol = Math.floor(g.x / GCELL);
    const curRow = Math.floor(g.y / GCELL);
    const curKey = curCol + "," + curRow;
    const aligned = isAxisAligned(g.x) && isAxisAligned(g.y);
    if (aligned && g.decidedAt !== curKey) {
      g.x = curCol * GCELL + GCELL / 2;
      g.y = curRow * GCELL + GCELL / 2;
      g.decidedAt = curKey;
      const opts = [];
      if (!isWallCell(curCol - 1, curRow, obstacles)) opts.push([-1, 0]);
      if (!isWallCell(curCol + 1, curRow, obstacles)) opts.push([1, 0]);
      if (!isWallCell(curCol, curRow - 1, obstacles)) opts.push([0, -1]);
      if (!isWallCell(curCol, curRow + 1, obstacles)) opts.push([0, 1]);
      const forward = opts.filter(([dx, dy]) => !(dx === -g.dirX && dy === -g.dirY));
      const pool = forward.length > 0 ? forward : opts;
      if (pool.length > 0) {
        const [dx, dy] = pool[(Math.random() * pool.length) | 0];
        g.dirX = dx;
        g.dirY = dy;
      } else {
        g.dirX = g.dirY = 0;
      }
    }

    if (g.dirX || g.dirY) {
      g.x += g.dirX * GHOST_SPEED * dt;
      g.y += g.dirY * GHOST_SPEED * dt;
      wrap(g);
    }
  }

  function shiftPelletsStrip(leavingKeys: string[], arrivingKeys: string[]) {
    const n = Math.min(leavingKeys.length, arrivingKeys.length);
    for (let i = 0; i < n; i++) {
      const ak = arrivingKeys[i];
      if (state!.pellets.has(ak)) {
        state!.pellets.delete(ak);
        state!.pellets.add(leavingKeys[i]);
      }
    }
  }

  function entityOverlapsRect(
    e: { x: number; y: number },
    r: { left: number; right: number; top: number; bottom: number },
    radius: number,
  ) {
    return (
      e.x + radius > r.left &&
      e.x - radius < r.right &&
      e.y + radius > r.top &&
      e.y - radius < r.bottom
    );
  }

  function shiftEntitiesByObstacle(
    prev: { left: number; top: number },
    curr: { left: number; top: number; right: number; bottom: number },
  ) {
    const dx = curr.left - prev.left;
    const dy = curr.top - prev.top;
    if (dx === 0 && dy === 0) return;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const all = [
      { e: state!.chomper, r: CHOMPER_R },
      ...state!.ghosts.map((g) => ({ e: g, r: GHOST_R })),
    ];
    for (const { e, r } of all) {
      if (!entityOverlapsRect(e, curr, r)) continue;
      if (horizontal) {
        const targetCol =
          dx > 0 ? Math.floor((curr.left - r - 1) / GCELL) : Math.floor((curr.right + r) / GCELL);
        e.x = targetCol * GCELL + GCELL / 2;
        const otherRow = Math.round((e.y - GCELL / 2) / GCELL);
        e.y = otherRow * GCELL + GCELL / 2;
      } else {
        const targetRow =
          dy > 0 ? Math.floor((curr.top - r - 1) / GCELL) : Math.floor((curr.bottom + r) / GCELL);
        e.y = targetRow * GCELL + GCELL / 2;
        const otherCol = Math.round((e.x - GCELL / 2) / GCELL);
        e.x = otherCol * GCELL + GCELL / 2;
      }
      e.dirX = e.dirY = 0;
      if (e === state!.chomper) e.queuedDirX = e.queuedDirY = 0;
      e.decidedAt = null;
      wrap(e);
    }
  }

  function shiftPelletsAlongObstacle(
    prev: { left: number; top: number },
    curr: { left: number; top: number; right: number; bottom: number },
  ) {
    const prevCL = Math.floor(prev.left / GCELL);
    const prevCT = Math.floor(prev.top / GCELL);
    const currCL = Math.floor(curr.left / GCELL);
    const currCT = Math.floor(curr.top / GCELL);
    const cw = Math.max(1, Math.round((curr.right - curr.left) / GCELL));
    const ch = Math.max(1, Math.round((curr.bottom - curr.top) / GCELL));

    const dx = currCL - prevCL;
    if (dx !== 0) {
      const absDx = Math.abs(dx);
      for (let i = 0; i < absDx; i++) {
        const leavingCol = dx > 0 ? prevCL + i : prevCL + cw - 1 - i;
        const arrivingCol = dx > 0 ? prevCL + cw + i : prevCL - 1 - i;
        const leaving = [],
          arriving = [];
        for (let r = prevCT; r < prevCT + ch; r++) {
          leaving.push(leavingCol + "," + r);
          arriving.push(arrivingCol + "," + r);
        }
        shiftPelletsStrip(leaving, arriving);
      }
    }

    const dy = currCT - prevCT;
    if (dy !== 0) {
      const absDy = Math.abs(dy);
      for (let i = 0; i < absDy; i++) {
        const leavingRow = dy > 0 ? prevCT + i : prevCT + ch - 1 - i;
        const arrivingRow = dy > 0 ? prevCT + ch + i : prevCT - 1 - i;
        const leaving = [],
          arriving = [];
        for (let c = currCL; c < currCL + cw; c++) {
          leaving.push(c + "," + leavingRow);
          arriving.push(c + "," + arrivingRow);
        }
        shiftPelletsStrip(leaving, arriving);
      }
    }
  }

  function rebalancePellets() {
    const s = state!;
    if (!s.prevObs) s.prevObs = new Map();
    for (const o of s.obstacles) {
      const prev = s.prevObs.get(o.id);
      if (prev) {
        const prevCL = Math.floor(prev.left / GCELL);
        const prevCT = Math.floor(prev.top / GCELL);
        const currCL = Math.floor(o.left / GCELL);
        const currCT = Math.floor(o.top / GCELL);
        if (prevCL !== currCL || prevCT !== currCT) {
          shiftPelletsAlongObstacle(prev, o);
        }
        if (prev.left !== o.left || prev.top !== o.top) {
          shiftEntitiesByObstacle(prev, o);
        }
      }
    }
    s.prevObs.clear();
    for (const o of s.obstacles) {
      s.prevObs.set(o.id, { left: o.left, top: o.top, right: o.right, bottom: o.bottom });
    }
  }

  function update(dt: number) {
    if (!state) return;
    state.obstacles = host.getObstacleRects();
    rebalancePellets();
    if (state.phase !== "playing" || paused) return;

    updateChomper(dt);

    const p = state.chomper;
    const c = cellOf(p.x, p.y);
    const k = c.col + "," + c.row;
    if (state.pellets.has(k)) {
      state.pellets.delete(k);
      state.score++;
      if (state.pellets.size === 0) {
        state.phase = "won";
        publishState();
        return;
      }
      publishState();
    }

    for (let i = 0; i < state.ghosts.length; i++) {
      const g = state.ghosts[i];
      updateGhost(g, dt);
      if (Math.hypot(g.x - p.x, g.y - p.y) < COLLISION_DIST) {
        state.phase = "gameover";
        publishState();
        return;
      }
    }
  }

  function render() {
    if (!state) return;
    const W = host.getWidth();
    const H = host.getHeight();
    const dark = host.isDark();
    const chomperColor = rgbColor(255, 220, 60, 0.95);
    const ghostColor = dark ? rgbColor(255, 110, 110, 0.92) : rgbColor(200, 60, 60, 0.9);
    const pelletColor = dark ? rgbColor(110, 180, 245, 0.4) : rgbColor(50, 95, 175, 0.4);
    const textColor = dark ? rgbColor(200, 225, 255, 0.95) : rgbColor(40, 60, 120, 0.9);
    const panelBg = dark ? rgbColor(20, 30, 50, 0.85) : rgbColor(242, 246, 250, 0.9);
    const panelBorder = dark ? rgbColor(140, 195, 255, 0.6) : rgbColor(40, 70, 140, 0.55);
    const primitives: CanvasPrimitive[] = [];

    for (const key of state.pellets) {
      const ci = key.indexOf(",");
      const col = +key.slice(0, ci);
      const row = +key.slice(ci + 1);
      if (isWallCell(col, row, state.obstacles)) continue;
      const x = col * GCELL + PELLET_INSET;
      const y = row * GCELL + PELLET_INSET;
      primitives.push({
        type: "rectangle",
        origin: [x, y],
        size: [PELLET_SIZE, PELLET_SIZE],
        fill: colorPaint(pelletColor),
      });
    }

    primitives.push({
      type: "circle",
      center: [state.chomper.x, state.chomper.y],
      radius: CHOMPER_R,
      fill: colorPaint(chomperColor),
    });

    for (let i = 0; i < state.ghosts.length; i++) {
      const g = state.ghosts[i];
      primitives.push({
        type: "circle",
        center: [g.x, g.y],
        radius: GHOST_R,
        fill: colorPaint(ghostColor),
      });
    }

    // Score panel: wallpaper mode only — windowed mode uses yore-statusbar.
    if (!host.isWindowed) {
      primitives.push({
        type: "rectangle",
        origin: [20, 20],
        size: [260, 36],
        fill: colorPaint(panelBg),
        stroke: colorPaint(panelBorder),
      });
      primitives.push({
        type: "text",
        at: [32, 38],
        text: "CHOMP · " + state.score + " / " + state.totalPellets,
        color: colorPaint(textColor),
        size: 20,
        family: "display",
        align: "left",
        baseline: "middle",
      });
    }

    if (state.phase === "gameover" || state.phase === "won") {
      primitives.push({
        type: "rectangle",
        origin: [0, 0],
        size: [W, H],
        fill: colorPaint(dark ? rgbColor(0, 0, 0, 0.55) : rgbColor(255, 255, 255, 0.55)),
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 - 30],
        text: state.phase === "won" ? "CLEARED!" : "GAME OVER",
        color: colorPaint(textColor),
        size: 64,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 16],
        text: "Score: " + state.score,
        color: colorPaint(textColor),
        size: 28,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 56],
        text: "Space to restart  ·  ESC to quit",
        color: colorPaint(textColor),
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
        color: colorPaint(textColor),
        size: 64,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 36],
        text: "SPACE to resume",
        color: colorPaint(textColor),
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

  host.registerKeyHandler("chomp", (k: KeySample) => {
    if (!state) return false;
    if (k.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if (state.phase !== "playing") {
      if (k.key === " " || k.key === "Enter") {
        resetGame();
        paused = false;
        publishState();
        return true;
      }
      return false;
    }
    if (k.key === " ") {
      paused = !paused;
      publishState();
      return true;
    }
    if (paused) return false;
    let dx = 0,
      dy = 0;
    if (k.key === "ArrowUp") dy = -1;
    else if (k.key === "ArrowDown") dy = 1;
    else if (k.key === "ArrowLeft") dx = -1;
    else if (k.key === "ArrowRight") dx = 1;
    else return false;
    state.chomper.queuedDirX = dx;
    state.chomper.queuedDirY = dy;
    return true;
  });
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
      state = null;
    },
    restart() {
      resetGame();
      paused = false;
      publishState();
    },
    togglePause() {
      if (!state) return;
      if (state.phase !== "playing") {
        resetGame();
        paused = false;
        publishState();
        return;
      }
      paused = !paused;
      publishState();
    },
  };
}
