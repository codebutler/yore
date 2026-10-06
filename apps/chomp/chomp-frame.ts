// What Chomp's page posts its painter worker each frame (game.ts → chomp-worker.ts).

/** The chomper's and a ghost's radius. */
export const CHOMPER_R = 12;
export const GHOST_R = 12;
/** A pellet's side, and its inset from its cell's corner. */
export const PELLET_SIZE = 20;
export const PELLET_INSET = (40 - PELLET_SIZE) / 2;

// A type, not an interface: it must be plain JSON (JsonValue) to post.
export type ChompFrame = {
  readonly width: number;
  readonly height: number;
  /** The maze's cell, in pixels. */
  readonly cell: number;
  readonly dark: boolean;
  /** In a window the score is the statusbar's; on the desktop it is drawn. */
  readonly windowed: boolean;
  /** The pellets not under a wall, as col, row pairs. */
  readonly pellets: readonly number[];
  /** The chomper's centre, x, y. */
  readonly chomper: readonly number[];
  /** The ghosts' centres, as x, y pairs. */
  readonly ghosts: readonly number[];
  readonly score: number;
  readonly total: number;
  /** "playing", "won" or "gameover". */
  readonly phase: string;
  readonly paused: boolean;
};
