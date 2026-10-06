// What Walls' page posts its painter worker each frame (game.ts → walls-worker.ts).

// A type, not an interface: it must be plain JSON (JsonValue) to post.
export type WallsFrame = {
  readonly width: number;
  readonly height: number;
  readonly cell: number;
  readonly ballRadius: number;
  readonly dark: boolean;
  /** In a window the HUD is the statusbar's; on the desktop it is drawn. */
  readonly windowed: boolean;
  /** Captured cells as row runs, in cells: col, row, length, … */
  readonly captured: readonly number[];
  /** Locked wall cells as row runs, in cells: col, row, length, … */
  readonly walls: readonly number[];
  /** The growing wall, in pixels — left, top, right, bottom, dir ("v" = 1,
   *  "h" = 0), end1Locked, end2Locked (0/1) — or empty when none. */
  readonly wall: readonly number[];
  /** Ball centres, in pixels: x, y, … */
  readonly balls: readonly number[];
  /** Where the direction cursor is, or null when it is not shown. */
  readonly cursor: readonly number[] | null;
  readonly direction: "v" | "h";
  readonly phase: string;
  readonly level: number;
  readonly lives: number;
  readonly score: number;
  /** Coverage and the target, as whole percents. */
  readonly coveragePct: number;
  readonly targetPct: number;
};
