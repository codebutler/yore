import { test, expect } from "bun:test";
import {
  EMPTY,
  BLACK,
  WHITE,
  flipsFor,
  legalMoves,
  applyMove,
  counts,
  pickAIMove,
  opponent,
  initialBoard,
  WEIGHTS,
} from "./reversi-model.ts";

test("initial board has the 4 center discs", () => {
  const b = initialBoard();
  expect(b[3 * 8 + 3]).toBe(WHITE);
  expect(b[3 * 8 + 4]).toBe(BLACK);
  expect(b[4 * 8 + 3]).toBe(BLACK);
  expect(b[4 * 8 + 4]).toBe(WHITE);
  expect(counts(b)).toEqual({ b: 2, w: 2 });
});

test("black has exactly four opening moves", () => {
  const moves = legalMoves(initialBoard(), BLACK);
  expect(moves.length).toBe(4);
  // Classic opening squares: D3, C4, F5, E6.
  const idxs = moves.map((m) => m.idx).sort((a, b) => a - b);
  expect(idxs).toEqual([2 * 8 + 3, 3 * 8 + 2, 4 * 8 + 5, 5 * 8 + 4].sort((a, b) => a - b));
});

test("flipsFor flips the sandwiched disc", () => {
  const b = initialBoard();
  // Black at D3 (r2,c3) sandwiches the white D4.
  const flips = flipsFor(b, 2, 3, BLACK);
  expect(flips).toEqual([3 * 8 + 3]);
  applyMove(b, { idx: 2 * 8 + 3, r: 2, c: 3, flips }, BLACK);
  expect(b[3 * 8 + 3]).toBe(BLACK); // flipped
  expect(b[2 * 8 + 3]).toBe(BLACK); // placed
  expect(counts(b)).toEqual({ b: 4, w: 1 });
});

test("illegal move (no flips) returns empty and a filled cell returns empty", () => {
  const b = initialBoard();
  expect(flipsFor(b, 0, 0, BLACK)).toEqual([]); // corner, nothing to flip
  expect(flipsFor(b, 3, 3, BLACK)).toEqual([]); // occupied
});

test("opponent flips color", () => {
  expect(opponent(BLACK)).toBe(WHITE);
  expect(opponent(WHITE)).toBe(BLACK);
});

test("pickAIMove favours the highest positional score", () => {
  const moves = legalMoves(initialBoard(), WHITE);
  const best = pickAIMove(moves);
  expect(best).not.toBeNull();
  // Every candidate must score no higher than the pick.
  const scoreOf = (m: (typeof moves)[number]) =>
    WEIGHTS[m.idx] + m.flips.reduce((s, i) => s + WEIGHTS[i], 0) + m.flips.length * 2;
  const bestScore = scoreOf(best!);
  for (const m of moves) expect(scoreOf(m)).toBeLessThanOrEqual(bestScore);
});

test("empty board yields no legal moves for either side", () => {
  const b = new Int8Array(64).fill(EMPTY);
  expect(legalMoves(b, BLACK)).toEqual([]);
  expect(legalMoves(b, WHITE)).toEqual([]);
});
