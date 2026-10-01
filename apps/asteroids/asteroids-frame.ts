// What Asteroids' page posts its painter worker each frame
// (game.ts → asteroids-worker.ts).

// A type, not an interface: it must be plain JSON (JsonValue) to post.
export type AsteroidsFrame = {
  readonly width: number;
  readonly height: number;
  readonly dark: boolean;
  /** In a window the score and level are the statusbar's; on the desktop
   *  they are drawn. */
  readonly windowed: boolean;
  /** Stars, four numbers each: x, y, size (px), alpha. */
  readonly stars: readonly number[];
  /** One list per rock: its centre x, y, its radius, then its outline's
   *  points as x, y offsets from the centre (already scaled and rotated). */
  readonly rocks: readonly (readonly number[])[];
  /** The player's bullets, x, y each. */
  readonly bullets: readonly number[];
  /** The UFO's bullets, x, y each. */
  readonly ufoBullets: readonly number[];
  /** The UFO as x, y, radius, or null. */
  readonly ufo: readonly number[] | null;
  /** The ship as x, y, angle (radians), or null while it is not drawn
   *  (dead, between lives, or blinking off while invulnerable). */
  readonly ship: readonly number[] | null;
  /** How much longer than its base the thrust flame is (0–4 px), or -1 for
   *  no flame this frame. */
  readonly flame: number;
  /** Particle streaks, five numbers each: from x, y, to x, y, alpha. */
  readonly particles: readonly number[];
  readonly score: number;
  readonly level: number;
  /** "paused" and "gameover" draw their overlay; anything else none. */
  readonly phase: string;
};
