// Reversi (Othello) — pure board logic, no DOM. The 8×8 board is a flat
// Int8Array of length 64 (0 = empty, 1 = black, 2 = white; index = row*8 + col).
// Human plays Black (moves first); the AI plays White and picks the move that
// maximises a positional weight table plus a small flip-count bonus. This module
// is DOM-free and headless-importable (bun-tested); the DOM board + AI timer live
// in reversi-window.ts, the chrome in view.ts.

export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;
export const HUMAN = BLACK;
export const AI = WHITE;

export interface Move {
  idx: number;
  r: number;
  c: number;
  flips: number[];
}

// 8 compass directions for line scans.
const DIRS: ReadonlyArray<readonly [number, number]> = [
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
export const WEIGHTS: Int16Array = (() => {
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

export function opponent(p: number): number {
  return p === BLACK ? WHITE : BLACK;
}

// The array of cell indices flipped if `player` plays at (r, c). Empty means
// the move is illegal (Othello requires at least one flip in some direction).
export function flipsFor(board: Int8Array, r: number, c: number, player: number): number[] {
  if (board[r * 8 + c] !== EMPTY) return [];
  const opp = opponent(player);
  const flips: number[] = [];
  for (const [dr, dc] of DIRS) {
    let nr = r + dr;
    let nc = c + dc;
    const line: number[] = [];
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

export function legalMoves(board: Int8Array, player: number): Move[] {
  const moves: Move[] = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (board[r * 8 + c] !== EMPTY) continue;
      const flips = flipsFor(board, r, c, player);
      if (flips.length) moves.push({ idx: r * 8 + c, r, c, flips });
    }
  }
  return moves;
}

export function applyMove(board: Int8Array, move: Move, player: number): void {
  board[move.idx] = player;
  for (const idx of move.flips) board[idx] = player;
}

export function counts(board: Int8Array): { b: number; w: number } {
  let b = 0;
  let w = 0;
  for (let i = 0; i < 64; i++) {
    if (board[i] === BLACK) b++;
    else if (board[i] === WHITE) w++;
  }
  return { b, w };
}

export function pickAIMove(moves: Move[]): Move | null {
  let best: Move | null = null;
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

// A fresh starting board: D4=W, E4=B, D5=B, E5=W (columns A..H = 0..7).
export function initialBoard(): Int8Array {
  const board = new Int8Array(64);
  board[3 * 8 + 3] = WHITE; // D4
  board[3 * 8 + 4] = BLACK; // E4
  board[4 * 8 + 3] = BLACK; // D5
  board[4 * 8 + 4] = WHITE; // E5
  return board;
}
