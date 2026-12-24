// What the computer does while nobody is at it: the screen goes off, which
// locks it a minute later, and on its battery the computer goes to sleep.
// When, the user says (sdk/system/power.ts).
import { powerSettings } from "../../../sdk/system/power.ts";

const LOCK_AFTER_MS = 60_000;
/** How long the screens may take to go off. */
const SETTLE_MS = 5000;
/** How long a question that lit the screens keeps them so, unanswered. */
const QUESTION_MS = 60_000;
/** How long after a question's first picture a press may still be meant for the
 *  dark. */
const READ_MS = 1000;
/** How soon it tries again to sleep, when a program stood against it. */
const AGAIN_MS = 60_000;

export interface RestOptions {
  /** Turns the screens off, or on again. */
  darken(dark: boolean): void;
  /** Whether what the desktop draws is on the screens. */
  isLit(): boolean;
  /** Since when a picture is on them, by `now`; null while they have none. */
  shownSince?(): number | null;
  /** Whether a program keeps the screen on: a movie plays. */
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
  /** Lights the screens for a question. That is nobody at the computer: a lock
   *  that is due comes all the same, and they go off again when nobody does. */
  light(): void;
  /** Whether the screens were lit so lately that whoever presses something did
   *  not see what is there: they have no picture yet. One that a question lit has
   *  to be readable first, and a key counts too: both were meant to light them.
   *  (The user's own next key is what they went on to type.) */
  isBlind(press: "key" | "pointer"): boolean;
  /** Looks whether it is time for something; to be called every second or so. */
  look(): void;
  /** Whether this turned the screens off, and they are. */
  isDark(): boolean;
}

export function createRest(options: RestOptions): Rest {
  const now = options.now ?? (() => performance.now());
  let last = now();
  /** When this turned the screens off. */
  let darkAt: number | null = null;
  /** When the lock is due, from the moment the screens go off. Only the user
   *  takes it back: not a program that wants them on, nor screens that light
   *  up by themselves. */
  let lockAt: number | null = null;
  /** When a question lit the screens, until the user does something. */
  let litAt: number | null = null;
  /** When and by whom they were lit last. */
  let lit: { readonly at: number; readonly by: "question" | "user" } | null = null;
  let triedAt = -Infinity;
  /** Since when it runs on its battery. */
  let unpluggedAt: number | null = null;

  const lockIfDue = () => {
    if (lockAt === null || now() < lockAt) return;
    lockAt = null;
    options.lock();
  };

  return {
    touched() {
      // A clock that jumped, as over a sleep: the hour came unseen.
      lockIfDue();
      lockAt = null;
      litAt = null;
      last = now();
      if (darkAt === null) return false;
      darkAt = null;
      lit = { at: now(), by: "user" };
      options.darken(false);
      return true;
    },
    light() {
      if (darkAt === null) return;
      darkAt = null;
      litAt = now();
      lit = { at: litAt, by: "question" };
      options.darken(false);
    },
    isBlind(press) {
      if (!lit || !options.shownSince || (press === "key" && lit.by === "user")) return false;
      const since = options.shownSince();
      // (Screens that never say they have a picture do not take the presses away
      // for good. One from before they went dark, not yet known to be gone, is none.)
      const blind =
        since === null || since < lit.at
          ? now() - lit.at < SETTLE_MS
          : lit.by === "question" && now() - since < READ_MS;
      if (!blind) lit = null;
      return blind;
    },
    look() {
      lockIfDue();
      const sinceLit = litAt === null ? Infinity : now() - litAt;
      // Lit again (another session had them), or another session's: whoever
      // is at the computer is not here to be waited for.
      const moved =
        darkAt === null
          ? !options.isLit() && sinceLit > SETTLE_MS
          : options.isLit() && now() - darkAt > SETTLE_MS;
      if (moved) {
        darkAt = null;
        litAt = null;
        last = now();
        return;
      }
      // A screen that is off stays so: a program may keep it on, not light it.
      if (options.isHeld()) {
        last = now();
        return;
      }
      const idle = now() - last;
      unpluggedAt = options.isOnBattery() ? (unpluggedAt ?? now()) : null;
      const { screenOffSec, batterySleepSec } = powerSettings();
      if (
        darkAt === null &&
        screenOffSec !== null &&
        idle >= screenOffSec * 1000 &&
        sinceLit >= QUESTION_MS
      ) {
        darkAt = now();
        litAt = null;
        lit = null;
        lockAt ??= darkAt + LOCK_AFTER_MS;
        options.darken(true);
      }
      if (
        batterySleepSec !== null &&
        unpluggedAt !== null &&
        Math.min(idle, now() - unpluggedAt) >= batterySleepSec * 1000 &&
        now() - triedAt >= AGAIN_MS
      ) {
        triedAt = now();
        options.doze();
      }
    },
    isDark: () => darkAt !== null,
  };
}
