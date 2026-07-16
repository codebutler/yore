// Tetris. 10x20 well, 7-bag randomizer, soft/hard drop, hold piece,
// ghost piece, next-piece preview. Score follows the original BPS
// scoring (40/100/300/1200 per 1/2/3/4 lines, × level).
//
// Host wiring is the windowed-host flavour only — no wallpaper twin.
// All input scoped via the cb-window's setKeyHandler so unfocused
// windows don't steal the keys.

import * as music from "./audio.ts";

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

export function createGame(
  host: {
    getWidth: () => any;
    getHeight: () => any;
    ctx: any;
    isDark: () => any;
    requestQuit: () => void;
    onResize: (arg0: () => void) => void;
    registerKeyHandler: (arg0: string, arg1: (e: any) => boolean) => void;
  },
  opts: { onState?: (s: any) => void } = {},
) {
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

  function collides(name: any, rot: number, x: number, y: number) {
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
    ctx: {
      globalAlpha: number;
      fillStyle: string;
      fillRect: (arg0: number, arg1: number, arg2: number, arg3: number) => void;
    },
    color: any,
    px: number,
    py: number,
    size: number,
    alpha = 1,
  ) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fillRect(px, py, size, size);
    // Inset highlight + shadow for a chunky 3d feel.
    ctx.fillStyle = "rgba(255,255,255,0.28)";
    ctx.fillRect(px, py, size, Math.max(1, size * 0.18));
    ctx.fillRect(px, py, Math.max(1, size * 0.18), size);
    ctx.fillStyle = "rgba(0,0,0,0.28)";
    ctx.fillRect(px, py + size - Math.max(1, size * 0.18), size, Math.max(1, size * 0.18));
    ctx.fillRect(px + size - Math.max(1, size * 0.18), py, Math.max(1, size * 0.18), size);
    ctx.globalAlpha = 1;
  }

  function drawGhostBlock(
    ctx: {
      globalAlpha: number;
      fillStyle: any;
      fillRect: (arg0: any, arg1: any, arg2: any, arg3: any) => void;
      strokeStyle: any;
      lineWidth: number;
      strokeRect: (arg0: any, arg1: any, arg2: number, arg3: number) => void;
    },
    color: any,
    px: number,
    py: number,
    size: number,
  ) {
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = color;
    ctx.fillRect(px, py, size, size);
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(px + 1, py + 1, size - 2, size - 2);
    ctx.globalAlpha = 1;
  }

  function drawPiecePreview(
    ctx: any,
    name: PieceName,
    originX: number,
    originY: number,
    boxW: number,
    boxH: number,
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
      drawBlock(ctx, color, px + cx * cell, py + cy * cell, cell);
    }
  }

  function render() {
    const ctx = host.ctx;
    const { W, H, scale, offX, offY } = layout();
    // Palette mirrors tokens.css (--c-fg / --c-accent / --bg-window) so
    // Tetris reads as part of the same theme as the rest of the desktop.
    const dark = host.isDark();
    const bg = dark ? "#0b1220" : "#f2f6fa";
    const wellBg = dark ? "#020617" : "#e1e8f1";
    const grid = dark ? "rgba(148,163,184,0.10)" : "rgba(40,60,120,0.10)";
    const text = dark ? "#e2e8f0" : "#1e3a5f";
    const muted = dark ? "rgba(226,232,240,0.65)" : "rgba(40,60,120,0.55)";
    const panelBg = dark ? "rgba(15,23,42,0.85)" : "rgba(255,255,255,0.85)";
    const panelBorder = dark ? "rgba(148,163,184,0.35)" : "rgba(40,60,120,0.30)";

    // Window background (letterbox area).
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(offX, offY);
    ctx.scale(scale, scale);

    // Playfield well.
    ctx.fillStyle = wellBg;
    ctx.fillRect(0, 0, PLAYFIELD_W, PLAYFIELD_H);

    // Grid lines.
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1 / scale;
    for (let x = 1; x < COLS; x++) {
      ctx.beginPath();
      ctx.moveTo(x * CELL, 0);
      ctx.lineTo(x * CELL, PLAYFIELD_H);
      ctx.stroke();
    }
    for (let y = 1; y < ROWS; y++) {
      ctx.beginPath();
      ctx.moveTo(0, y * CELL);
      ctx.lineTo(PLAYFIELD_W, y * CELL);
      ctx.stroke();
    }

    // Locked blocks.
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const id = board[y * COLS + x];
        if (id) drawBlock(ctx, COLORS_BY_ID[id], x * CELL, y * CELL, CELL);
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
        if (by >= 0) drawGhostBlock(ctx, color, bx * CELL, by * CELL, CELL);
      }
      for (const [cx, cy] of cells) {
        const bx = current.x + cx;
        const by = current.y + cy;
        if (by >= 0) drawBlock(ctx, color, bx * CELL, by * CELL, CELL);
      }
    }

    // Well border.
    ctx.strokeStyle = panelBorder;
    ctx.lineWidth = 1.5 / scale;
    ctx.strokeRect(0, 0, PLAYFIELD_W, PLAYFIELD_H);

    // ── Side panel ──
    const panelX = PLAYFIELD_W + PANEL_GAP;
    const previewBoxH = 80;
    const labelGap = 18;

    function drawPanelSection(
      yTop: number,
      label: string,
      drawInside: { (innerY: any): void; (innerY: any): void; (arg0: any): void },
    ) {
      ctx.fillStyle = panelBg;
      ctx.fillRect(panelX, yTop, PANEL_W, previewBoxH + labelGap);
      ctx.strokeStyle = panelBorder;
      ctx.lineWidth = 1 / scale;
      ctx.strokeRect(panelX + 0.5, yTop + 0.5, PANEL_W - 1, previewBoxH + labelGap - 1);
      ctx.fillStyle = muted;
      ctx.font = `12px "VT323", monospace`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(label, panelX + 8, yTop + 4);
      drawInside(yTop + labelGap);
    }

    drawPanelSection(0, "NEXT", (innerY: any) => {
      ensureQueue();
      const nextName = queue[0];
      if (nextName) drawPiecePreview(ctx, nextName, panelX, innerY, PANEL_W, previewBoxH);
    });

    drawPanelSection(previewBoxH + labelGap + 8, "HOLD", (innerY: any) => {
      if (hold) {
        const a = holdLocked ? 0.4 : 1;
        ctx.globalAlpha = a;
        drawPiecePreview(ctx, hold, panelX, innerY, PANEL_W, previewBoxH);
        ctx.globalAlpha = 1;
      }
    });

    // SCORE / LINES / LEVEL used to live here as a third panel section.
    // They now ride in the surrounding cb-statusbar so the side panel
    // only carries piece previews — which are play-area data, not chrome.

    ctx.restore();

    // Overlays (in screen-space so text stays crisp). Scrim flips with
    // mode so the text underneath stays readable.
    if (phase === "paused" || phase === "gameover") {
      ctx.fillStyle = dark ? "rgba(2,6,23,0.65)" : "rgba(255,255,255,0.7)";
      ctx.fillRect(offX, offY, PLAYFIELD_W * scale, PLAYFIELD_H * scale);
      ctx.fillStyle = text;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `${Math.round(40 * scale)}px "VT323", monospace`;
      const cx = offX + (PLAYFIELD_W * scale) / 2;
      const cy = offY + (PLAYFIELD_H * scale) / 2;
      if (phase === "paused") {
        ctx.fillText("PAUSED", cx, cy - 10 * scale);
        ctx.font = `${Math.round(16 * scale)}px "VT323", monospace`;
        ctx.fillText("Press P to resume", cx, cy + 18 * scale);
      } else {
        ctx.fillText("GAME OVER", cx, cy - 14 * scale);
        ctx.font = `${Math.round(18 * scale)}px "VT323", monospace`;
        ctx.fillText("Score: " + score, cx, cy + 14 * scale);
        ctx.font = `${Math.round(14 * scale)}px "VT323", monospace`;
        ctx.fillText("Press R to restart", cx, cy + 38 * scale);
      }
    }
  }

  // ── Input ────────────────────────────────────────────────────────────
  function onKey(e: { type: string; key: string }) {
    if (e.type !== "keydown") return false;
    if (e.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if (e.key === "r" || e.key === "R") {
      reset();
      return true;
    }
    if (e.key === "m" || e.key === "M") {
      music.toggle();
      return true;
    }
    if (e.key === "p" || e.key === "P") {
      if (phase === "play") phase = "paused";
      else if (phase === "paused") phase = "play";
      publishState();
      return true;
    }
    if (phase !== "play") return false;
    if (e.key === "ArrowLeft") {
      tryMove(-1, 0);
      return true;
    }
    if (e.key === "ArrowRight") {
      tryMove(1, 0);
      return true;
    }
    if (e.key === "ArrowDown") {
      softDrop();
      return true;
    }
    if (e.key === "ArrowUp" || e.key === "x" || e.key === "X") {
      tryRotate(1);
      return true;
    }
    if (e.key === "z" || e.key === "Z" || e.key === "Control") {
      tryRotate(-1);
      return true;
    }
    if (e.key === " ") {
      hardDrop();
      return true;
    }
    if (e.key === "Shift" || e.key === "c" || e.key === "C") {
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
