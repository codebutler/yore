// Tetris. 10x20 well, 7-bag randomizer, soft/hard drop, hold piece,
// ghost piece, next-piece preview. Score follows the original BPS
// scoring (40/100/300/1200 per 1/2/3/4 lines, × level).
//
// Host wiring is the windowed-host flavour only — no wallpaper twin.
// All input scoped via the yore-window's onKey so unfocused
// windows don't steal the keys.

import * as music from "./audio.ts";
import type { ToyHost, CreateGameOpts } from "../../sdk/lib/toy-shell/internal/types.ts";
import type { KeySample } from "../../sdk/platform/input.ts";
import { rgbColor, type CanvasPrimitive } from "../../sdk/gui/toolkit.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

const COLS = 10;
const ROWS = 20;
const PLAYFIELD_W = 220; // 22px cells × 10
const PLAYFIELD_H = 440; // 22px cells × 20
const PANEL_W = 140;
const PANEL_GAP = 10;
const DESIGN_W = PLAYFIELD_W + PANEL_GAP + PANEL_W; // 370
const DESIGN_H = PLAYFIELD_H; // 440
const CELL = 22;

const LOCK_DELAY_MS = 500;
const MOVE_RESET_LIMIT = 15; // SRS-ish: limit moves that refresh lock delay

// Piece shapes — each is { color, rots: [4 rotations of 4 cells each as [x,y]] }.
// Origin is the top-left of each piece's bounding box.
const PIECES = {
  I: {
    id: 1,
    color: "#22d3ee",
    rots: [
      [
        [0, 1],
        [1, 1],
        [2, 1],
        [3, 1],
      ],
      [
        [2, 0],
        [2, 1],
        [2, 2],
        [2, 3],
      ],
      [
        [0, 2],
        [1, 2],
        [2, 2],
        [3, 2],
      ],
      [
        [1, 0],
        [1, 1],
        [1, 2],
        [1, 3],
      ],
    ],
  },
  O: {
    id: 2,
    color: "#fde047",
    rots: [
      [
        [1, 0],
        [2, 0],
        [1, 1],
        [2, 1],
      ],
      [
        [1, 0],
        [2, 0],
        [1, 1],
        [2, 1],
      ],
      [
        [1, 0],
        [2, 0],
        [1, 1],
        [2, 1],
      ],
      [
        [1, 0],
        [2, 0],
        [1, 1],
        [2, 1],
      ],
    ],
  },
  T: {
    id: 3,
    color: "#c084fc",
    rots: [
      [
        [1, 0],
        [0, 1],
        [1, 1],
        [2, 1],
      ],
      [
        [1, 0],
        [1, 1],
        [2, 1],
        [1, 2],
      ],
      [
        [0, 1],
        [1, 1],
        [2, 1],
        [1, 2],
      ],
      [
        [1, 0],
        [0, 1],
        [1, 1],
        [1, 2],
      ],
    ],
  },
  S: {
    id: 4,
    color: "#4ade80",
    rots: [
      [
        [1, 0],
        [2, 0],
        [0, 1],
        [1, 1],
      ],
      [
        [1, 0],
        [1, 1],
        [2, 1],
        [2, 2],
      ],
      [
        [1, 1],
        [2, 1],
        [0, 2],
        [1, 2],
      ],
      [
        [0, 0],
        [0, 1],
        [1, 1],
        [1, 2],
      ],
    ],
  },
  Z: {
    id: 5,
    color: "#f87171",
    rots: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [2, 1],
      ],
      [
        [2, 0],
        [1, 1],
        [2, 1],
        [1, 2],
      ],
      [
        [0, 1],
        [1, 1],
        [1, 2],
        [2, 2],
      ],
      [
        [1, 0],
        [0, 1],
        [1, 1],
        [0, 2],
      ],
    ],
  },
  J: {
    id: 6,
    color: "#60a5fa",
    rots: [
      [
        [0, 0],
        [0, 1],
        [1, 1],
        [2, 1],
      ],
      [
        [1, 0],
        [2, 0],
        [1, 1],
        [1, 2],
      ],
      [
        [0, 1],
        [1, 1],
        [2, 1],
        [2, 2],
      ],
      [
        [1, 0],
        [1, 1],
        [0, 2],
        [1, 2],
      ],
    ],
  },
  L: {
    id: 7,
    color: "#fb923c",
    rots: [
      [
        [2, 0],
        [0, 1],
        [1, 1],
        [2, 1],
      ],
      [
        [1, 0],
        [1, 1],
        [1, 2],
        [2, 2],
      ],
      [
        [0, 1],
        [1, 1],
        [2, 1],
        [0, 2],
      ],
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [1, 2],
      ],
    ],
  },
};
type PieceName = keyof typeof PIECES;
const PIECE_NAMES = Object.keys(PIECES) as PieceName[];
const COLORS_BY_ID: Record<number, string> = {};
for (const name of PIECE_NAMES) COLORS_BY_ID[PIECES[name].id] = PIECES[name].color;

// Wall-kick offsets to try after a rotation (simple, not full SRS tables).
const KICKS = [
  [0, 0],
  [-1, 0],
  [1, 0],
  [-2, 0],
  [2, 0],
  [0, -1],
];

const LINE_SCORES = [0, 40, 100, 300, 1200];

function shuffleBag() {
  const bag = PIECE_NAMES.slice();
  for (let i = bag.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  return bag;
}

function dropIntervalMs(level: number) {
  return Math.max(50, 800 - (level - 1) * 60);
}

export function createGame(host: ToyHost, opts: CreateGameOpts = {}) {
  const onState = opts.onState || null;
  let board = new Uint8Array(COLS * ROWS);
  let bag: PieceName[] = [];
  let queue: PieceName[] = []; // upcoming piece names, refilled from bag
  let current: { name: PieceName; rot: number; x: number; y: number } | null = null; // { name, rot, x, y }
  let hold: PieceName | null = null; // name | null
  let holdLocked = false;
  let score = 0;
  let lines = 0;
  let level = 1;
  let phase = "play"; // 'play' | 'paused' | 'gameover'
  let fallAccumMs = 0;
  let lockTimerMs = 0;
  let lockResets = 0;
  let lastT = 0;
  let rafId: number | null = null;
  let destroyed = false;

  function publishState() {
    if (!onState) return;
    onState({ score, lines, level, phase });
  }

  function ensureQueue() {
    while (queue.length < 5) {
      if (bag.length === 0) bag = shuffleBag();
      const next = bag.shift();
      if (next) queue.push(next);
    }
  }

  function cellsFor(name: PieceName, rot: number) {
    return PIECES[name].rots[rot & 3];
  }

  function collides(name: PieceName, rot: number, x: number, y: number) {
    const cells = cellsFor(name, rot);
    for (const [cx, cy] of cells) {
      const bx = x + cx;
      const by = y + cy;
      if (bx < 0 || bx >= COLS || by >= ROWS) return true;
      if (by < 0) continue;
      if (board[by * COLS + bx]) return true;
    }
    return false;
  }

  function spawn(name: PieceName) {
    const startX = name === "O" ? 4 : 3;
    const piece = { name, rot: 0, x: startX, y: -1 };
    if (collides(piece.name, piece.rot, piece.x, piece.y)) {
      current = piece;
      phase = "gameover";
      publishState();
      return;
    }
    current = piece;
    fallAccumMs = 0;
    lockTimerMs = 0;
    lockResets = 0;
    holdLocked = false;
  }

  function nextPiece() {
    ensureQueue();
    const name = queue.shift();
    if (name) spawn(name);
  }

  function reset() {
    board = new Uint8Array(COLS * ROWS);
    bag = [];
    queue = [];
    hold = null;
    score = 0;
    lines = 0;
    level = 1;
    phase = "play";
    nextPiece();
    publishState();
  }

  function lockPiece() {
    const cur = current!;
    const cells = cellsFor(cur.name, cur.rot);
    const id = PIECES[cur.name].id;
    for (const [cx, cy] of cells) {
      const bx = cur.x + cx;
      const by = cur.y + cy;
      if (by < 0) {
        phase = "gameover";
        publishState();
        return;
      }
      board[by * COLS + bx] = id;
    }
    clearLines();
    if (phase !== "gameover") nextPiece();
  }

  function clearLines() {
    let cleared = 0;
    for (let y = ROWS - 1; y >= 0; y--) {
      let full = true;
      for (let x = 0; x < COLS; x++) {
        if (!board[y * COLS + x]) {
          full = false;
          break;
        }
      }
      if (full) {
        // Shift rows above down by 1.
        for (let yy = y; yy > 0; yy--) {
          for (let x = 0; x < COLS; x++) {
            board[yy * COLS + x] = board[(yy - 1) * COLS + x];
          }
        }
        for (let x = 0; x < COLS; x++) board[x] = 0;
        cleared++;
        y++; // re-check this row index
      }
    }
    if (cleared > 0) {
      score += LINE_SCORES[cleared] * level;
      lines += cleared;
      level = Math.floor(lines / 10) + 1;
      publishState();
    }
  }

  function ghostY() {
    const cur = current!;
    let y = cur.y;
    while (!collides(cur.name, cur.rot, cur.x, y + 1)) y++;
    return y;
  }

  function tryMove(dx: number, dy: number) {
    const cur = current!;
    if (collides(cur.name, cur.rot, cur.x + dx, cur.y + dy)) return false;
    cur.x += dx;
    cur.y += dy;
    // Move-reset: if we're sitting on top of something, sliding refreshes
    // the lock timer (bounded so you can't stall forever).
    if (dy === 0 && isResting() && lockResets < MOVE_RESET_LIMIT) {
      lockTimerMs = 0;
      lockResets++;
    }
    return true;
  }

  function tryRotate(dir: number) {
    const cur = current!;
    const newRot = (cur.rot + (dir > 0 ? 1 : 3)) & 3;
    for (const [kx, ky] of KICKS) {
      if (!collides(cur.name, newRot, cur.x + kx, cur.y + ky)) {
        cur.rot = newRot;
        cur.x += kx;
        cur.y += ky;
        if (isResting() && lockResets < MOVE_RESET_LIMIT) {
          lockTimerMs = 0;
          lockResets++;
        }
        return true;
      }
    }
    return false;
  }

  function hardDrop() {
    const cur = current!;
    let dropped = 0;
    while (!collides(cur.name, cur.rot, cur.x, cur.y + 1)) {
      cur.y++;
      dropped++;
    }
    score += dropped * 2;
    publishState();
    lockPiece();
  }

  function softDrop() {
    const cur = current!;
    if (!collides(cur.name, cur.rot, cur.x, cur.y + 1)) {
      cur.y++;
      score += 1;
      publishState();
      fallAccumMs = 0;
    }
  }

  function isResting() {
    const cur = current!;
    return collides(cur.name, cur.rot, cur.x, cur.y + 1);
  }

  function doHold() {
    if (holdLocked) return;
    const stash = current!.name;
    if (hold) {
      const incoming = hold;
      hold = stash;
      spawn(incoming);
    } else {
      hold = stash;
      nextPiece();
    }
    holdLocked = true;
  }

  function tick(dtMs: number) {
    if (phase !== "play") return;
    if (isResting()) {
      lockTimerMs += dtMs;
      if (lockTimerMs >= LOCK_DELAY_MS) {
        lockPiece();
        return;
      }
    } else {
      lockTimerMs = 0;
      lockResets = 0;
      fallAccumMs += dtMs;
      const interval = dropIntervalMs(level);
      const cur = current!;
      while (fallAccumMs >= interval) {
        fallAccumMs -= interval;
        if (!collides(cur.name, cur.rot, cur.x, cur.y + 1)) {
          cur.y++;
        } else {
          break;
        }
      }
    }
  }

  // ── Rendering ─────────────────────────────────────────────────────────
  function layout() {
    const W = host.getWidth();
    const H = host.getHeight();
    const scale = Math.min(W / DESIGN_W, H / DESIGN_H);
    const drawW = DESIGN_W * scale;
    const drawH = DESIGN_H * scale;
    const offX = (W - drawW) / 2;
    const offY = (H - drawH) / 2;
    return { W, H, scale, offX, offY };
  }

  function drawBlock(
    primitives: CanvasPrimitive[],
    color: string,
    px: number,
    py: number,
    size: number,
    alpha = 1,
  ) {
    const n = Number.parseInt(color.slice(1), 16);
    const fill = rgbColor((n >> 16) & 255, (n >> 8) & 255, n & 255, alpha);
    primitives.push({
      type: "rectangle",
      origin: [px, py],
      size: [size, size],
      fill: colorPaint(fill),
    });
    // Inset highlight + shadow for a chunky 3d feel.
    primitives.push({
      type: "rectangle",
      origin: [px, py],
      size: [size, Math.max(1, size * 0.18)],
      fill: colorPaint(rgbColor(255, 255, 255, 0.28 * alpha)),
    });
    primitives.push({
      type: "rectangle",
      origin: [px, py],
      size: [Math.max(1, size * 0.18), size],
      fill: colorPaint(rgbColor(255, 255, 255, 0.28 * alpha)),
    });
    primitives.push({
      type: "rectangle",
      origin: [px, py + size - Math.max(1, size * 0.18)],
      size: [size, Math.max(1, size * 0.18)],
      fill: colorPaint(rgbColor(0, 0, 0, 0.28 * alpha)),
    });
    primitives.push({
      type: "rectangle",
      origin: [px + size - Math.max(1, size * 0.18), py],
      size: [Math.max(1, size * 0.18), size],
      fill: colorPaint(rgbColor(0, 0, 0, 0.28 * alpha)),
    });
  }

  function drawGhostBlock(
    primitives: CanvasPrimitive[],
    color: string,
    px: number,
    py: number,
    size: number,
  ) {
    const n = Number.parseInt(color.slice(1), 16);
    const fill = rgbColor((n >> 16) & 255, (n >> 8) & 255, n & 255, 0.22);
    const stroke = rgbColor((n >> 16) & 255, (n >> 8) & 255, n & 255, 0.9);
    primitives.push({
      type: "rectangle",
      origin: [px, py],
      size: [size, size],
      fill: colorPaint(fill),
    });
    primitives.push({
      type: "path",
      commands: [
        { type: "move", to: [px + 1, py + 1] },
        { type: "line", to: [px + size - 1, py + 1] },
        { type: "line", to: [px + size - 1, py + size - 1] },
        { type: "line", to: [px + 1, py + size - 1] },
        { type: "close" },
      ],
      stroke: colorPaint(stroke),
      strokeWidth: 1.5,
    });
  }

  function drawPiecePreview(
    primitives: CanvasPrimitive[],
    name: PieceName,
    originX: number,
    originY: number,
    boxW: number,
    boxH: number,
    alpha = 1,
  ) {
    // Compute the piece's tight bounding box from rotation 0 so we can
    // center it in the preview box regardless of which rotation table
    // entry has the cells.
    const cells = cellsFor(name, 0);
    let minX = 4,
      maxX = -1,
      minY = 4,
      maxY = -1;
    for (const [cx, cy] of cells) {
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
    }
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    const cell = Math.min(boxW / 4.5, boxH / 4.5);
    const px = originX + (boxW - w * cell) / 2 - minX * cell;
    const py = originY + (boxH - h * cell) / 2 - minY * cell;
    const color = PIECES[name].color;
    for (const [cx, cy] of cells) {
      drawBlock(primitives, color, px + cx * cell, py + cy * cell, cell, alpha);
    }
  }

  function render() {
    const { W, H, scale, offX, offY } = layout();
    // Palette mirrors tokens.css (--c-fg / --c-accent / --bg-window) so
    // Tetris reads as part of the same theme as the rest of the desktop.
    const dark = host.isDark();
    const color = (value: string, opacity = 1) => {
      const n = Number.parseInt(value.slice(1), 16);
      return colorPaint(rgbColor((n >> 16) & 255, (n >> 8) & 255, n & 255, opacity));
    };
    const primitives: CanvasPrimitive[] = [
      {
        type: "rectangle",
        origin: [0, 0],
        size: [W, H],
        fill: color(dark ? "#0b1220" : "#f2f6fa"),
      },
      {
        type: "rectangle",
        origin: [offX, offY],
        size: [PLAYFIELD_W * scale, PLAYFIELD_H * scale],
        fill: color(dark ? "#020617" : "#e1e8f1"),
      },
    ];

    const gridColor = color(dark ? "#94a3b8" : "#283c78", 0.1);
    for (let x = 1; x < COLS; x++) {
      primitives.push({
        type: "line",
        from: [offX + x * CELL * scale, offY],
        to: [offX + x * CELL * scale, offY + PLAYFIELD_H * scale],
        color: gridColor,
        width: 1,
      });
    }
    for (let y = 1; y < ROWS; y++) {
      primitives.push({
        type: "line",
        from: [offX, offY + y * CELL * scale],
        to: [offX + PLAYFIELD_W * scale, offY + y * CELL * scale],
        color: gridColor,
        width: 1,
      });
    }

    // Locked blocks.
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const id = board[y * COLS + x];
        if (id)
          drawBlock(
            primitives,
            COLORS_BY_ID[id],
            offX + x * CELL * scale,
            offY + y * CELL * scale,
            CELL * scale,
          );
      }
    }

    // Ghost piece + current piece.
    if (current && phase !== "gameover") {
      const color = PIECES[current.name].color;
      const gy = ghostY();
      const cells = cellsFor(current.name, current.rot);
      for (const [cx, cy] of cells) {
        const bx = current.x + cx;
        const by = gy + cy;
        if (by >= 0)
          drawGhostBlock(
            primitives,
            color,
            offX + bx * CELL * scale,
            offY + by * CELL * scale,
            CELL * scale,
          );
      }
      for (const [cx, cy] of cells) {
        const bx = current.x + cx;
        const by = current.y + cy;
        if (by >= 0)
          drawBlock(
            primitives,
            color,
            offX + bx * CELL * scale,
            offY + by * CELL * scale,
            CELL * scale,
          );
      }
    }

    primitives.push({
      type: "rectangle",
      origin: [offX - 0.75, offY - 0.75],
      size: [PLAYFIELD_W * scale, PLAYFIELD_H * scale],
      fill: color(dark ? "#020617" : "#e1e8f1", 0),
      stroke: color(dark ? "#94a3b8" : "#283c78", 0.35),
      strokeWidth: 1.5,
    });

    // ── Side panel ──
    const panelX = PLAYFIELD_W + PANEL_GAP;
    const previewBoxH = 80;
    const labelGap = 18;

    function drawPanelSection(yTop: number, label: string, drawInside: (innerY: number) => void) {
      primitives.push({
        type: "rectangle",
        origin: [offX + panelX * scale, offY + yTop * scale],
        size: [PANEL_W * scale, (previewBoxH + labelGap) * scale],
        fill: color(dark ? "#0f172a" : "#ffffff", 0.85),
      });
      primitives.push({
        type: "rectangle",
        origin: [offX + panelX * scale + (scale - 1) / 2, offY + yTop * scale + (scale - 1) / 2],
        size: [(PANEL_W - 1) * scale, (previewBoxH + labelGap - 1) * scale],
        fill: color(dark ? "#0f172a" : "#ffffff", 0),
        stroke: color(dark ? "#94a3b8" : "#283c78", 0.35),
      });
      primitives.push({
        type: "text",
        at: [offX + (panelX + 8) * scale, offY + (yTop + 4) * scale],
        text: label,
        color: color(dark ? "#e2e8f0" : "#1e3a5f", 0.65),
        size: 12 * scale,
        family: "display",
        baseline: "top",
      });
      drawInside(yTop + labelGap);
    }

    drawPanelSection(0, "NEXT", (innerY: number) => {
      ensureQueue();
      const nextName = queue[0];
      if (nextName)
        drawPiecePreview(
          primitives,
          nextName,
          offX + panelX * scale,
          offY + innerY * scale,
          PANEL_W * scale,
          previewBoxH * scale,
        );
    });

    drawPanelSection(previewBoxH + labelGap + 8, "HOLD", (innerY: number) => {
      if (hold) {
        const a = holdLocked ? 0.4 : 1;
        drawPiecePreview(
          primitives,
          hold,
          offX + panelX * scale,
          offY + innerY * scale,
          PANEL_W * scale,
          previewBoxH * scale,
          a,
        );
      }
    });

    // SCORE / LINES / LEVEL used to live here as a third panel section.
    // They now ride in the surrounding yore-statusbar so the side panel
    // only carries piece previews — which are play-area data, not chrome.

    if (phase === "paused" || phase === "gameover") {
      const cx = offX + (PLAYFIELD_W * scale) / 2;
      const cy = offY + (PLAYFIELD_H * scale) / 2;
      const text = color(dark ? "#e2e8f0" : "#1e3a5f");
      primitives.push({
        type: "rectangle",
        origin: [offX, offY],
        size: [PLAYFIELD_W * scale, PLAYFIELD_H * scale],
        fill: color(dark ? "#020617" : "#ffffff", 0.65),
      });
      if (phase === "paused") {
        primitives.push({
          type: "text",
          at: [cx, cy - 10 * scale],
          text: "PAUSED",
          color: text,
          size: 40 * scale,
          family: "display",
          align: "center",
          baseline: "middle",
        });
        primitives.push({
          type: "text",
          at: [cx, cy + 18 * scale],
          text: "Press P to resume",
          color: text,
          size: 16 * scale,
          family: "display",
          align: "center",
          baseline: "middle",
        });
      } else {
        primitives.push({
          type: "text",
          at: [cx, cy - 14 * scale],
          text: "GAME OVER",
          color: text,
          size: 40 * scale,
          family: "display",
          align: "center",
          baseline: "middle",
        });
        primitives.push({
          type: "text",
          at: [cx, cy + 14 * scale],
          text: "Score: " + score,
          color: text,
          size: 18 * scale,
          family: "display",
          align: "center",
          baseline: "middle",
        });
        primitives.push({
          type: "text",
          at: [cx, cy + 38 * scale],
          text: "Press R to restart",
          color: text,
          size: 14 * scale,
          family: "display",
          align: "center",
          baseline: "middle",
        });
      }
    }
    host.surface.scene(primitives, W, H);
  }

  // ── Input ────────────────────────────────────────────────────────────
  function onKey(k: KeySample) {
    if (k.kind !== "down") return false;
    if (k.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if (k.key === "r" || k.key === "R") {
      reset();
      return true;
    }
    if (k.key === "m" || k.key === "M") {
      music.toggle();
      return true;
    }
    if (k.key === "p" || k.key === "P") {
      if (phase === "play") phase = "paused";
      else if (phase === "paused") phase = "play";
      publishState();
      return true;
    }
    if (phase !== "play") return false;
    if (k.key === "ArrowLeft") {
      tryMove(-1, 0);
      return true;
    }
    if (k.key === "ArrowRight") {
      tryMove(1, 0);
      return true;
    }
    if (k.key === "ArrowDown") {
      softDrop();
      return true;
    }
    if (k.key === "ArrowUp" || k.key === "x" || k.key === "X") {
      tryRotate(1);
      return true;
    }
    if (k.key === "z" || k.key === "Z" || k.key === "Control") {
      tryRotate(-1);
      return true;
    }
    if (k.key === " ") {
      hardDrop();
      return true;
    }
    if (k.key === "Shift" || k.key === "c" || k.key === "C") {
      doHold();
      return true;
    }
    return false;
  }

  function loop(now: number) {
    if (destroyed) return;
    const dtMs = Math.min(now - lastT, 100);
    lastT = now;
    tick(dtMs);
    render();
    rafId = requestAnimationFrame(loop);
  }

  reset();
  host.onResize(() => {
    /* layout is recomputed every render */
  });
  host.registerKeyHandler("tetris", onKey);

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
      music.dispose();
    },
    restart() {
      reset();
    },
    togglePause() {
      if (phase === "gameover") {
        reset();
        return;
      }
      if (phase === "play") phase = "paused";
      else if (phase === "paused") phase = "play";
      publishState();
    },
  };
}
