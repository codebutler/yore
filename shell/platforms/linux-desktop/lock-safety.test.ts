// What a locked screen hears when nobody could see it: the lock and the
// screen's rest together, as the desktop has them.
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { screensaverActive } from "../../../sdk/system/screensaver/internal/active.ts";
import type { LockControl, LockState } from "./lock-state.ts";
import { createScreenLock } from "./lock.ts";
import { openLogin } from "./own-login.ts";
import { createScreen } from "./screen.ts";

const A = 4;
const B = 5;
const ENTER = 40;
/** What a screen reader calls the lock screen, and what is on it. */
const LOCK_ROOT = 900;
const CONTROLS = new Map<number, LockControl>([
  [901, "answer"],
  [902, "ok"],
]);
/** A window of the desktop's, behind it. */
const WINDOW_ROOT = 5;
const READER_PRESS = 20;
const READER_FOCUS = 21;

let folder: string;
let shown: LockState | null;
let checked: string[];
let dark: boolean;
let lock: ReturnType<typeof createScreenLock>;
let screen: ReturnType<typeof createScreen>;

/** Sends one event as the window does. */
function send(kind: number, key: number, text = "", repeat = 0): boolean {
  const values = new Float64Array(20);
  values[0] = kind;
  if (kind !== 8) {
    values[6] = key === ENTER ? 13 : key + 93;
    values[7] = key;
    values[13] = key + 26;
    values[9] = repeat;
  }
  return screen.take({ values, text });
}
/** What a screen reader does to a widget of a root, or to an editor. */
function read(kind: number, root: number, widget: number, text = ""): boolean {
  const values = new Float64Array(20);
  values.set([kind, root, widget]);
  return screen.take({ values, text });
}
/** Types a letter: the key, its text, and the key let go. */
function type(key: number, letter: string) {
  send(6, key);
  send(8, key, letter);
  send(7, key);
}

beforeEach(() => {
  jest.useFakeTimers();
  folder = mkdtempSync(join(tmpdir(), "yore-lock-"));
  shown = null;
  checked = [];
  dark = false;
  lock = createScreenLock({
    mark: openLogin(folder, undefined).lock,
    open: () => ({
      root: LOCK_ROOT,
      show: (state) => (shown = state),
      at: () => null,
      control: (widget) => CONTROLS.get(widget) ?? null,
      close() {},
    }),
    check(password) {
      checked.push(password);
      return Promise.resolve({ right: false });
    },
    changed: (locked) => {
      screen.lockChanged(locked);
    },
  });
  screen = createScreen({
    lock,
    observed: {
      event() {},
      // As the saver's policy does with the user's doing.
      touched: () => {
        screensaverActive.set(false);
      },
    },
    clients: {
      activeNow() {},
      keepAwake() {},
      ask: () => null,
      freePointer() {},
      keyTaken() {},
      letGo() {},
      lockChanged() {},
    },
    rest: {
      darken: (on) => (dark = on),
      isLit: () => !dark,
      isOnBattery: () => false,
      doze() {},
    },
    now: () => Date.now(),
  });
});
afterEach(() => {
  screen.dispose();
  lock.dispose();
  screensaverActive.set(false);
  jest.useRealTimers();
  rmSync(folder, { recursive: true, force: true });
});

/** Nobody touches it until the screens are off and it is locked. */
function leave() {
  jest.advanceTimersByTime(12 * 60_000);
  expect(dark).toBe(true);
  expect(lock.locked()).toBe(true);
}

test("the key that lights a dark screen is not typed, and the next one is", () => {
  leave();
  type(A, "a");
  expect(dark).toBe(false);
  expect(shown?.typed).toBe(0);
  type(B, "b");
  expect(shown?.typed).toBe(1);
});

test("a key held on a dark screen types nothing, however long", () => {
  leave();
  send(6, A);
  send(8, A, "a");
  for (let again = 0; again < 5; again++) {
    send(6, A, "", 1);
    send(8, A, "a");
  }
  send(7, A);
  expect(shown?.typed).toBe(0);
});

test("Enter on a dark screen tries nothing", () => {
  leave();
  send(6, ENTER);
  send(6, ENTER, "", 1);
  send(7, ENTER);
  expect(checked).toEqual([]);
  expect(shown?.mode).toBe("waiting");
});

test("nor does what takes a saver from a locked screen", () => {
  lock.lock();
  screensaverActive.set(true);
  send(6, A);
  send(8, A, "a");
  send(6, A, "", 1);
  send(8, A, "a");
  send(7, A);
  expect(screensaverActive.get()).toBe(false);
  expect(shown?.typed).toBe(0);
  screensaverActive.set(true);
  send(6, ENTER);
  send(7, ENTER);
  expect(checked).toEqual([]);
  type(B, "b");
  expect(shown?.typed).toBe(1);
});

test("a screen reader edits, presses and focuses nothing behind a locked screen", () => {
  for (const kind of [17, 18, 19, READER_PRESS, READER_FOCUS])
    expect(read(kind, WINDOW_ROOT, 902, "x")).toBe(false);
  lock.lock();
  for (const kind of [17, 18, 19, READER_PRESS, READER_FOCUS])
    expect(read(kind, WINDOW_ROOT, 902, "x")).toBe(true);
  expect(shown?.typed).toBe(0);
  expect(shown?.focus).toBe("answer");
  expect(checked).toEqual([]);
});

test("nor edits what the lock screen has, but presses and focuses there", () => {
  lock.lock();
  for (const kind of [17, 18, 19]) expect(read(kind, LOCK_ROOT, 901, "x")).toBe(true);
  expect(shown?.typed).toBe(0);
  expect(read(READER_FOCUS, LOCK_ROOT, 902)).toBe(true);
  expect(shown?.focus).toBe("ok");
  expect(checked).toEqual([]);
  expect(read(READER_PRESS, LOCK_ROOT, 901)).toBe(true);
  expect(shown?.focus).toBe("answer");
  expect(read(READER_PRESS, LOCK_ROOT, 77)).toBe(true);
  expect(checked).toEqual([]);
  expect(read(READER_PRESS, LOCK_ROOT, 902)).toBe(true);
  expect(checked).toEqual([""]);
});

test("nor does it reach what is under a saver, or on a dark screen", () => {
  screensaverActive.set(true);
  for (const kind of [17, 18, 19, READER_PRESS, READER_FOCUS])
    expect(read(kind, WINDOW_ROOT, 902)).toBe(true);
  expect(screensaverActive.get()).toBe(true);
  lock.lock();
  expect(read(READER_PRESS, LOCK_ROOT, 902)).toBe(true);
  expect(checked).toEqual([]);
  lock.unlock();
  screensaverActive.set(false);
  dark = true;
  expect(read(READER_PRESS, WINDOW_ROOT, 902)).toBe(true);
  expect(dark).toBe(true);
});

test("a locked screen keeps every kind of event but what is said of the computer", () => {
  const passed = () => {
    const kinds = [];
    for (let kind = 10; kind < 100; kind++) if (!read(kind, 0, 0)) kinds.push(kind);
    return kinds;
  };
  expect(passed()).toHaveLength(90);
  lock.lock();
  // The seat, the screens, the end, and a keyboard nobody has said yes to.
  expect(passed()).toEqual([10, 11, 12, 37, 41]);
  expect(shown?.typed).toBe(0);
  expect(checked).toEqual([]);
});
