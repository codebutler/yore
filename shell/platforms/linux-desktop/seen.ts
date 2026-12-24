// Who sees what the desktop draws, and so whether it draws: whoever is at the
// screens, and somebody who looks from elsewhere (a visitor, a program that films
// the screen), for whom it draws on while the screens are off.
import type { NativeSkiaStatus } from "../../../sdk/platform/native/skia/objects.ts";

export type SeenStatus = Pick<NativeSkiaStatus, "hidden" | "unseen" | "inFlight">;

/** Whether a frame can be drawn while no screen shows it. `display`: the screens
 *  this desktop has itself; null, it is in a window of another desktop's, and that
 *  one says when it draws. `elsewhere`: another session has the screens. */
export const drawsInTheDark = (display: object | null, elsewhere: boolean): boolean =>
  display !== null && !elsewhere;

export interface Seen {
  /** Somebody looks from elsewhere, until the answer is called. */
  watch(): () => void;
  /** No screen shows it, and somebody sees it all the same. */
  isInTheDark(status: SeenStatus): boolean;
  isSeen(status: SeenStatus): boolean;
  /** Whether a frame drawn now would be taken. */
  canDraw(status: SeenStatus): boolean;
}

export function createSeen(options: {
  /** `drawsInTheDark`, now. */
  inTheDark(): boolean;
  /** Somebody came to look, or left. */
  changed(): void;
}): Seen {
  let watchers = 0;
  const isInTheDark: Seen["isInTheDark"] = ({ hidden }) =>
    hidden && watchers > 0 && options.inTheDark();
  return {
    watch() {
      watchers++;
      options.changed();
      let watching = true;
      return () => {
        if (!watching) return;
        watching = false;
        watchers--;
        options.changed();
      };
    },
    isInTheDark,
    isSeen: (status) => !status.hidden || isInTheDark(status),
    // (In the dark no screen says when it had the last frame.)
    canDraw: (status) =>
      isInTheDark(status) || (!status.hidden && !status.unseen && status.inFlight < 2),
  };
}
