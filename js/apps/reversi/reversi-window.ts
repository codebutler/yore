// reversi-window.ts — the board driver for Reversi. The toolkit view (view.ts)
// builds the header chrome (scores / status / New Game) and hands this file the
// empty board host via `.hostEl()`; everything genuinely DOM — the 8×8 grid of
// cells + discs, the click handling, the AI-move timer, and the legal-move hover
// affordance — lives here, entirely through the `sdk/platform/dom.ts` `HTMLElement`
// handle (#627 Phase 3: no DOM type/Event ever crosses out of this file). DOM
// work happens through the named Widget implementation; this file itself is
// nodom-checked (`tsconfig.nodom.json`). The pure board rules live in
// reversi-model.ts (bun-tested).

import type { Host } from "../../../sdk/platform/dom.ts";
import { Box, accent, fg } from "../../../sdk/gui/toolkit.ts";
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

export interface ReversiCallbacks {
  setScore(b: number, w: number): void;
  setStatus(text: string): void;
  activate(): void;
}

export interface ReversiDriver {
  newGame(): void;
  unmount(): void;
}

export function createReversiDriver(host: Host, callbacks: ReversiCallbacks): ReversiDriver {
  const board = new Box()
    .gridCols("repeat(8, 40px)")
    .gridRows("repeat(8, 40px)")
    .gap(0)
    .border(fg(0.6), 2)
    .bg(accent(0.1))
    .w("max-content")
    .alignSelf("center")
    .shadow(`inset 0 0 0 1px ${fg(0.2)}`)
    .mountInto(host);

  const state = {
    board: initialBoard(),
    turn: BLACK as number, // whose turn it is right now
    gameOver: false,
    thinking: false, // true while an AI move is queued / animating
  };

  const cells: Box[] = [];
  const discs: Box[] = [];
  const legalDots: Box[] = [];
  let aiTimer: ReturnType<typeof setTimeout> | null = null;

  // Build the 64 cells once. Discs are always-present children so flips can
  // transition via background-color rather than being added/removed.
  for (let i = 0; i < 64; i++) {
    const disc = new Box()
      .w(30)
      .h(30)
      .rounded("50%")
      .transition("background, border-color", 200)
      .boxBorder();
    const legalDot = new Box()
      .absolute()
      .w(12)
      .h(12)
      .rounded("50%")
      .bg(fg(0.18))
      .opacity(0)
      .groupHover((style) => style.opacity(1));
    const cell = new Box()
      .w(40)
      .h(40)
      .boxBorder()
      .border(fg(0.35))
      .flexRow()
      .items("center")
      .justify("center")
      .relative()
      .group()
      .bg(accent(0.05))
      .onClick(() => onCellClick(i))
      .child(disc)
      .child(legalDot);
    board.child(cell);
    cells.push(cell);
    discs.push(disc);
    legalDots.push(legalDot);
  }

  function render(): void {
    const movesForTurn =
      !state.gameOver && state.turn === HUMAN && !state.thinking
        ? legalMoves(state.board, HUMAN)
        : [];
    const legalSet = new Set(movesForTurn.map((m) => m.idx));

    for (let i = 0; i < 64; i++) {
      const v = state.board[i];
      const disc = discs[i];
      disc.visibility(v === EMPTY ? "hidden" : "visible");
      if (v === BLACK) disc.bg(fg(0.9)).border(fg(0.9));
      else if (v === WHITE) disc.bg("rgb(var(--c-bg) / 1)").border(fg(0.8));
      const legal = legalSet.has(i);
      cells[i].cursor(legal ? "pointer" : "default");
      legalDots[i].setHidden(!legal);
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
      board.dispose();
    },
  };
}
