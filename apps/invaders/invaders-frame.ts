// What Invaders' page posts its painter worker each frame (game.ts → invaders-worker.ts).

/** The size of one sprite pixel, in canvas pixels. */
export const PIXEL = 4;
export const BULLET_W = 2;
export const BULLET_H = 12;
export const BOMB_W = 3;
export const BOMB_H = 12;

/** Which alien picture: its type (0 = A, 1 = B) and its march frame. */
export function invadersAlienSprite(type: number, frame: number): number {
  return type * 2 + frame;
}

// A type, not an interface: it must be plain JSON (JsonValue) to post.
export type InvadersFrame = {
  readonly width: number;
  readonly height: number;
  readonly dark: boolean;
  /** In a window the score and lives are the statusbar's; on the desktop they are drawn. */
  readonly windowed: boolean;
  /** The living aliens, three numbers each: x, y, invadersAlienSprite. */
  readonly aliens: readonly number[];
  /** The player's ship (x, y), or null once the game is over. */
  readonly ship: readonly number[] | null;
  /** Bullets, then bombs: x, y each. */
  readonly bullets: readonly number[];
  readonly bombs: readonly number[];
  /** Explosions, three numbers each: centre x, centre y, age (0–1 of its life). */
  readonly explosions: readonly number[];
  readonly score: number;
  readonly lives: number;
  /** "play", "gameover" or "won". */
  readonly phase: string;
};
