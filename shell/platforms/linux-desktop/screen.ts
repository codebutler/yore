// The screen when nobody is at it: a saver plays once the desktop has been
// idle, and one that has played for a minute locks the screen behind it. A
// locked screen shows a saver too, over the password; the first touch takes
// that away and is spent on it.
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import { screensaverActive } from "../../../sdk/system/screensaver/internal/active.ts";
import {
  activateSaver,
  getConfig,
  holdSaver,
  limitSaverWait,
  previewSaver,
} from "../../../sdk/system/screensaver/internal/policy.ts";
import type { DesktopScreen } from "./desktop-service.ts";
import type { ScreenLock } from "./lock.ts";
import type { ObservedInput } from "../observed-input.ts";
import type { StayAwake } from "./stay-awake.ts";

const LOCK_AFTER_MS = 60_000;
/** How soon a saver covers a locked screen. */
const LOCKED_WAIT_SEC = 30;
/** How far the pointer goes before it was the user and not the table. */
const NUDGE = 5;
/** How often clients that wait for idleness are told of activity. */
const TELL_MS = 500;
const LOOK_MS = 1000;
/** The event of a finger: slot 4 is 1 as it comes down, 5 which it is. */
const FINGER = 39;

export interface ScreenOptions {
  readonly lock: Pick<ScreenLock, "locked" | "lock" | "take">;
  readonly observed: Pick<ObservedInput, "event" | "touched">;
  /** The Wayland clients' side of it. */
  readonly clients: {
    activeNow(): void;
    keepAwake(on: boolean): void;
    /** Whether one that shows asks for the screen to stay on. */
    ask(): boolean;
    /** Takes the pointer from a program that holds it. */
    freePointer(): void;
    /** A key they do not hear went down or up: what it turns on or off for
     *  good (Caps Lock, the layout) is so for them too. */
    keyTaken(evdev: number, down: boolean, time: number): void;
    /** What they hold, they let go of. */
    letGo(): void;
  };
  readonly now?: () => number;
}

export interface Screen extends DesktopScreen, StayAwake {
  /** Takes an event of the window's, or leaves it to the desktop. */
  take(event: Pick<NativeSkiaEvent, "values" | "text">): boolean;
  lockChanged(locked: boolean): void;
  dispose(): void;
}

export function createScreen(options: ScreenOptions): Screen {
  const { lock, observed, clients } = options;
  const now = options.now ?? (() => performance.now());
  let toldAt = -Infinity;
  let travelled = 0;
  /** The text of a key that only took the saver away. */
  let spent = false;
  /** The keys that went down since the screen was locked, or unlocked. */
  const pressed = new Set<number>();
  /** The text of a held key that is not among them. */
  let stale = false;
  /** Fingers that only took the saver away: theirs is nothing else. */
  const spentFingers = new Set<number>();
  let holds = 0;
  let releaseSaver: (() => void) | null = null;
  let lockTimer: ReturnType<typeof setTimeout> | undefined;

  const hold = () => {
    holds++;
    if (holds === 1) {
      releaseSaver = holdSaver();
      clients.keepAwake(true);
    }
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      holds--;
      if (holds) return;
      releaseSaver?.();
      releaseSaver = null;
      clients.keepAwake(false);
    };
  };

  const unfollow = screensaverActive.on((playing) => {
    clearTimeout(lockTimer);
    travelled = 0;
    if (playing) clients.freePointer();
    if (playing && !lock.locked() && getConfig().locks)
      lockTimer = setTimeout(() => {
        if (screensaverActive.get()) lock.lock();
      }, LOCK_AFTER_MS);
  });
  let asked: (() => void) | null = null;
  const look = setInterval(() => {
    const wanted = clients.ask();
    if (wanted && !asked) asked = hold();
    else if (!wanted && asked) {
      asked();
      asked = null;
    }
  }, LOOK_MS);

  /** Whether the event is the user's doing. */
  const touches = (values: NativeSkiaEvent["values"]): boolean => {
    const kind = values[0] ?? 0;
    if (kind === 3 || kind === 5 || kind === 6) return true;
    if (kind === FINGER) return values[4] === 1;
    if (kind !== 2) return false;
    travelled += Math.abs(values[6] ?? 0) + Math.abs(values[7] ?? 0);
    if (travelled < NUDGE) return false;
    travelled = 0;
    return true;
  };

  const isTaken: Screen["take"] = (event) => {
    const { values } = event;
    const kind = values[0] ?? 0;
    const touched = touches(values);
    if (touched && now() - toldAt > TELL_MS) {
      toldAt = now();
      clients.activeNow();
    }
    if (kind === FINGER) {
      const id = values[5] ?? 0;
      if (values[4] === 1) {
        if (screensaverActive.get()) spentFingers.add(id);
        else spentFingers.delete(id);
      }
      if (spentFingers.has(id)) {
        if (values[4] === 1) observed.touched();
        return true;
      }
    }
    if (!lock.locked()) {
      observed.event(event);
      return lock.take(event);
    }
    if (kind === 6) spent = false;
    if (kind === 8 && spent) return true;
    if (touched) {
      const covered = screensaverActive.get();
      // What is done to a locked screen is nobody else's to hear, only that
      // something was.
      observed.touched();
      if (covered) {
        spent = kind === 6;
        if (spent) pressed.delete(values[13] ?? 0);
        return true;
      }
    }
    return lock.take(event);
  };

  return {
    hold,
    lock() {
      lock.lock();
    },
    active: () => screensaverActive.get() || lock.locked(),
    playSaver(id, preview) {
      if (preview) return previewSaver(id);
      activateSaver(id);
      return screensaverActive.get();
    },
    take(event) {
      const [kind, time = 0, evdev = 0, repeat] = [0, 1, 13, 9].map((at) => event.values[at]);
      if (kind === 6) {
        // A key held since before types nothing on the other side of the lock.
        stale = Boolean(repeat) && !pressed.has(evdev);
        if (!stale) pressed.add(evdev);
      } else if (kind === 7) pressed.delete(evdev);
      if (stale && (kind === 6 || kind === 8)) return true;
      const taken = isTaken(event);
      if (taken && (kind === 6 || kind === 7) && !repeat && evdev > 0)
        clients.keyTaken(evdev, kind === 6, time);
      return taken;
    },
    lockChanged(locked) {
      pressed.clear();
      if (locked) {
        clients.freePointer();
        clients.letGo();
      }
      limitSaverWait(locked ? LOCKED_WAIT_SEC : null);
    },
    dispose() {
      clearInterval(look);
      clearTimeout(lockTimer);
      unfollow();
      asked?.();
      limitSaverWait(null);
    },
  };
}
