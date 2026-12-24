// The keyboard's play keys, for whichever player the user listens to
// (`players.ts`).

/** The evdev codes of the keys, and what each asks of a player. */
export const PLAY_KEYS: ReadonlyMap<number, string> = new Map([
  [163, "Next"],
  [164, "PlayPause"],
  [165, "Previous"],
  [166, "Stop"],
  [200, "Play"],
  [201, "Pause"],
  [207, "Play"],
]);
