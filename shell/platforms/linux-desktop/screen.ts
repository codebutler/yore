// The screen when nobody is at it: a saver plays once the desktop has been
// idle, and one that has played for a minute locks the screen behind it. A
// locked screen shows a saver too, over the password; the first touch takes
// that away and is spent on it. Later the screen goes off (rest.ts); what
// lights it again is spent on that. No saver starts on a screen that is off.
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import { screensaverActive } from "../../../sdk/system/screensaver/internal/active.ts";
import {
  activateSaver,
  getConfig,
  holdSaver,
  limitSaverWait,
  previewSaver,
} from "../../../sdk/system/screensaver/internal/policy.ts";
import { screenReaderOn, setScreenReader } from "../../../sdk/system/screen-reader.ts";
import { latinKey } from "../../../sdk/platform/native/latin-keys.ts";
import { POWER_KEY } from "../../../sdk/platform/native/linux/power-key.ts";
import { nativeShortcutModifiers } from "../../../sdk/platform/native/native-sdl-shortcut-key.ts";
import type { KeyMonitor } from "./key-monitor.ts";
import type { ScreenHolder } from "../../../sdk/platform/screen-holders.ts";
import type { DesktopScreen } from "./desktop-service.ts";
import type { ScreenLock } from "./lock.ts";
import type { ObservedInput } from "../observed-input.ts";
import { isOfReader } from "./reader.ts";
import type { SentEvent } from "./remote-input.ts";
import { createRest, type RestOptions } from "./rest.ts";
import type { StayAwake } from "./stay-awake.ts";
import { createTouches, FINGER } from "./touches.ts";

const LOCK_AFTER_MS = 60_000;
/** How soon a saver covers a locked screen. */
const LOCKED_WAIT_SEC = 30;
/** How often clients that wait for idleness are told of activity. */
const TELL_MS = 500;
const LOOK_MS = 1000;
/** Where a US keyboard has the S. */
const KEY_S = 22;
/** Super+Alt+S, wherever the layout has the S: other desktops' too. */
const isReaderToggle = (values: NativeSkiaEvent["values"]): boolean => {
  const { shift, ctrl, alt, meta } = nativeShortcutModifiers(values[8] ?? 0);
  if (!alt || !meta || ctrl || shift) return false;
  const code = values[6] ?? 0;
  const key = values[7] ?? 0;
  return (
    code <= 0x10ffff &&
    latinKey(String.fromCodePoint(code), key, key === KEY_S ? "KeyS" : "").toLowerCase() === "s"
  );
};

/** How long after it slept the power key may be the one that woke it. */
const WOKEN_MS = 2000;
/** The longest logind waits for the programs before it sleeps, and then some. */
const FALLING_ASLEEP_MS = 30_000;

export interface ScreenOptions {
  readonly lock: Pick<ScreenLock, "locked" | "lock" | "take">;
  readonly observed: Pick<ObservedInput, "event" | "touched">;
  /** The Wayland clients' side of it. */
  readonly clients: {
    activeNow(): void;
    keepAwake(on: boolean): void;
    /** One that shows and asks for the screen to stay on. */
    ask(): ScreenHolder | null;
    /** Takes the pointer from a program that holds it. */
    freePointer(): void;
    /** A key they do not hear went down or up: what it turns on or off for
     *  good (Caps Lock, the layout) is so for them too. */
    keyTaken(evdev: number, down: boolean, time: number): void;
    /** What they hold, they let go of. */
    letGo(): void;
    /** Nobody has the keyboard until it opens again. */
    lockChanged(locked: boolean): void;
  };
  /** The computer's screens and sleep, where they are this desktop's. */
  readonly rest?: Omit<RestOptions, "isHeld" | "lock" | "now">;
  /** The desktop turned the screens off, or they are lit again. */
  readonly darkChanged?: () => void;
  /** The screen reader's keys, where one runs on this desktop: Super+Alt+S
   *  switches it there. */
  readonly readerKeys?: Pick<KeyMonitor, "take">;
  /** The power key was pressed, over a locked screen or the desktop. */
  readonly power?: (locked: boolean) => void;
  readonly now?: () => number;
}

/** One of the window's, or what somebody or something sent. */
type ScreenEvent = Pick<SentEvent, "values" | "text" | "person">;

export interface Screen extends DesktopScreen, StayAwake {
  /** Takes an event of the window's, or leaves it to the desktop. */
  take(event: ScreenEvent): boolean;
  lockChanged(locked: boolean): void;
  /** Somebody is there, though the window heard no key or press of theirs. */
  here(): void;
  /** Lights the screens for a question to whoever is here, which is no sign
   *  that somebody is. */
  light(): void;
  /** Whether the desktop has the screens off, for want of a user. */
  isDark(): boolean;
  /** The computer is about to sleep. */
  sleeping(): void;
  /** The computer slept and is awake again: as if somebody touched it. */
  awake(): void;
  dispose(): void;
}

export function createScreen(options: ScreenOptions): Screen {
  const { lock, observed, clients } = options;
  const now = options.now ?? (() => performance.now());
  let toldAt = -Infinity;
  const touches = createTouches();
  /** The text of a key that only took the saver away. */
  let spent = false;
  /** The keys that went down since the screen was locked, or unlocked. */
  const pressed = new Set<number>();
  /** The text of a held key that is not among them. */
  let stale = false;
  /** Fingers that only took the saver away: theirs is nothing else. */
  const spentFingers = new Set<number>();
  /** The key and the button that only lit the screen, until they go up. */
  let spentKey = -1;
  let spentButton = -1;
  /** The key that took a saver away. */
  let dismissed = -1;
  /** Until when the power key only woke the computer. */
  let wokenUntil = -Infinity;
  const holds = new Set<ScreenHolder>();
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of listeners) listener();
  };
  let releaseSaver: (() => void) | null = null;
  let lockTimer: ReturnType<typeof setTimeout> | undefined;

  let releaseDark: (() => void) | null = null;
  /** No saver starts while nobody can see it. */
  const heedDark = () => {
    const isDark = rest?.isDark() ?? false;
    if (isDark === (releaseDark !== null)) return;
    if (isDark) releaseDark = holdSaver();
    else {
      releaseDark?.();
      releaseDark = null;
    }
    options.darkChanged?.();
  };
  /** True when all it did was light the screens. */
  const touch = () => {
    const lit = rest?.touched() ?? false;
    heedDark();
    return lit;
  };

  const here = () => {
    clients.activeNow();
    touch();
    observed.touched();
  };
  const hold = (by: ScreenHolder) => {
    const mine = { ...by };
    holds.add(mine);
    tell();
    if (holds.size === 1) {
      releaseSaver = holdSaver();
      clients.keepAwake(true);
    }
    return () => {
      if (!holds.delete(mine)) return;
      tell();
      if (holds.size) return;
      releaseSaver?.();
      releaseSaver = null;
      clients.keepAwake(false);
    };
  };

  const unfollow = screensaverActive.on((playing) => {
    clearTimeout(lockTimer);
    touches.forget();
    if (playing) clients.freePointer();
    if (playing && !lock.locked() && getConfig().locks)
      lockTimer = setTimeout(() => {
        if (screensaverActive.get()) lock.lock();
      }, LOCK_AFTER_MS);
  });
  let asked: (() => void) | null = null;
  const look = setInterval(() => {
    const wanted = clients.ask();
    if (wanted && !asked) asked = hold(wanted);
    else if (!wanted && asked) {
      asked();
      asked = null;
    }
    rest?.look();
    heedDark();
  }, LOOK_MS);
  const rest = options.rest
    ? createRest({
        ...options.rest,
        isHeld: () => holds.size > 0,
        lock() {
          if (getConfig().locks && !lock.locked()) lock.lock();
        },
        now,
      })
    : null;

  const isTaken: Screen["take"] = (event) => {
    const { values } = event;
    const kind = values[0] ?? 0;
    // Nobody asks for what is under a saver, or on a dark screen: not to light
    // it either.
    if (isOfReader(kind) && (screensaverActive.get() || options.rest?.isLit() === false))
      return true;
    // What a program sends is nobody at the computer: the screen saver, the
    // lock and the dark come all the same.
    const byProgram = event.person === false;
    const touched = !byProgram && touches.is(values);
    if (touched && now() - toldAt > TELL_MS) {
      toldAt = now();
      clients.activeNow();
    }
    // A key that is held says itself again: that is no more than it was.
    if (kind === 6 && values[9] && (spentKey === values[13] || dismissed === values[13])) {
      spent = true;
      return true;
    }
    if (kind === 6) {
      spent = false;
      dismissed = screensaverActive.get() ? (values[13] ?? -1) : -1;
    }
    if (kind === 8 && spent) return true;
    else if (kind === 7 && spentKey === values[13]) {
      spentKey = -1;
      return true;
    } else if (kind === 4 && spentButton === values[4]) {
      spentButton = -1;
      return true;
    }
    // What is pressed before the picture is there, or could be read, was meant
    // for the dark too, not for what lies under it.
    const isBlind = () =>
      kind === 6
        ? rest?.isBlind("key")
        : (kind === 3 || kind === FINGER) && rest?.isBlind("pointer");
    // A saver under a dark screen goes too, below.
    if (touched && (touch() || isBlind()) && !screensaverActive.get()) {
      observed.touched();
      spent = kind === 6;
      if (kind === 6) spentKey = values[13] ?? -1;
      else if (kind === 3) spentButton = values[4] ?? -1;
      else if (kind === FINGER) spentFingers.add(values[5] ?? 0);
      return true;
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
    if ((kind === 6 || kind === 7) && values[13] === POWER_KEY && !screensaverActive.get()) {
      observed.touched();
      if (kind === 6 && !values[9] && now() >= wokenUntil) options.power?.(lock.locked());
      return true;
    }
    // It is read to at the lock and over a saver too, and hears what goes up
    // whatever covers the screen by then.
    if (options.readerKeys && (kind === 7 || !screensaverActive.get())) {
      const toggles = kind === 6 && isReaderToggle(values);
      if (toggles) {
        spentKey = values[13] ?? -1;
        setScreenReader(!screenReaderOn());
      }
      if (toggles || options.readerKeys.take(event)) {
        observed.touched();
        spent = kind === 6;
        return true;
      }
    }
    if (!lock.locked()) {
      observed.event(event, byProgram);
      return lock.take(event);
    }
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
    isDark: () => rest?.isDark() ?? false,
    holders: () => [...holds],
    onHolders(changed) {
      listeners.add(changed);
      return () => {
        listeners.delete(changed);
      };
    },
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
      // The reader's own key changed nothing here, so it does for nobody.
      const forReader = (kind === 6 || kind === 7) && event.values[5] === 1;
      const taken = isTaken(event) || forReader;
      if (taken && !forReader && (kind === 6 || kind === 7) && !repeat && evdev > 0)
        clients.keyTaken(evdev, kind === 6, time);
      return taken;
    },
    lockChanged(locked) {
      pressed.clear();
      if (locked) {
        clients.freePointer();
        clients.letGo();
      }
      clients.lockChanged(locked);
      limitSaverWait(locked ? LOCKED_WAIT_SEC : null);
    },
    here,
    light() {
      rest?.light();
      heedDark();
    },
    sleeping() {
      // Whoever says "awake" may be gone by then, and the key with it.
      wokenUntil = now() + FALLING_ASLEEP_MS;
    },
    awake() {
      wokenUntil = now() + WOKEN_MS;
      here();
    },
    dispose() {
      clearInterval(look);
      clearTimeout(lockTimer);
      unfollow();
      asked?.();
      releaseDark?.();
      limitSaverWait(null);
    },
  };
}
