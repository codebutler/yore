// What the computer does while nobody is at it: the screen goes off, which
// locks it a minute later, and on its battery the computer goes to sleep.
// When, the user says (sdk/system/power.ts).
import { powerSettings } from "../../../sdk/system/power.ts";

const LOCK_AFTER_MS = 60_000;
/** How long the screens may take to go off. */
const SETTLE_MS = 5000;
/** How soon it tries again to sleep, when a program stood against it. */
const AGAIN_MS = 60_000;

export interface RestOptions {
  /** Turns the screens off, or on again. */
  darken(dark: boolean): void;
  /** Whether what the desktop draws is on the screens. */
  isLit(): boolean;
  /** Whether a program keeps the screen on: a film plays. */
  isHeld(): boolean;
  isOnBattery(): boolean;
  lock(): void;
  /** Goes to sleep, or not: a program may stand against it. */
  doze(): void;
  readonly now?: () => number;
}

export interface Rest {
  /** The user did something. True when all it did was light the screens. */
  touched(): boolean;
  /** Looks whether it is time for something; to be called every second or so. */
  look(): void;
}

export function createRest(options: RestOptions): Rest {
  const now = options.now ?? (() => performance.now());
  let last = now();
  /** When this turned the screens off. */
  let darkAt: number | null = null;
  let locked = false;
  let triedAt = -Infinity;

  return {
    touched() {
      last = now();
      if (darkAt === null) return false;
      darkAt = null;
      options.darken(false);
      return true;
    },
    look() {
      // Lit again (another session had them), or another session's: whoever
      // is at the computer is not here to be waited for.
      const moved =
        darkAt === null ? !options.isLit() : options.isLit() && now() - darkAt > SETTLE_MS;
      if (moved) {
        darkAt = null;
        last = now();
        return;
      }
      if (options.isHeld()) {
        last = now();
        return;
      }
      const idle = now() - last;
      const { screenOffSec, batterySleepSec } = powerSettings();
      if (darkAt === null && screenOffSec !== null && idle >= screenOffSec * 1000) {
        darkAt = now();
        locked = false;
        options.darken(true);
      }
      if (darkAt !== null && !locked && now() - darkAt >= LOCK_AFTER_MS) {
        locked = true;
        options.lock();
      }
      if (
        batterySleepSec !== null &&
        idle >= batterySleepSec * 1000 &&
        now() - triedAt >= AGAIN_MS &&
        options.isOnBattery()
      ) {
        triedAt = now();
        options.doze();
      }
    },
  };
}
