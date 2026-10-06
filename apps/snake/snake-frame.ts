// What Snake's page posts its painter worker each frame (game.ts → snake-worker.ts).

// A type, not an interface: it must be plain JSON (JsonValue) to post.
export type SnakeFrame = {
  readonly width: number;
  readonly height: number;
  readonly cell: number;
  readonly dark: boolean;
  /** In a window the score is the statusbar's; on the desktop it is drawn. */
  readonly windowed: boolean;
  readonly snake: readonly (readonly number[])[];
  readonly food: readonly number[] | null;
  /** The food's pulse, as a scale. */
  readonly pulse: number;
  readonly score: number;
  readonly dead: boolean;
  readonly paused: boolean;
};
