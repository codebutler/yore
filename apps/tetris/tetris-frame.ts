// What Tetris' page posts its painter worker each frame (game.ts → tetris-worker.ts).

/** Each piece's colour, by its id (the codes the well holds; 0 is empty). */
export const PIECE_COLORS: readonly string[] = [
  "",
  "#22d3ee", // I
  "#fde047", // O
  "#c084fc", // T
  "#4ade80", // S
  "#f87171", // Z
  "#60a5fa", // J
  "#fb923c", // L
];

// A type, not an interface: it must be plain JSON (JsonValue) to post.
export type TetrisFrame = {
  readonly width: number;
  readonly height: number;
  readonly dark: boolean;
  /** Tetris is only ever in a window: its score is the statusbar's. */
  readonly windowed: boolean;
  readonly cols: number;
  readonly rows: number;
  /** The well, row by row: a piece id per cell, 0 for empty. */
  readonly well: readonly number[];
  /** The falling piece's id, 0 for none (and at game over). */
  readonly piece: number;
  /** The falling piece's cells in the well, as x, y pairs. */
  readonly pieceCells: readonly number[];
  /** How many rows below the piece its ghost lands. */
  readonly ghostDrop: number;
  /** The next piece's id (0 for none) and its unrotated cells, as x, y pairs. */
  readonly next: number;
  readonly nextCells: readonly number[];
  /** The held piece's id (0 for none) and its unrotated cells, as x, y pairs. */
  readonly hold: number;
  readonly holdCells: readonly number[];
  /** The held piece cannot be swapped back in until the next piece. */
  readonly holdLocked: boolean;
  /** "play", "paused" or "gameover". */
  readonly phase: string;
  readonly score: number;
};
