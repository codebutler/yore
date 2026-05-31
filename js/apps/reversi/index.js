// Reversi (Othello). Classic 8x8 board. Human plays Black, AI plays White.
// Black moves first. The AI evaluates legal moves with a positional weight
// table (corners big-positive, X/C-squares negative, edges modest, interior
// neutral) plus a small bonus for flip count, then picks the highest score.
//
// Board representation: a flat Int8Array of length 64. 0 = empty, 1 = black,
// 2 = white. Index = row * 8 + col.

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { activateWindow } from "../../windows.js";
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";

// Body content styles, adopted into the window's shadow root by mountWindow
// (manifest `styles`) — the window is isolated. Inlined from the former
// js/apps/reversi/style.css; the file was deleted in the Phase 2 sweep.
const APP_CSS = `
.reversi-body {
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-sizing: border-box;
  font-family: 'VT323', monospace;
}

.reversi-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 6px;
  border: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.04);
  font-size: 18px;
  color: rgb(var(--c-fg) / 0.9);
}

.reversi-scores {
  display: flex;
  gap: 10px;
}

.reversi-score {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 44px;
}

.reversi-pip {
  display: inline-block;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  vertical-align: middle;
}
.reversi-pip--black {
  background: rgb(var(--c-fg) / 0.9);
}
.reversi-pip--white {
  background: rgb(var(--c-bg) / 1);
  border: 1px solid rgb(var(--c-fg) / 0.7);
  /* Compensate for the border so the visual size matches the black pip */
  width: 12px;
  height: 12px;
}

.reversi-status {
  flex: 1;
  text-align: center;
  font-size: 18px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.reversi-new {
  font-family: 'VT323', monospace;
  font-size: 16px;
  padding: 4px 10px;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: var(--bg-button);
  color: rgb(var(--c-fg) / 0.9);
  cursor: var(--cursor-pointer);
}
.reversi-new:hover  { background: rgb(var(--c-accent) / 0.16); }
.reversi-new:active { background: rgb(var(--c-accent) / 0.28); }

.reversi-board {
  display: grid;
  grid-template-columns: repeat(8, 40px);
  grid-template-rows: repeat(8, 40px);
  gap: 0;
  border: 2px solid rgb(var(--c-fg) / 0.6);
  background: rgb(var(--c-accent) / 0.1);
  width: max-content;
  align-self: center;
  /* Faint green-felt vibe via a layered accent tint */
  box-shadow: inset 0 0 0 1px rgb(var(--c-fg) / 0.2);
}

.reversi-cell {
  width: 40px;
  height: 40px;
  box-sizing: border-box;
  border: 1px solid rgb(var(--c-fg) / 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: var(--cursor-default);
  position: relative;
  background: rgb(var(--c-accent) / 0.05);
}

.reversi-cell.is-legal {
  cursor: var(--cursor-pointer);
}
.reversi-cell.is-legal:hover::after {
  content: '';
  position: absolute;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: rgb(var(--c-fg) / 0.18);
}

.reversi-disc {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  transition: background 200ms, border-color 200ms;
  box-sizing: border-box;
}

.reversi-disc--black {
  background: rgb(var(--c-fg) / 0.9);
  border: 1px solid rgb(var(--c-fg) / 0.9);
}

.reversi-disc--white {
  background: rgb(var(--c-bg) / 1);
  border: 1px solid rgb(var(--c-fg) / 0.8);
}
`;

const styleSheet = new CSSStyleSheet();
styleSheet.replaceSync(APP_CSS);

const EMPTY = 0;
const BLACK = 1;
const WHITE = 2;
const HUMAN = BLACK;
const AI = WHITE;
const AI_DELAY_MS = 350;

// 8 compass directions for line scans.
const DIRS = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
];

// Positional weights: corners are gold, X-squares (diag-adjacent to corners)
// and C-squares (edge-adjacent to corners) are landmines because they hand
// the opponent a corner. Edges are mildly good, interior is neutral.
const WEIGHTS = (() => {
  const w = new Int16Array(64);
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const idx = r * 8 + c;
      const onEdgeRow = r === 0 || r === 7;
      const onEdgeCol = c === 0 || c === 7;
      const corner = onEdgeRow && onEdgeCol;
      const xSquare = (r === 1 && (c === 1 || c === 6)) || (r === 6 && (c === 1 || c === 6));
      const cSquare =
        corner === false &&
        ((onEdgeRow && (c === 1 || c === 6)) || (onEdgeCol && (r === 1 || r === 6)));
      const edge = (onEdgeRow || onEdgeCol) && !corner && !cSquare;
      let v = 1;
      if (corner) v = 100;
      else if (xSquare) v = -25;
      else if (cSquare) v = -10;
      else if (edge) v = 10;
      w[idx] = v;
    }
  }
  return w;
})();

function opponent(p) {
  return p === BLACK ? WHITE : BLACK;
}

// Returns the array of cell indices that would be flipped if `player` plays
// at (r, c). Empty array means the move is illegal (Othello requires at
// least one flip in some direction).
function flipsFor(board, r, c, player) {
  if (board[r * 8 + c] !== EMPTY) return [];
  const opp = opponent(player);
  const flips = [];
  for (const [dr, dc] of DIRS) {
    let nr = r + dr;
    let nc = c + dc;
    const line = [];
    while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[nr * 8 + nc] === opp) {
      line.push(nr * 8 + nc);
      nr += dr;
      nc += dc;
    }
    if (line.length && nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[nr * 8 + nc] === player) {
      for (const idx of line) flips.push(idx);
    }
  }
  return flips;
}

function legalMoves(board, player) {
  const moves = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (board[r * 8 + c] !== EMPTY) continue;
      const flips = flipsFor(board, r, c, player);
      if (flips.length) moves.push({ idx: r * 8 + c, r, c, flips });
    }
  }
  return moves;
}

function applyMove(board, move, player) {
  board[move.idx] = player;
  for (const idx of move.flips) board[idx] = player;
}

function counts(board) {
  let b = 0,
    w = 0;
  for (let i = 0; i < 64; i++) {
    if (board[i] === BLACK) b++;
    else if (board[i] === WHITE) w++;
  }
  return { b, w };
}

function pickAIMove(moves) {
  let best = null;
  let bestScore = -Infinity;
  for (const m of moves) {
    let positional = WEIGHTS[m.idx];
    for (const idx of m.flips) positional += WEIGHTS[idx];
    const score = positional + m.flips.length * 2;
    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }
  return best;
}

export function create() {
  /** @type {{ board: Int8Array, turn: number, gameOver: boolean, thinking: boolean }} */
  const state = {
    board: new Int8Array(64),
    turn: BLACK, // whose turn it is right now
    gameOver: false,
    thinking: false, // true while AI move is queued / animating
  };

  let win = null;
  // Content root (the window's shadow root) — captured in setup, used for
  // all body queries since the window is isolated.
  let bodyRoot = null;
  let boardEl = null;
  let statusEl = null;
  let scoreBEl = null;
  let scoreWEl = null;
  let cellEls = []; // 64 .reversi-cell elements, indexed by r*8+c
  let discEls = []; // 64 .reversi-disc elements (always present, class toggled)
  let aiTimer = null;

  function isVisible() {
    const w = getSingletonWindow("reversi");
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    const w = await mountWindow({
      app: "reversi",
      title: "Reversi",
      singleton: true,
      minimized: true,
      noResize: true,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/reversi/template.html", "tpl-reversi"),
      setup: wireUp,
    });
    showWindowGroup(w);
  }

  function hide() {
    const w = getSingletonWindow("reversi");
    if (w) hideWindowGroup(w);
  }

  // Clear the pending AI move when the app is torn down so a queued
  // timeout doesn't fire against a closed window.
  function onQuit() {
    if (aiTimer) {
      clearTimeout(aiTimer);
      aiTimer = null;
    }
    state.thinking = false;
  }

  function newGame() {
    state.board.fill(EMPTY);
    // D4=W, E4=B, D5=B, E5=W. Columns A..H = 0..7, rows 1..8 = 0..7.
    // D = col 3, E = col 4. Row 4 = idx 3, row 5 = idx 4.
    state.board[3 * 8 + 3] = WHITE; // D4
    state.board[3 * 8 + 4] = BLACK; // E4
    state.board[4 * 8 + 3] = BLACK; // D5
    state.board[4 * 8 + 4] = WHITE; // E5
    state.turn = BLACK;
    state.gameOver = false;
    state.thinking = false;
    if (aiTimer) {
      clearTimeout(aiTimer);
      aiTimer = null;
    }
    render();
  }

  // Advance turn after a move (or a pass). If the next player has no legal
  // moves, automatically pass; if neither side has moves, the game ends.
  function advanceTurn() {
    const next = opponent(state.turn);
    const nextMoves = legalMoves(state.board, next);
    if (nextMoves.length) {
      state.turn = next;
      return;
    }
    // Next player must pass; check whether current player can still move.
    const sameMoves = legalMoves(state.board, state.turn);
    if (sameMoves.length === 0) {
      state.gameOver = true;
      return;
    }
    // Pass: turn stays with current player. (We don't toggle state.turn so
    // the human/AI scheduler picks the right side next render.)
  }

  function scheduleAI() {
    if (aiTimer) clearTimeout(aiTimer);
    if (state.gameOver || state.turn !== AI) return;
    state.thinking = true;
    render(); // re-render so legal-cell hover state on the board updates
    aiTimer = setTimeout(() => {
      aiTimer = null;
      if (state.gameOver || state.turn !== AI) {
        state.thinking = false;
        render();
        return;
      }
      const moves = legalMoves(state.board, AI);
      if (moves.length === 0) {
        // Shouldn't really happen — advanceTurn handles passes — but be safe.
        state.thinking = false;
        advanceTurn();
        render();
        return;
      }
      const move = pickAIMove(moves);
      applyMove(state.board, move, AI);
      state.thinking = false;
      advanceTurn();
      render();
      if (!state.gameOver && state.turn === AI) scheduleAI();
    }, AI_DELAY_MS);
  }

  function onCellClick(e) {
    const cell = e.target.closest(".reversi-cell");
    if (!cell) return;
    activateWindow(win);
    if (state.gameOver || state.turn !== HUMAN || state.thinking) return;
    const idx = Number(cell.dataset.idx);
    const r = Math.floor(idx / 8);
    const c = idx % 8;
    const flips = flipsFor(state.board, r, c, HUMAN);
    if (!flips.length) return; // illegal — silently ignore
    applyMove(state.board, { idx, r, c, flips }, HUMAN);
    advanceTurn();
    render();
    if (!state.gameOver && /** @type {number} */ (state.turn) === AI) scheduleAI();
  }

  function onNewClick() {
    activateWindow(win);
    newGame();
  }

  function render() {
    // Discs + cell affordances
    const movesForTurn =
      !state.gameOver && state.turn === HUMAN && !state.thinking
        ? legalMoves(state.board, HUMAN)
        : [];
    const legalSet = new Set(movesForTurn.map((m) => m.idx));

    for (let i = 0; i < 64; i++) {
      const v = state.board[i];
      const disc = discEls[i];
      disc.classList.toggle("reversi-disc--black", v === BLACK);
      disc.classList.toggle("reversi-disc--white", v === WHITE);
      disc.style.visibility = v === EMPTY ? "hidden" : "visible";

      const cell = cellEls[i];
      cell.classList.toggle("is-legal", legalSet.has(i));
    }

    const { b, w } = counts(state.board);
    scoreBEl.textContent = b;
    scoreWEl.textContent = w;

    if (state.gameOver) {
      let msg;
      if (b > w) msg = `Game over — Black wins ${b}–${w}`;
      else if (w > b) msg = `Game over — White wins ${w}–${b}`;
      else msg = `Game over — Tie ${b}–${w}`;
      statusEl.textContent = msg;
    } else if (state.thinking) {
      statusEl.textContent = "White thinking…";
    } else {
      const who = state.turn === BLACK ? "Black" : "White";
      statusEl.textContent = `${who} to move`;
    }
  }

  function wireUp(mountedWin, root) {
    win = mountedWin;
    bodyRoot = root;
    boardEl = bodyRoot.querySelector("#reversi-board");
    statusEl = bodyRoot.querySelector("#reversi-status");
    scoreBEl = bodyRoot.querySelector("#reversi-score-b");
    scoreWEl = bodyRoot.querySelector("#reversi-score-w");
    const newBtn = bodyRoot.querySelector("#reversi-new");

    // Build the 64 cells once. Discs are always-present children so flips
    // can transition via background-color rather than being added/removed.
    cellEls = Array.from({ length: 64 });
    discEls = Array.from({ length: 64 });
    for (let i = 0; i < 64; i++) {
      const cell = document.createElement("div");
      cell.className = "reversi-cell";
      cell.dataset.idx = String(i);
      const disc = document.createElement("div");
      disc.className = "reversi-disc";
      cell.appendChild(disc);
      boardEl.appendChild(cell);
      cellEls[i] = cell;
      discEls[i] = disc;
    }

    boardEl.addEventListener("click", onCellClick);
    newBtn.addEventListener("click", onNewClick);

    newGame();
  }

  return { show, hide, isVisible, onQuit };
}
