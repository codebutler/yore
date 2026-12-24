import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { DesktopKeySample } from "../../../sdk/platform/desktop-input-routing.ts";
import {
  mapSdlShortcutKey,
  sdlKeyOf,
} from "../../../sdk/platform/native/native-sdl-shortcut-key.ts";
import { EVDEV_CODES } from "./evdev-codes.ts";
import {
  bothInputs,
  createRemoteInput,
  isComposed,
  toldSize,
  type RemoteInput,
} from "./remote-input.ts";
import { createVisitorGate, type VisitorGate } from "./visitor-gate.ts";

const NONE = { shift: false, alt: false, ctrl: false, meta: false };
let away: boolean;
let ended: number;
let gate: VisitorGate;
let remote: RemoteInput;
beforeEach(() => {
  jest.useFakeTimers();
  away = false;
  ended = 0;
  gate = createVisitorGate({ away: () => away });
  remote = createRemoteInput({
    gate,
    area: () => ({ left: 100, top: 50, width: 800, height: 600 }),
    wake() {},
    ended: () => void ended++,
  });
  remote.start();
});
afterEach(() => {
  remote.dispose();
  jest.useRealTimers();
});

const KINDS: Record<number, string> = {
  2: "to",
  3: "press",
  4: "release",
  5: "wheel",
  6: "down",
  7: "up",
  8: "text",
  9: "preedit",
  39: "finger",
};
/** What came of it, each event as its name and what matters of it. */
const heard = (each?: () => void) =>
  Array.from(remote.events(), (event) => {
    each?.();
    if (!event) return "taken back";
    const [kind = 0, , x, y, a, id] = event.values;
    const name = String(KINDS[kind]);
    if (kind === 8 || kind === 9) return `${name} ${event.text}`;
    if (kind === 6 || kind === 7)
      return `${name} ${String(event.values[13])}${event.values[9] ? " again" : ""}`;
    if (kind === 5) return `${name} ${String(event.values[10])},${String(event.values[11])}`;
    if (kind === 39) return `${name} ${String(id)} phase ${String(a)}`;
    return `${name} ${String(x)},${String(y)}${kind === 2 ? "" : ` #${String(a)}`}`;
  });
const pointer = (
  type: "move" | "down" | "up" | "cancel",
  x: number,
  y: number,
  buttons = 0,
  more = {},
) => remote.input.pointer({ type, x, y, buttons, pointerId: 1, pointerType: "mouse", ...more });
const key = (
  kind: "down" | "up",
  code: string,
  name = code,
  more: Partial<DesktopKeySample> = {},
) => {
  remote.input.key({
    kind,
    code,
    key: name,
    keyCode: 0,
    location: 0,
    repeat: false,
    composing: false,
    modifiers: NONE,
    ...more,
  });
};

test("every key has the number the display's own table reads as the same place", () => {
  const rust = readFileSync(
    new URL(
      "../../../sdk/platform/native/yore-native/src/linux/display/scancodes.rs",
      import.meta.url,
    ),
    "utf8",
  );
  const table = /= \[([\s\d,]+)\];/.exec(rust)?.[1]?.match(/\d+/g)?.map(Number) ?? [];
  expect(table).toHaveLength(404);
  const unnamed: string[] = [];
  for (const [code, evdev] of EVDEV_CODES) {
    const named = sdlKeyOf(code, "Unidentified");
    // The kernel has one key for Print Screen and SysRq, and SDL calls it that.
    if (code === "PrintScreen") expect([evdev, table[evdev]]).toEqual([99, 154]);
    else if (named) expect([code, table[evdev]]).toEqual([code, named.scancode]);
    else unnamed.push(code);
  }
  // Programs know them; the desktop has no name for them.
  expect(unnamed).toEqual(["IntlRo", "IntlYen"]);
});

test("a key reads back as the one that was pressed", () => {
  for (const [code, name] of [
    ["KeyA", "a"],
    ["KeyA", "A"],
    ["KeyY", "z"],
    ["Enter", "Enter"],
    ["Space", " "],
    ["ArrowLeft", "ArrowLeft"],
    ["F13", "F13"],
    ["Numpad4", "4"],
    ["ShiftRight", "Shift"],
    ["Digit2", "@"],
    ["CapsLock", "Escape"],
  ] as const) {
    const key = sdlKeyOf(code, name);
    if (!key) throw new Error(`${code} has no number`);
    const read = mapSdlShortcutKey({ ...key, phase: 1, raw: 0, modifiers: 0, repeat: false });
    expect(read).toMatchObject({ status: "mapped", value: { code, key: name } });
  }
});

test("a click goes to the place they see, on the screen they see", () => {
  pointer("move", 10, 20);
  pointer("down", 10, 20, 1);
  pointer("up", 10, 20, 0);
  pointer("move", 9999, -5);
  expect(heard()).toEqual(["to 110,70", "press 110,70 #1", "release 110,70 #1", "to 899,50"]);
});

test("buttons are the ones held, however they are told", () => {
  pointer("down", 0, 0, 2);
  // Another pressed beside it, as a browser tells it.
  pointer("move", 0, 0, 2 | 4, { button: 1 });
  // Both let go where nobody heard it.
  pointer("move", 5, 0, 0);
  expect(heard()).toEqual([
    "to 100,50",
    "press 100,50 #3",
    "press 100,50 #2",
    "to 105,50",
    "release 105,50 #2",
    "release 105,50 #3",
  ]);
});

test("fingers are fingers, and not those on the screen here", () => {
  const touch = { pointerType: "touch", pointerId: 2 } as const;
  pointer("down", 1, 1, 1, touch);
  pointer("up", 1, 1, 0, touch);
  pointer("up", 1, 1, 0, touch);
  expect(heard()).toEqual(["finger 102 phase 1", "finger 102 phase 3"]);
});

test("a click of their wheel is a click here, and a touchpad's distance stays one", () => {
  const wheel = (deltaY: number, unit: "pixel" | "line") =>
    remote.input.wheel({ x: 0, y: 0, deltaX: 0, deltaY, unit, lineStep: 16 });
  wheel(100, "pixel");
  wheel(-240, "pixel");
  wheel(8, "pixel");
  wheel(3, "line");
  expect(heard()).toEqual(["to 100,50", "wheel 0,-1", "wheel 0,2", "wheel 0,-0.5", "wheel 0,-3"]);
});

test("a key held says so once, and its text is text", () => {
  key("down", "KeyA", "a");
  remote.input.text("a");
  key("down", "KeyA", "a", { repeat: true });
  key("up", "KeyA", "a");
  key("up", "KeyA", "a");
  expect(heard()).toEqual(["down 30", "text a", "down 30 again", "up 30"]);
});

test("the keys that compose a word are not typed too", () => {
  key("down", "KeyN", "Process", { composing: true });
  remote.input.preedit("に", 0, 1);
  key("up", "KeyN", "n");
  remote.input.text("に");
  expect(heard()).toEqual(["preedit に", "text に"]);
});

test("a key says which sign it types on their keyboard, but for a shortcut", () => {
  const signs = () => Array.from(remote.events(), (event) => event?.text);
  key("down", "KeyQ", "a");
  key("down", "Digit2", "é");
  key("down", "Enter", "Enter");
  key("down", "KeyC", "c", { modifiers: { ...NONE, ctrl: true } });
  key("down", "KeyF", "f", { modifiers: { ...NONE, alt: true } });
  key("down", "KeyL", "@", { modifiers: { ...NONE, alt: true } });
  key("down", "KeyS", "ß", { modifiers: { ...NONE, alt: true } });
  expect(signs()).toEqual(["a", "é", "", "", "", "@", ""]);
});

test("a desktop larger than the protocol takes is told smaller, and a place on it found again", () => {
  expect(toldSize({ width: 5120, height: 1440 })).toEqual({ width: 4096, height: 1152 });
  expect(toldSize({ width: 1280.4, height: 720 })).toEqual({ width: 1280, height: 720 });
});

test("text no key made is known from what a key typed", () => {
  const composed = () =>
    Array.from(remote.events()).flatMap((event) =>
      event?.values[0] === 8 ? [isComposed(event)] : [],
    );
  key("down", "KeyA", "a");
  remote.input.text("a");
  remote.input.text("\u{1f642}");
  // An accent waits for its letter: neither key is typed.
  key("down", "Quote", "Dead");
  remote.input.text("é");
  expect(composed()).toEqual([false, true, true]);
  key("down", "Quote", "Dead");
  key("up", "Quote", "Dead");
  expect(heard()).toEqual([]);
});

test("a keyboard on a screen, which has no places, still has Enter", () => {
  key("down", "", "Enter");
  key("up", "", "Enter");
  key("down", "", "e");
  expect(heard()).toEqual(["down 28", "up 28"]);
});

test("a Mac's Command going up lets go of the keys it kept quiet about", () => {
  key("down", "ShiftLeft", "Shift");
  key("down", "MetaLeft", "Meta");
  key("down", "KeyC", "c");
  key("up", "MetaLeft", "Meta");
  expect(heard()).toEqual(["down 42", "down 125", "down 46", "up 125", "up 46"]);
});

test("whatever is held is let go when it ends, and nothing that was on its way is done", () => {
  key("down", "ControlLeft", "Control");
  pointer("down", 0, 0, 1);
  pointer("down", 3, 3, 1, { pointerType: "touch" });
  heard();
  key("down", "KeyW", "w");
  remote.input.cancel();
  expect(heard()).toEqual(["up 29", "finger 101 phase 4", "taken back"]);
  expect(heard()).toEqual([]);
  // The next one, still allowed, starts from nothing held.
  key("up", "ControlLeft", "Control");
  expect(heard()).toEqual([]);
});

test("nothing is taken before it starts, or after it stops", () => {
  remote.stop();
  expect(pointer("down", 0, 0, 1)).toBe(false);
  expect(heard()).toEqual([]);
  // The one who stopped it knows.
  expect(ended).toBe(0);
});

test("a key, a press or the wheel here takes the desktop back; a nudged mouse does not", () => {
  const here = (kind: number, slots: Record<number, number> = {}) => {
    const values = new Float64Array(20);
    values[0] = kind;
    for (const [slot, value] of Object.entries(slots)) values[Number(slot)] = value;
    remote.here({ values });
  };
  for (const [kind, slots] of [
    [2, { 6: 40 }],
    [4, {}],
    [6, { 9: 1 }],
    [7, {}],
    [39, { 4: 2 }],
  ] as const)
    here(kind, slots);
  expect(remote.active()).toBe(true);
  for (const [kind, slots] of [
    [3, {}],
    [5, {}],
    [6, {}],
    [39, { 4: 1 }],
  ] as const) {
    remote.start();
    ended = 0;
    here(kind, slots);
    expect([kind, remote.active(), ended]).toEqual([kind, false, 1]);
  }
});

test("a key that locks the screen is the last one heard", () => {
  key("down", "MetaLeft", "Meta");
  key("down", "KeyL", "l");
  remote.input.text("hunter2");
  key("down", "Enter");
  let count = 0;
  const events = heard(() => {
    if (++count !== 2) return;
    away = true;
    gate.changed();
  });
  expect(events).toEqual(["down 125", "down 38", "up 38", "up 125"]);
  expect([remote.active(), ended]).toEqual([false, 1]);
  // Nor does it start while the screen is locked.
  remote.start();
  expect(remote.active()).toBe(false);
});

test("a question for a password waits for whoever is here, and the visit with it", () => {
  key("down", "KeyA", "a");
  heard();
  const done = gate.keepPrivate();
  expect(gate.visiting()).toBe("waits");
  key("down", "KeyB", "b");
  remote.input.text("b");
  expect(heard()).toEqual(["up 30"]);
  // Whoever answers it here does not take the desktop back.
  const press = new Float64Array(20);
  press[0] = 3;
  remote.here({ values: press });
  expect([remote.active(), ended]).toEqual([true, 0]);
  const second = gate.keepPrivate();
  done();
  done();
  jest.advanceTimersByTime(5000);
  expect(gate.visiting()).toBe("waits");
  second();
  // The dialog is still on its way out.
  expect(gate.visiting()).toBe("waits");
  jest.advanceTimersByTime(5000);
  expect([gate.visiting(), remote.active()]).toEqual(["yes", true]);
  key("down", "KeyB", "b");
  expect(heard()).toEqual(["down 48"]);
});

test("a visit goes on as soon as the question is off the screen", async () => {
  const question = Promise.withResolvers<undefined>();
  gate.keepPrivate()(question.promise);
  expect(gate.visiting()).toBe("waits");
  question.resolve(undefined);
  await question.promise;
  await Promise.resolve();
  expect(gate.visiting()).toBe("yes");
  // And once only, though its time comes too.
  const next = gate.keepPrivate();
  jest.advanceTimersByTime(5000);
  expect(gate.visiting()).toBe("waits");
  next();
});

test("locked is over, whatever is asked meanwhile", () => {
  const told: string[] = [];
  gate.onChange((visiting) => told.push(visiting));
  const done = gate.keepPrivate();
  away = true;
  gate.changed();
  done();
  jest.advanceTimersByTime(5000);
  away = false;
  gate.changed();
  expect(told).toEqual(["waits", "no", "yes"]);
});

test("a key here is heard once the visitor holds nothing any more", () => {
  key("down", "ControlLeft", "Control");
  expect(heard()).toEqual(["down 29"]);
  const values = new Float64Array(20);
  values[0] = 6;
  values[13] = 17;
  const all = Array.from(
    bothInputs([{ values, text: "" }], remote),
    ({ from, event }) =>
      `${from} ${String(KINDS[event?.values[0] ?? 0])} ${String(event?.values[13])}`,
  );
  expect(all).toEqual(["visitor up 29", "here down 17"]);
  expect(remote.active()).toBe(false);
});

test("the keys with a lamp stay as they are here", () => {
  key("down", "CapsLock", "CapsLock");
  key("down", "NumLock", "NumLock");
  expect(heard()).toEqual([]);
});

test("what a person sends is told from what a program does", () => {
  const program = createRemoteInput({
    gate,
    area: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    wake() {},
    ended() {},
    beside: true,
  });
  program.start();
  const escape = {
    kind: "down",
    key: "Escape",
    code: "Escape",
    keyCode: 27,
    location: 0,
    repeat: false,
    composing: false,
    modifiers: NONE,
  } as const;
  const madeBy = (input: RemoteInput) => {
    input.input.key(escape);
    return Array.from(input.events(), (event) => event?.person);
  };
  expect(madeBy(remote)).toEqual([true]);
  expect(madeBy(program)).toEqual([false]);
  program.dispose();
});
