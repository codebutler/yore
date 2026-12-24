// What a locked screen hears when nobody could see it: the lock and the
// screen's rest together, as the desktop has them.
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { screensaverActive } from "../../../sdk/system/screensaver/internal/active.ts";
import type { LockState } from "./lock-state.ts";
import { createScreenLock } from "./lock.ts";
import { openLogin } from "./own-login.ts";
import { createScreen } from "./screen.ts";

const A = 4;
const B = 5;
const ENTER = 40;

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
    open: () => ({ show: (state) => (shown = state), at: () => null, close() {} }),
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
      ask: () => false,
      freePointer() {},
      keyTaken() {},
      letGo() {},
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
