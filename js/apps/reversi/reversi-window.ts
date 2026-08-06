// reversi-window.ts — the board driver for Reversi. The toolkit view (view.ts)
// builds the header chrome (scores / status / New Game) and hands this file the
// empty board host via `.hostEl()`; everything genuinely DOM — the 8×8 grid of
// cells + discs, the click handling, the AI-move timer, and the legal-move hover
// affordance — lives here, entirely through the `sdk/platform/dom.ts` `El`
// handle (#627 Phase 3: no DOM type/Event ever crosses out of this file). DOM
// work happens through `El`'s own dom-typed implementation; this file itself is
// nodom-checked (`tsconfig.nodom.json`). The pure board rules live in
// reversi-model.ts (bun-tested).

import { createEl, mountHostChild, type El, type Dispose } from "../../../sdk/platform/dom.ts";
import {
  EMPTY,
  BLACK,
  WHITE,
  HUMAN,
  AI,
  type Move,
  flipsFor,
  legalMoves,
  applyMove,
  counts,
  opponent,
  pickAIMove,
  initialBoard,
} from "./reversi-model.ts";

const AI_DELAY_MS = 350;

// The classic style.css board rules, verbatim minus the header/pip/button chrome
// (now toolkit widgets). Adopted into the window's shadow root via `El.adopt`
// (which is itself per-root dedup'd, so a re-show never re-adopts). The cell/
// disc class names are produced here, so the sheet travels with the driver.
const REVERSI_CSS = `
.reversi-board {
  display: grid;
  grid-template-columns: repeat(8, 40px);
  grid-template-rows: repeat(8, 40px);
  gap: 0;
  border: 2px solid rgb(var(--c-fg) / 0.6);
  background: rgb(var(--c-accent) / 0.1);
  width: max-content;
  align-self: center;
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

export interface ReversiCallbacks {
  setScore(b: number, w: number): void;
  setStatus(text: string): void;
  activate(): void;
}

export interface ReversiDriver {
  newGame(): void;
  unmount(): void;
}

export function createReversiDriver(host: unknown, callbacks: ReversiCallbacks): ReversiDriver {
  const boardEl = createEl("div");
  mountHostChild(host, boardEl);
  boardEl.adopt(REVERSI_CSS);
  boardEl.addClass("reversi-board");

  const state = {
    board: initialBoard(),
    turn: BLACK as number, // whose turn it is right now
    gameOver: false,
    thinking: false, // true while an AI move is queued / animating
  };

  const cellEls: El[] = Array.from({ length: 64 });
  const discEls: El[] = Array.from({ length: 64 });
  let aiTimer: ReturnType<typeof setTimeout> | null = null;

  // Build the 64 cells once. Discs are always-present children so flips can
  // transition via background-color rather than being added/removed.
  for (let i = 0; i < 64; i++) {
    const cell = createEl("div");
    cell.addClass("reversi-cell");
    cell.setData("idx", String(i));
    const disc = createEl("div");
    disc.addClass("reversi-disc");
    cell.append(disc);
    boardEl.append(cell);
    cellEls[i] = cell;
    discEls[i] = disc;
  }
  // Delegated click: resolve which cell was hit via its `data-idx` (the same
  // attribute `setData` wrote), never a raw event target.
  const unlisten: Dispose = boardEl.onDelegated("click", (target) => {
    const idxStr = target.dataOf(".reversi-cell", "idx");
    if (idxStr === null) return;
    onCellClick(Number(idxStr));
  });

  function render(): void {
    const movesForTurn =
      !state.gameOver && state.turn === HUMAN && !state.thinking
        ? legalMoves(state.board, HUMAN)
        : [];
    const legalSet = new Set(movesForTurn.map((m) => m.idx));

    for (let i = 0; i < 64; i++) {
      const v = state.board[i];
      const disc = discEls[i];
      disc.toggleClass("reversi-disc--black", v === BLACK);
      disc.toggleClass("reversi-disc--white", v === WHITE);
      disc.style("visibility", v === EMPTY ? "hidden" : "visible");
      cellEls[i].toggleClass("is-legal", legalSet.has(i));
    }

    const { b, w } = counts(state.board);
    callbacks.setScore(b, w);

    if (state.gameOver) {
      let msg: string;
      if (b > w) msg = `Game over — Black wins ${b}–${w}`;
      else if (w > b) msg = `Game over — White wins ${w}–${b}`;
      else msg = `Game over — Tie ${b}–${w}`;
      callbacks.setStatus(msg);
    } else if (state.thinking) {
      callbacks.setStatus("White thinking…");
    } else {
      callbacks.setStatus(`${state.turn === BLACK ? "Black" : "White"} to move`);
    }
  }

  // Advance turn after a move (or a pass). If the next player has no legal
  // moves, automatically pass; if neither side has moves, the game ends.
  function advanceTurn(): void {
    const next = opponent(state.turn);
    if (legalMoves(state.board, next).length) {
      state.turn = next;
      return;
    }
    if (legalMoves(state.board, state.turn).length === 0) {
      state.gameOver = true;
    }
    // else: pass — turn stays with the current player.
  }

  function scheduleAI(): void {
    if (aiTimer) clearTimeout(aiTimer);
    if (state.gameOver || state.turn !== AI) return;
    state.thinking = true;
    render();
    aiTimer = setTimeout(() => {
      aiTimer = null;
      if (state.gameOver || state.turn !== AI) {
        state.thinking = false;
        render();
        return;
      }
      const moves = legalMoves(state.board, AI);
      if (moves.length === 0) {
        state.thinking = false;
        advanceTurn();
        render();
        return;
      }
      const move = pickAIMove(moves) as Move;
      applyMove(state.board, move, AI);
      state.thinking = false;
      advanceTurn();
      render();
      if (!state.gameOver && state.turn === AI) scheduleAI();
    }, AI_DELAY_MS);
  }

  function onCellClick(idx: number): void {
    callbacks.activate();
    if (state.gameOver || state.turn !== HUMAN || state.thinking) return;
    const r = Math.floor(idx / 8);
    const c = idx % 8;
    const flips = flipsFor(state.board, r, c, HUMAN);
    if (!flips.length) return; // illegal — silently ignore
    applyMove(state.board, { idx, r, c, flips }, HUMAN);
    advanceTurn();
    render();
    // `state.turn` was narrowed to HUMAN by the guard above; advanceTurn may
    // flip it, so read through a number cast (mirrors the classic index.js).
    if (!state.gameOver && (state.turn as number) === AI) scheduleAI();
  }

  function newGame(): void {
    state.board = initialBoard();
    state.turn = BLACK;
    state.gameOver = false;
    state.thinking = false;
    if (aiTimer) {
      clearTimeout(aiTimer);
      aiTimer = null;
    }
    render();
  }

  newGame();

  return {
    newGame(): void {
      callbacks.activate();
      newGame();
    },
    unmount(): void {
      if (aiTimer) {
        clearTimeout(aiTimer);
        aiTimer = null;
      }
      state.thinking = false;
      unlisten();
    },
  };
}
