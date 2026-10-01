// Minesweeper. The minefield covers the playfield and any cell
// overlapping an obstacle (wallpaper mode) is excluded.
//
// Wallpaper host: windows/dock/h1 carve no-go zones out of the
// minefield, leaving the desktop chrome visible underneath.
// Windowed-app host: no obstacles, so the playfield is one solid grid
// filling the window.

import { CELL } from "../../sdk/system/windows/internal/state.ts";
import type { ObstacleRect, ToyHost } from "../../sdk/lib/toy-shell/internal/types.ts";
import type { KeySample, PointerSample } from "../../sdk/platform/input.ts";
import { rgbColor, type CanvasPrimitive } from "../../sdk/gui/toolkit.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

const GCELL = CELL * 4;
const MINE_DENSITY = 0.12;

function parseColor(value: string) {
  const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
  if (match) return colorPaint(rgbColor(+match[1], +match[2], +match[3], match[4] ? +match[4] : 1));
  if (value.startsWith("#")) {
    const n = Number.parseInt(value.slice(1), 16);
    return colorPaint(rgbColor((n >> 16) & 255, (n >> 8) & 255, n & 255));
  }
  return colorPaint(rgbColor(0, 0, 0));
}

interface MinesCell {
  wall: boolean;
  mine: boolean;
  revealed: boolean;
  flagged: boolean;
  n: number;
}

interface MinesState {
  totalMines: number;
  flagCount: number;
  phase: string;
  cols: number;
  rows: number;
  cells: MinesCell[];
  losingIdx: number;
  endedAt: number;
  revealedCount: number;
  totalOpen: number;
  startedAt: number;
}

export function createGame(
  host: ToyHost,
  opts: {
    onState?: ((s: { remaining: number; seconds: number; phase: string }) => void) | null;
  } = {},
) {
  const onState = opts.onState || null;
  let state: MinesState | null = null;
  let rafId: number | null = null;
  let destroyed = false;
  let lastPublishedSec = -1;

  function publishState() {
    if (!onState) return;
    lastPublishedSec = elapsedSec();
    onState({
      remaining: state ? state!.totalMines - state!.flagCount : 0,
      seconds: lastPublishedSec,
      phase: state?.phase ?? "fresh",
    });
  }

  function isWallRect(col: number, row: number, obstacles: ObstacleRect[]) {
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

  function idx(c: number, r: number) {
    return r * state!.cols + c;
  }
  function inBounds(c: number, r: number) {
    return c >= 0 && c < state!.cols && r >= 0 && r < state!.rows;
  }

  function neighbours(c: number, r: number): [number, number][] {
    const out: [number, number][] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nc = c + dx,
          nr = r + dy;
        if (inBounds(nc, nr)) out.push([nc, nr]);
      }
    }
    return out;
  }

  function resetGame() {
    const cols = Math.floor(host.getWidth() / GCELL);
    const rows = Math.floor(host.getHeight() / GCELL);
    const obstacles = host.getObstacleRects();

    const cells: MinesCell[] = Array.from({ length: cols * rows });
    let openCount = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const wall = isWallRect(c, r, obstacles);
        cells[r * cols + c] = { wall, mine: false, revealed: false, flagged: false, n: 0 };
        if (!wall) openCount++;
      }
    }

    state = {
      cols,
      rows,
      cells,
      totalOpen: openCount,
      totalMines: Math.max(1, Math.floor(openCount * MINE_DENSITY)),
      revealedCount: 0,
      flagCount: 0,
      phase: "fresh",
      startedAt: 0,
      endedAt: 0,
      losingIdx: -1,
    };
  }

  function placeMines(safeC: number, safeR: number) {
    const forbidden = new Set<number>();
    forbidden.add(idx(safeC, safeR));
    for (const [nc, nr] of neighbours(safeC, safeR)) forbidden.add(idx(nc, nr));
    const candidates: number[] = [];
    for (let i = 0; i < state!.cells.length; i++) {
      if (state!.cells[i].wall) continue;
      if (forbidden.has(i)) continue;
      candidates.push(i);
    }
    const want = Math.min(state!.totalMines, candidates.length);
    for (let i = 0; i < want; i++) {
      const j = i + Math.floor(Math.random() * (candidates.length - i));
      const tmp = candidates[i];
      candidates[i] = candidates[j];
      candidates[j] = tmp;
      state!.cells[candidates[i]].mine = true;
    }
    state!.totalMines = want;

    for (let r = 0; r < state!.rows; r++) {
      for (let c = 0; c < state!.cols; c++) {
        const cell = state!.cells[idx(c, r)];
        if (cell.wall || cell.mine) continue;
        let n = 0;
        for (const [nc, nr] of neighbours(c, r)) {
          const nb = state!.cells[idx(nc, nr)];
          if (nb && !nb.wall && nb.mine) n++;
        }
        cell.n = n;
      }
    }
  }

  function reveal(c: number, r: number) {
    const stack: [number, number][] = [[c, r]];
    while (stack.length) {
      const [cc, rr] = stack.pop()!;
      const cell = state!.cells[idx(cc, rr)];
      if (!cell || cell.wall || cell.revealed || cell.flagged) continue;
      cell.revealed = true;
      if (cell.mine) {
        state!.phase = "lost";
        state!.losingIdx = idx(cc, rr);
        state!.endedAt = performance.now();
        for (const m of state!.cells) if (m.mine) m.revealed = true;
        publishState();
        return;
      }
      state!.revealedCount++;
      if (cell.n === 0) {
        for (const [nc, nr] of neighbours(cc, rr)) stack.push([nc, nr]);
      }
    }
  }

  function checkWin() {
    return state!.revealedCount === state!.totalOpen - state!.totalMines;
  }

  function pointerCell(e: PointerSample) {
    const r = host.surface.clientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const c = Math.floor(x / GCELL);
    const row = Math.floor(y / GCELL);
    if (!inBounds(c, row)) return null;
    return { c, r: row };
  }

  function handleClick(e: PointerSample, isRight: boolean) {
    if (!state) return false;
    if (state!.phase === "won" || state!.phase === "lost") {
      resetGame();
      return true;
    }
    const hit = pointerCell(e);
    if (!hit) return false;
    const cell = state!.cells[idx(hit.c, hit.r)];
    if (!cell || cell.wall) return false;

    if (isRight) {
      if (cell.revealed) return true;
      cell.flagged = !cell.flagged;
      state!.flagCount += cell.flagged ? 1 : -1;
      publishState();
      return true;
    }
    if (cell.flagged) return true;

    if (state!.phase === "fresh") {
      placeMines(hit.c, hit.r);
      state!.phase = "playing";
      state!.startedAt = performance.now();
    }
    reveal(hit.c, hit.r);
    if (state!.phase !== "lost" && checkWin()) {
      state!.phase = "won";
      state!.endedAt = performance.now();
      for (const m of state!.cells)
        if (m.mine && !m.flagged) {
          m.flagged = true;
          state!.flagCount++;
        }
    }
    publishState();
    return true;
  }

  const NUMBER_COLORS_LIGHT = [
    null,
    "rgb(31, 95, 191)",
    "rgb(47, 138, 58)",
    "rgb(201, 48, 48)",
    "rgb(91, 42, 140)",
    "rgb(138, 58, 31)",
    "rgb(42, 140, 140)",
    "rgb(20, 30, 50)",
    "rgb(80, 80, 90)",
  ];
  const NUMBER_COLORS_DARK = [
    null,
    "rgb(122, 180, 255)",
    "rgb(111, 208, 120)",
    "rgb(255, 133, 133)",
    "rgb(195, 155, 255)",
    "rgb(255, 174, 124)",
    "rgb(123, 228, 228)",
    "rgb(225, 235, 250)",
    "rgb(170, 180, 200)",
  ];

  function elapsedSec() {
    if (!state!.startedAt) return 0;
    const end = state!.endedAt || performance.now();
    return Math.min(999, Math.floor((end - state!.startedAt) / 1000));
  }

  function drawGlyph(
    primitives: CanvasPrimitive[],
    cx: number,
    cy: number,
    text: string,
    color: string | null,
    sizePx: number,
    bold: boolean,
  ) {
    const value = color ? parseColor(color) : colorPaint(rgbColor(0, 0, 0));
    primitives.push({
      type: "text",
      at: [cx, cy],
      text,
      color: value,
      size: sizePx,
      family: "display",
      weight: bold ? "bold" : "normal",
      align: "center",
      baseline: "middle",
    });
  }

  function drawPixelBomb(
    primitives: CanvasPrimitive[],
    cx: number,
    cy: number,
    size: number,
    color: string,
  ) {
    const s = size / 24;
    const x0 = cx - size / 2;
    const y0 = cy - size / 2;
    const px = (x: number, y: number, w: number, h: number) =>
      primitives.push({
        type: "rectangle",
        origin: [x0 + x * s, y0 + y * s],
        size: [w * s, h * s],
        fill: parseColor(color),
      });
    px(8, 8, 8, 2);
    px(8, 18, 8, 2);
    px(6, 10, 2, 8);
    px(16, 10, 2, 8);
    px(8, 10, 8, 8);
    px(13, 6, 2, 2);
    px(14, 4, 2, 2);
    px(16, 2, 2, 2);
    px(18, 0, 2, 2);
  }

  function drawPixelFlag(
    primitives: CanvasPrimitive[],
    cx: number,
    cy: number,
    size: number,
    color: string,
  ) {
    const s = size / 24;
    const x0 = cx - size / 2;
    const y0 = cy - size / 2;
    const px = (x: number, y: number, w: number, h: number) =>
      primitives.push({
        type: "rectangle",
        origin: [x0 + x * s, y0 + y * s],
        size: [w * s, h * s],
        fill: parseColor(color),
      });
    px(4, 2, 2, 20);
    px(4, 4, 16, 2);
    px(16, 6, 2, 2);
    px(14, 8, 2, 2);
    px(16, 10, 2, 2);
    px(4, 12, 16, 2);
  }

  function render() {
    if (!state) return;
    const W = host.getWidth();
    const H = host.getHeight();
    const dark = host.isDark();
    const numberColors = dark ? NUMBER_COLORS_DARK : NUMBER_COLORS_LIGHT;
    const unrevealedFill = dark ? rgbColor(120, 180, 255, 0.1) : rgbColor(50, 95, 175, 0.07);
    const unrevealedStroke = dark ? rgbColor(120, 180, 255, 0.22) : rgbColor(50, 95, 175, 0.18);
    const revealedFill = dark ? rgbColor(120, 180, 255, 0.03) : rgbColor(50, 95, 175, 0.025);
    const flagColor = dark ? "rgba(255, 133, 133, 0.95)" : "rgba(201, 48, 48, 0.9)";
    const mineHitFill = "rgba(201, 48, 48, 0.85)";
    const textColor = dark ? "rgba(200, 225, 255, 0.95)" : "rgba(40, 60, 120, 0.9)";
    const panelBg = dark ? rgbColor(20, 30, 50, 0.85) : rgbColor(242, 246, 250, 0.9);
    const panelBorder = dark ? rgbColor(140, 195, 255, 0.6) : rgbColor(40, 70, 140, 0.55);
    const primitives: CanvasPrimitive[] = [];

    for (let r = 0; r < state!.rows; r++) {
      for (let c = 0; c < state!.cols; c++) {
        const cell = state!.cells[idx(c, r)];
        if (cell.wall) continue;
        const x = c * GCELL;
        const y = r * GCELL;

        if (cell.revealed) {
          if (cell.mine) {
            primitives.push({
              type: "rectangle",
              origin: [x, y],
              size: [GCELL, GCELL],
              fill:
                idx(c, r) === state!.losingIdx
                  ? parseColor(mineHitFill)
                  : colorPaint(unrevealedFill),
            });
            drawPixelBomb(primitives, x + GCELL / 2, y + GCELL / 2, 22, textColor);
          } else {
            primitives.push({
              type: "rectangle",
              origin: [x, y],
              size: [GCELL, GCELL],
              fill: colorPaint(revealedFill),
            });
            if (cell.n > 0) {
              drawGlyph(
                primitives,
                x + GCELL / 2,
                y + GCELL / 2,
                String(cell.n),
                numberColors[cell.n],
                22,
                true,
              );
            }
          }
        } else {
          primitives.push({
            type: "rectangle",
            origin: [x, y],
            size: [GCELL, GCELL],
            fill: colorPaint(unrevealedFill),
          });
          primitives.push({
            type: "rectangle",
            origin: [x, y],
            size: [GCELL - 1, GCELL - 1],
            fill: colorPaint(rgbColor(0, 0, 0, 0)),
            stroke: colorPaint(unrevealedStroke),
          });
          if (cell.flagged) {
            drawPixelFlag(primitives, x + GCELL / 2, y + GCELL / 2, 22, flagColor);
          }
        }
      }
    }

    const sec = elapsedSec();
    // HUD: wallpaper mode only — windowed mode uses yore-statusbar. The
    // statusbar gets a periodic tick via publishState() in the loop so
    // the timer keeps advancing while the windowed game is open.
    if (!host.isWindowed) {
      const remaining = state!.totalMines - state!.flagCount;
      const hud = `MINES · ${String(remaining).padStart(3, "0")}  TIME ${String(sec).padStart(3, "0")}  R restart · ESC quit`;
      const padX = 12;
      const w = host.surface.measureText(hud, 20, "display") + padX * 2;
      primitives.push({
        type: "rectangle",
        origin: [20, 20],
        size: [w, 36],
        fill: colorPaint(panelBg),
        stroke: colorPaint(panelBorder),
      });
      primitives.push({
        type: "text",
        at: [20 + padX, 38],
        text: hud,
        color: parseColor(textColor),
        size: 20,
        family: "display",
        align: "left",
        baseline: "middle",
      });
    } else if (sec !== lastPublishedSec) {
      // Timer ticked while playing — push to the statusbar.
      publishState();
    }

    if (state!.phase === "won" || state!.phase === "lost") {
      primitives.push({
        type: "rectangle",
        origin: [0, 0],
        size: [W, H],
        fill: colorPaint(dark ? rgbColor(0, 0, 0, 0.55) : rgbColor(255, 255, 255, 0.55)),
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 - 30],
        text: state!.phase === "won" ? "CLEARED!" : "BOOM",
        color: parseColor(textColor),
        size: 64,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 16],
        text: `Time: ${sec}s`,
        color: parseColor(textColor),
        size: 24,
        family: "display",
        align: "center",
      });
      primitives.push({
        type: "text",
        at: [W / 2, H / 2 + 56],
        text: "Click anywhere · R · ESC",
        color: parseColor(textColor),
        size: 20,
        family: "display",
        align: "center",
      });
    }
    host.surface.scene(primitives, W, H);
  }

  function loop() {
    if (destroyed) return;
    render();
    rafId = requestAnimationFrame(loop);
  }

  host.registerKeyHandler("mines", (k: KeySample) => {
    if (!state) return false;
    if (k.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if ((k.key === "r" || k.key === "R") && !k.inText) {
      resetGame();
      publishState();
      return true;
    }
    return false;
  });
  // The wallpaper host wires click/contextmenu at document capture-phase so it
  // preempts the desktop context menu before its bubble-phase handler kicks in;
  // consume() (preventDefault + stopPropagation) when we handled the cell. In
  // windowed mode the canvas is the target so the desktop menu never fires.
  host.addPointer({
    onClick(e) {
      if (e.button !== 0) return;
      if (handleClick(e, false)) e.consume();
    },
    onContextMenu(e) {
      if (handleClick(e, true)) e.consume();
    },
  });
  host.onResize(() => {
    if (!destroyed) {
      resetGame();
      publishState();
    }
  });

  resetGame();
  publishState();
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
      publishState();
    },
  };
}
