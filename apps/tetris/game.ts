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
import type { TetrisFrame } from "./tetris-frame.ts";

const COLS = 10;
const ROWS = 20;

const LOCK_DELAY_MS = 500;
const MOVE_RESET_LIMIT = 15; // SRS-ish: limit moves that refresh lock delay

// Piece shapes — each is { id, rots: [4 rotations of 4 cells each as [x,y]] }; the
// id is the code the well holds, and picks the colour (tetris-frame.ts PIECE_COLORS).
// Origin is the top-left of each piece's bounding box.
const PIECES = {
  I: {
    id: 1,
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
  // The frame its painter worker (tetris-worker.ts) draws.
  function render() {
    const flat = (cells: readonly number[][]) => cells.flatMap(([x, y]) => [x, y]);
    const live = current && phase !== "gameover" ? current : null;
    ensureQueue();
    const nextName = queue[0];
    const frame: TetrisFrame = {
      width: host.getWidth(),
      height: host.getHeight(),
      dark: host.isDark(),
      windowed: host.isWindowed,
      cols: COLS,
      rows: ROWS,
      well: Array.from(board),
      piece: live ? PIECES[live.name].id : 0,
      pieceCells: live
        ? cellsFor(live.name, live.rot).flatMap(([cx, cy]) => [live.x + cx, live.y + cy])
        : [],
      ghostDrop: live ? ghostY() - live.y : 0,
      next: nextName ? PIECES[nextName].id : 0,
      nextCells: nextName ? flat(cellsFor(nextName, 0)) : [],
      hold: hold ? PIECES[hold].id : 0,
      holdCells: hold ? flat(cellsFor(hold, 0)) : [],
      holdLocked,
      phase,
      score,
    };
    host.paint(frame);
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
