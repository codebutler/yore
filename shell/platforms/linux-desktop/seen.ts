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
  /** Somebody looks from elsewhere, and sees what is drawn whether the screens are
   *  on, off, or lit and without a picture yet. */
  isWatched(): boolean;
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
  const isWatched = () => watchers > 0 && options.inTheDark();
  const isInTheDark: Seen["isInTheDark"] = ({ hidden }) => hidden && isWatched();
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
    isWatched,
    isInTheDark,
    isSeen: (status) => !status.hidden || isInTheDark(status),
    // (In the dark no screen says when it had the last frame.)
    canDraw: (status) =>
      isInTheDark(status) || (!status.hidden && !status.unseen && status.inFlight < 2),
  };
}

export type ShownStatus = Pick<NativeSkiaStatus, "hidden" | "inFlight" | "presentedFrame">;

/** Since when the picture is on screens that are on. They begin with a new one
 *  when they are lit, and until that is there they are black. */
export interface Shown {
  /** To be told each status the window has. */
  look(status: ShownStatus): void;
  /** On the clock of `now`; null while there is none. */
  since(): number | null;
  onChange(changed: () => void): () => void;
}

export function createShown(options: {
  /** The screens are this desktop's: in a window of another one's that one shows
   *  the picture as soon as it shows the window. */
  readonly ownScreens: boolean;
  readonly now?: () => number;
}): Shown {
  const now = options.now ?? (() => performance.now());
  const listeners = new Set<() => void>();
  /** The last picture from before they were lit. */
  let before: number | null = null;
  let since: number | null = null;
  return {
    look(status) {
      const was = since;
      if (status.hidden) {
        before = null;
        since = null;
      } else {
        before ??= options.ownScreens ? status.presentedFrame + status.inFlight : -1;
        if (status.presentedFrame > before) since ??= now();
      }
      if ((was === null) !== (since === null))
        for (const listener of Array.from(listeners)) listener();
    },
    since: () => since,
    onChange(changed) {
      listeners.add(changed);
      return () => {
        listeners.delete(changed);
      };
    },
  };
}
