// What Mines' page posts its painter worker each frame (game.ts → mines-worker.ts).

/** One cell, as a number: 0–8 a revealed cell and its count, then the rest. */
export const MINES_CELL = {
  WALL: 9,
  HIDDEN: 10,
  FLAGGED: 11,
  MINE: 12,
  /** The mine that was stepped on. */
  MINE_HIT: 13,
} as const;

export function minesCellCode(
  cell: { wall: boolean; mine: boolean; revealed: boolean; flagged: boolean; n: number },
  hit: boolean,
): number {
  if (cell.wall) return MINES_CELL.WALL;
  if (!cell.revealed) return cell.flagged ? MINES_CELL.FLAGGED : MINES_CELL.HIDDEN;
  if (cell.mine) return hit ? MINES_CELL.MINE_HIT : MINES_CELL.MINE;
  return cell.n;
}

// A type, not an interface: it must be plain JSON (JsonValue) to post.
export type MinesFrame = {
  readonly width: number;
  readonly height: number;
  readonly cell: number;
  readonly dark: boolean;
  /** In a window the counters are the statusbar's; on the desktop they are drawn. */
  readonly windowed: boolean;
  readonly cols: number;
  readonly rows: number;
  /** Row by row, one MINES_CELL code each. */
  readonly cells: readonly number[];
  readonly remaining: number;
  readonly seconds: number;
  readonly phase: string;
};
