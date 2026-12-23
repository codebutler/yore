import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import { screensaverActive } from "../../../sdk/system/screensaver/internal/active.ts";
import { bindInputObservers, onIdleResetActivity } from "../../../sdk/platform/input.ts";
import { observeInput } from "../observed-input.ts";
import { createRemoteInput } from "./remote-input.ts";
import { createScreen, type Screen, type ScreenOptions } from "./screen.ts";
import { createVisitorGate } from "./visitor-gate.ts";

let screen: Screen;
let locked: boolean;
let asked: boolean;
let calls: string[];
let options: ScreenOptions;

const event = (kind: number, dx = 0) => {
  const values = new Float64Array(20);
  values[0] = kind;
  values[6] = dx;
  return { values, text: "" } as Pick<NativeSkiaEvent, "values" | "text">;
};

beforeEach(() => {
  jest.useFakeTimers();
  locked = false;
  asked = false;
  calls = [];
  options = {
    lock: {
      locked: () => locked,
      lock() {
        locked = true;
        calls.push("lock");
      },
      take: ({ values }) => {
        if (locked) calls.push(`password ${String(values[0])}`);
        return locked;
      },
    },
    observed: {
      event: ({ values }) => calls.push(`heard ${String(values[0])}`),
      touched: () => calls.push("touched"),
    },
    clients: {
      activeNow: () => calls.push("active"),
      keepAwake: (on) => calls.push(on ? "stay on" : "may go off"),
      ask: () => asked,
      freePointer: () => calls.push("pointer free"),
      keyTaken: (evdev, down) => calls.push(`${String(evdev)} ${down ? "down" : "up"}, unheard`),
    },
    now: () => 0,
  };
  screen = createScreen(options);
});
afterEach(() => {
  screensaverActive.set(false);
  screen.dispose();
  jest.useRealTimers();
});

test("a saver that has played a minute locks the screen, and one touched before does not", () => {
  screensaverActive.set(true);
  jest.advanceTimersByTime(59_000);
  screensaverActive.set(false);
  jest.advanceTimersByTime(5000);
  expect(calls).not.toContain("lock");
  screensaverActive.set(true);
  jest.advanceTimersByTime(60_000);
  expect(calls).toContain("lock");
});

test("a saver and the lock screen take the pointer from the program that holds it", () => {
  screensaverActive.set(true);
  expect(calls).toEqual(["pointer free"]);
  screensaverActive.set(false);
  screen.lockChanged(true);
  screen.lockChanged(false);
  expect(calls).toEqual(["pointer free", "pointer free"]);
});

test("over a locked screen the first key only takes the saver away", () => {
  locked = true;
  screensaverActive.set(true);
  expect(screen.take(event(6))).toBe(true);
  screensaverActive.set(false);
  // The letter that key made is not part of the password.
  expect(screen.take(event(8))).toBe(true);
  expect(calls).toEqual(["pointer free", "active", "touched"]);
  screen.take(event(6));
  screen.take(event(8));
  expect(calls).toEqual([
    "pointer free",
    "active",
    "touched",
    "touched",
    "password 6",
    "password 8",
  ]);
});

test("what is typed on a locked screen is told to nobody", () => {
  locked = true;
  screen.take(event(6));
  screen.take(event(8));
  expect(calls.filter((call) => call.startsWith("heard"))).toEqual([]);
});

test("programs keep up with Caps Lock on a locked screen", () => {
  const caps = (kind: number, repeat = 0) => {
    const made = event(kind);
    made.values[13] = 58;
    made.values[9] = repeat;
    return made;
  };
  screen.take(caps(6));
  screen.take(caps(7));
  expect(calls.filter((call) => call.startsWith("58"))).toEqual([]);
  locked = true;
  calls.length = 0;
  screen.take(caps(6));
  screen.take(caps(6, 1));
  screen.take(caps(7));
  expect(calls.filter((call) => call.startsWith("58"))).toEqual([
    "58 down, unheard",
    "58 up, unheard",
  ]);
});

test("a table that is knocked does not wake it", () => {
  locked = true;
  screensaverActive.set(true);
  screen.take(event(2, 1));
  screen.take(event(2, 1));
  expect(calls).not.toContain("touched");
  screen.take(event(2, 4));
  expect(calls).toContain("touched");
});

test("a program that shows a film keeps the screen on while it asks", () => {
  asked = true;
  jest.advanceTimersByTime(1000);
  const release = screen.hold();
  asked = false;
  jest.advanceTimersByTime(1000);
  expect(calls).toEqual(["stay on"]);
  release();
  release();
  expect(calls).toEqual(["stay on", "may go off"]);
});

const finger = (phase: number, id = 0) => {
  const made = event(39);
  made.values[4] = phase;
  made.values[5] = id;
  return made;
};

test("a finger is the user's doing, and the one that takes a saver away does nothing more", () => {
  expect(screen.take(finger(1))).toBe(false);
  expect(calls).toEqual(["active", "heard 39"]);
  screensaverActive.set(true);
  expect(screen.take(finger(1, 3))).toBe(true);
  screensaverActive.set(false);
  expect(screen.take(finger(2, 3))).toBe(true);
  expect(screen.take(finger(3, 3))).toBe(true);
  expect(screen.take(finger(1, 3))).toBe(false);
});

test("whoever uses the desktop from afar keeps the saver away, as whoever sits here does", () => {
  const observed = observeInput({ background: () => true, inText: () => false });
  const unbind = bindInputObservers(observed.observers);
  let resets = 0;
  const unwatch = onIdleResetActivity(() => void resets++);
  const mine = createScreen({ ...options, observed });
  const remote = createRemoteInput({
    gate: createVisitorGate({ away: () => locked }),
    area: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    wake() {},
    ended() {},
  });
  const acts = () => {
    calls = [];
    resets = 0;
    for (const each of remote.events()) if (each) mine.take(each);
    return [resets > 0, calls.includes("active")];
  };
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const move = (x: number) => {
    remote.input.pointer({ type: "move", x, y: 9, buttons: 0, pointerId: 1, modifiers });
  };
  try {
    remote.start();
    // A mouse that only moves is someone too.
    move(10);
    move(80);
    expect(acts()).toEqual([true, true]);
    expect(acts()).toEqual([false, false]);
    remote.stop();
    move(300);
    expect(acts()).toEqual([false, false]);
  } finally {
    remote.dispose();
    mine.dispose();
    unwatch();
    unbind();
  }
});
