import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import { screensaverActive } from "../../../sdk/system/screensaver/internal/active.ts";
import {
  bindInputObservers,
  onGlobalPointerPosition,
  onIdleResetActivity,
} from "../../../sdk/platform/input.ts";
import { bindTestStorage } from "../../../sdk/platform/storage-test-fixture.ts";
import { screenReaderOn } from "../../../sdk/system/screen-reader.ts";
import { observeInput } from "../observed-input.ts";
import { createRemoteInput } from "./remote-input.ts";
import { createScreen, type Screen, type ScreenOptions } from "./screen.ts";
import { createVisitorGate } from "./visitor-gate.ts";

let screen: Screen;
let locked: boolean;
let asked: { who: string; why: string } | null;
let calls: string[];
let options: ScreenOptions;
let dark: boolean;
/** Since when a picture is on the screens. */
let picture: number | null;
/** What it said of the dark, each time that changed. */
let darks: boolean[];
/** Whether the keys are a screen reader's. */
let read: boolean;
let releaseStorage: () => void;

const event = (kind: number, dx = 0) => {
  const values = new Float64Array(20);
  values[0] = kind;
  values[6] = dx;
  return { values, text: "" } as Pick<NativeSkiaEvent, "values" | "text">;
};

beforeEach(() => {
  jest.useFakeTimers();
  locked = false;
  asked = null;
  calls = [];
  dark = false;
  picture = Date.now();
  darks = [];
  read = false;
  releaseStorage = bindTestStorage(new Map());
  options = {
    readerKeys: { take: () => read },
    rest: {
      darken(on) {
        dark = on;
        picture = on ? null : Date.now();
        calls.push(on ? "dark" : "lit");
      },
      isLit: () => !dark,
      shownSince: () => picture,
      isOnBattery: () => false,
      doze: () => {},
    },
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
      letGo: () => calls.push("keys let go"),
      lockChanged: (on) => calls.push(on ? "no keyboard" : "the keyboard back"),
      keyTaken: (evdev, down) => calls.push(`${String(evdev)} ${down ? "down" : "up"}, unheard`),
    },
    darkChanged: () => void darks.push(screen.isDark()),
    power: (over) => calls.push(over ? "power, locked" : "power"),
    now: () => Date.now(),
  };
  screen = createScreen(options);
});
afterEach(() => {
  screensaverActive.set(false);
  screen.dispose();
  releaseStorage();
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
  // A key held while it is locked types nothing more.
  expect(calls).toEqual([
    "pointer free",
    "pointer free",
    "keys let go",
    "no keyboard",
    "the keyboard back",
  ]);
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

test("a program that shows a movie keeps the screen on while it asks", () => {
  asked = { who: "Films", why: "" };
  jest.advanceTimersByTime(1000);
  const changes: number[] = [];
  screen.onHolders(() => changes.push(screen.holders().length));
  const release = screen.hold({ who: "Player", why: "Playing" });
  expect(screen.holders().map(({ who }) => who)).toEqual(["Films", "Player"]);
  asked = null;
  jest.advanceTimersByTime(1000);
  expect(calls).toEqual(["stay on"]);
  release();
  release();
  expect(calls).toEqual(["stay on", "may go off"]);
  expect(changes).toEqual([2, 1, 0]);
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

test("a program that uses the desktop does not keep the saver away, nor lights the screen", () => {
  const observed = observeInput({ background: () => true, inText: () => false });
  const unbind = bindInputObservers(observed.observers);
  let resets = 0;
  let moves = 0;
  const unwatch = [
    onIdleResetActivity(() => void resets++),
    onGlobalPointerPosition(() => void moves++),
  ];
  const mine = createScreen({ ...options, observed });
  const move = { ...event(2, 80), person: false };
  try {
    calls = [];
    mine.take(move);
    mine.take({ ...event(6), person: false });
    expect(resets).toBe(0);
    expect(calls).not.toContain("active");
    // It is seen like any other: a wallpaper follows the pointer.
    expect(moves).toBe(1);
    mine.take({ ...move, person: true });
    expect(resets).toBe(1);
    mine.take(event(2, 80));
    expect(resets).toBe(2);
  } finally {
    mine.dispose();
    for (const stop of unwatch) stop();
    unbind();
  }
});

test("a held key types only where it was pressed: on the locked screen, or off it", () => {
  const key = (kind: number, evdev: number, repeat = 0) => {
    const made = event(kind);
    made.values[13] = evdev;
    made.values[9] = repeat;
    return made;
  };
  const typed = (evdev: number, repeat = 0) => [
    screen.take(key(6, evdev, repeat)),
    screen.take(event(8)),
  ];
  const lock = (on: boolean) => {
    locked = on;
    screen.lockChanged(on);
    calls = [];
  };
  expect(typed(30)).toEqual([false, false]);
  expect(typed(30, 1)).toEqual([false, false]);
  lock(true);
  // Still down from before: no part of the password.
  typed(30, 1);
  expect(calls).toEqual([]);
  typed(31);
  typed(31, 1);
  expect(calls.filter((call) => call.startsWith("password"))).toEqual([
    "password 6",
    "password 8",
    "password 6",
    "password 8",
  ]);
  // The Return that unlocked it opens nothing on the desktop.
  typed(28);
  lock(false);
  expect(typed(28, 1)).toEqual([true, true]);
  screen.take(key(7, 28));
  expect(typed(28)).toEqual([false, false]);
  // Nor is the key that only took the saver away typed by being held.
  lock(true);
  screensaverActive.set(true);
  typed(32);
  screensaverActive.set(false);
  calls = [];
  typed(32, 1);
  expect(calls).toEqual([]);
});

test("the key that lights a dark screen types nothing, and the next one does", () => {
  jest.advanceTimersByTime(600_000);
  expect(calls).toEqual(["dark"]);
  const key = (kind: number) => {
    const made = event(kind);
    made.values[13] = 30;
    return made;
  };
  expect([6, 8, 7].map((kind) => screen.take(key(kind)))).toEqual([true, true, true]);
  expect(calls).toContain("lit");
  expect(calls.filter((call) => call.startsWith("heard"))).toEqual([]);
  expect([6, 8, 7].map((kind) => screen.take(key(kind)))).toEqual([false, false, false]);
});

test("held, it says itself again, and none of it is anybody's", () => {
  const key = (kind: number, repeat: number) => {
    const made = event(kind);
    made.values[13] = 111;
    made.values[9] = repeat;
    return made;
  };
  const held = () =>
    [key(6, 0), key(8, 0), key(6, 1), key(8, 0), key(6, 1)].map((each) => screen.take(each));
  jest.advanceTimersByTime(600_000);
  expect(held()).toEqual([true, true, true, true, true]);
  screen.take(key(7, 0));
  // Over a locked screen's saver, nothing of it is typed into the password.
  locked = true;
  screensaverActive.set(true);
  screen.take(key(6, 0));
  screensaverActive.set(false);
  calls.length = 0;
  screen.take(key(6, 1));
  screen.take(key(8, 0));
  expect(calls).toEqual([]);
  screen.take(key(7, 0));
  screen.take(key(6, 0));
  expect(calls).toContain("password 6");
});

test("the power key is the desktop's: no program hears it, and one that woke it does no more", () => {
  const key = (kind: number, repeat = 0) => {
    const made = event(kind);
    made.values[13] = 116;
    made.values[9] = repeat;
    return screen.take(made);
  };
  const said = () => calls.filter((call) => call.startsWith("power"));
  expect([key(6), key(6, 1), key(7)]).toEqual([true, true, true]);
  expect(said()).toEqual(["power"]);
  locked = true;
  key(6);
  key(7);
  expect(said()).toEqual(["power", "power, locked"]);
  screen.sleeping();
  key(6);
  screen.awake();
  key(6);
  expect(said()).toHaveLength(2);
  jest.advanceTimersByTime(2000);
  key(6);
  expect(said()).toHaveLength(3);
  // It never slept, and nobody said so.
  screen.sleeping();
  jest.advanceTimersByTime(30_000);
  key(6);
  expect(said()).toHaveLength(4);
  // Under a dark screen it only lights it.
  jest.advanceTimersByTime(600_000);
  key(6);
  expect(said()).toHaveLength(4);
});

test("the dark is told of as it comes and goes, and a program does not end it", () => {
  jest.advanceTimersByTime(600_000);
  expect(darks).toEqual([true]);
  screen.take({ ...event(6), person: false });
  expect(darks).toEqual([true]);
  screen.take({ ...event(6), person: true });
  expect(darks).toEqual([true, false]);
});

test("a question lights the dark, and is no sign of anybody", () => {
  jest.advanceTimersByTime(600_000);
  calls = [];
  screen.light();
  expect([darks, calls]).toEqual([[true, false], ["lit"]]);
  // A press before the picture was there to be read was to light them.
  picture = null;
  expect([screen.take(event(3)), screen.take(event(4))]).toEqual([true, true]);
  expect([screen.take(event(6)), screen.take(event(8))]).toEqual([true, true]);
  picture = Date.now();
  const finger = event(39);
  finger.values[4] = 1;
  expect(screen.take(finger)).toBe(true);
  expect(calls.filter((call) => call.startsWith("heard"))).toEqual([]);
  jest.advanceTimersByTime(1000);
  // The next one answers.
  expect(screen.take(event(3))).toBe(false);
  jest.advanceTimersByTime(599_000);
  calls = [];
  jest.advanceTimersByTime(1000);
  expect(calls).toEqual(["dark"]);
  screen.light();
  jest.advanceTimersByTime(60_000);
  expect(calls).toContain("lock");
});

test("so with a press, and with a locked screen's password", () => {
  jest.advanceTimersByTime(600_000);
  expect(screen.take(event(3))).toBe(true);
  expect(screen.take(event(4))).toBe(true);
  expect(screen.take(event(3))).toBe(false);
  jest.advanceTimersByTime(660_000);
  expect(calls).toContain("lock");
  screen.take(event(6));
  screen.take(event(8));
  expect(calls.filter((call) => call.startsWith("password"))).toEqual([]);
  screen.take(event(6));
  screen.take(event(8));
  expect(calls).toContain("password 8");
});

test("a movie keeps the screen lit", () => {
  asked = { who: "Films", why: "" };
  jest.advanceTimersByTime(3_000_000);
  expect(calls).not.toContain("dark");
});

test("a screen reader's keys are not the desktop's, nor the password's", () => {
  const key = (kind: number, itsOwn = false) => {
    const { values, text } = event(kind);
    values[5] = itsOwn ? 1 : 0;
    values[13] = 58;
    return screen.take({ values, text });
  };
  const unheard = () => calls.splice(0).filter((call) => /unheard|heard|password/.test(call));
  read = true;
  for (const lockedNow of [false, true]) {
    locked = lockedNow;
    calls.length = 0;
    expect(key(6)).toBe(true);
    expect(key(8)).toBe(true);
    expect(key(7)).toBe(true);
    // Num Lock with the reader's key held is still Num Lock for the programs.
    expect(unheard()).toEqual(["58 down, unheard", "58 up, unheard"]);
    // Caps Lock as the reader's own key locks nothing anywhere.
    expect(key(6, true)).toBe(true);
    expect(key(7, true)).toBe(true);
    expect(unheard()).toEqual([]);
  }
});

test("Super+Alt+S switches the screen reader, at the lock too", () => {
  const press = (kind: number) => {
    const { values, text } = event(kind);
    values[6] = "s".charCodeAt(0);
    values[7] = 22;
    // Alt and Super.
    values[8] = 2 | 8;
    values[13] = 31;
    return screen.take({ values, text });
  };
  expect(press(6)).toBe(true);
  expect(press(7)).toBe(true);
  expect(screenReaderOn()).toBe(true);
  locked = true;
  expect(press(6)).toBe(true);
  expect(screenReaderOn()).toBe(false);
  expect(calls.some((call) => call.startsWith("password"))).toBe(false);
});
