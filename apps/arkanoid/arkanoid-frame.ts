// What Arkanoid's page posts its painter worker each frame
// (game.ts → arkanoid-worker.ts).

// A type, not an interface: it must be plain JSON (JsonValue) to post.
export type ArkanoidFrame = {
  readonly width: number;
  readonly height: number;
  readonly dark: boolean;
  /** In a window the score is the statusbar's; on the desktop it is drawn. */
  readonly windowed: boolean;
  /** The synthetic brick grid, five numbers a brick: left, top, width,
   *  height, row. Empty on the desktop, where windows are the bricks. */
  readonly bricks: readonly number[];
  /** The paddle's left edge and top. */
  readonly paddleX: number;
  readonly paddleY: number;
  readonly paddleW: number;
  readonly paddleH: number;
  readonly ballX: number;
  readonly ballY: number;
  readonly ballR: number;
  readonly score: number;
  readonly phase: "aim" | "play" | "gameover";
};
