// The login screen while nobody is at it: the screens go off, and the first
// touch lights them and is spent on that. A key that does so is no letter of
// the password, nor is it while it stays down.
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import { createRest } from "../linux-desktop/rest.ts";
import { createTouches, FINGER } from "../linux-desktop/touches.ts";

/** The events of a button, a key and a key's text. */
const PRESS = 3;
const RELEASE = 4;
const KEY_DOWN = 6;
const KEY_UP = 7;
const TEXT = 8;

export interface LoginRest {
  /** Whether the event only lit the screens. */
  take(values: NativeSkiaEvent["values"]): boolean;
  /** To be called every second or so. */
  look(): void;
}

export function createLoginRest(options: {
  sleep(dark: boolean): void;
  isLit(): boolean;
  now?: () => number;
}): LoginRest {
  const touches = createTouches();
  const rest = createRest({
    darken: (dark) => {
      options.sleep(dark);
    },
    isLit: () => options.isLit(),
    isHeld: () => false,
    // Whose computer it is to put to sleep is logind's to say here.
    isOnBattery: () => false,
    lock() {},
    doze() {},
    ...(options.now ? { now: options.now } : {}),
  });
  /** What lit the screens, until it goes up. */
  let key: number | null = null;
  let button: number | null = null;
  let finger: number | null = null;
  /** The text that is next is that key's. */
  let spent = false;

  return {
    take(values) {
      const kind = values[0] ?? 0;
      if (kind === TEXT && spent) return true;
      if (kind === KEY_DOWN) {
        spent = key !== null && values[13] === key;
        // Held, it says itself again.
        if (spent && values[9]) return true;
        spent = false;
      }
      if (kind === KEY_UP && key !== null && values[13] === key) {
        key = null;
        spent = false;
        return true;
      }
      if (kind === RELEASE && button !== null && values[4] === button) {
        button = null;
        return true;
      }
      if (kind === FINGER && finger !== null && values[5] === finger && values[4] !== 1) {
        return true;
      }
      if (kind === FINGER && values[4] === 1) finger = null;
      if (!touches.is(values) || !rest.touched()) return false;
      if (kind === KEY_DOWN) {
        key = values[13] ?? -1;
        spent = true;
      } else if (kind === PRESS) button = values[4] ?? -1;
      else if (kind === FINGER) finger = values[5] ?? 0;
      return true;
    },
    look() {
      rest.look();
    },
  };
}
