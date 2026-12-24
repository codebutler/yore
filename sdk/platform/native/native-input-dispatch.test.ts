// SDL input records as the Skia renderer receives them: the records carry
// what metal.mm writes (kind in values[0], position 2–3, button 4, keycode 6,
// scancode 7, modifiers 8, repeat 9, wheel 10–11, raw 13, key location or
// edit length 14).

import { expect, test } from "bun:test";
import type { KeyInput } from "../keyboard.ts";
import { UiKeyboard } from "../ui-keyboard.ts";
import type { SkiaPointerSample, SkiaWheelSample } from "../renderer/skia-renderer-core.ts";
import type { EditingInput } from "../renderer/editing-contract.ts";
import {
  coalesceNativeWheels,
  dispatchNativeInput,
  type NativeInputKeyboard,
  type NativeInputWindow,
} from "./native-input-dispatch.ts";

const SHIFT = 1 << 0;
const META = 1 << 3;

function record(kind: number, fields: Record<number, number> = {}, text = "") {
  const values = new Float64Array(16);
  values[0] = kind;
  for (const [index, value] of Object.entries(fields)) values[Number(index)] = value;
  return { values, text };
}

function recording(
  hitPopup: (x: number, y: number) => boolean = () => false,
  ownKeyboard: NativeInputKeyboard | null = null,
  editor: { composing: boolean; sendsBoth?: true } = { composing: false },
) {
  const calls: Array<[string, unknown, unknown?]> = [];
  const keys: KeyInput[] = [];
  const captures: boolean[] = [];
  let cancellations = 0;
  const renderer = {
    pointer: (tree: string, sample: SkiaPointerSample) => calls.push(["pointer", tree, sample]),
    wheel: (tree: string, sample: SkiaWheelSample) => calls.push(["wheel", tree, sample]),
    pointerLeave: (tree: string, pointerId: number) => calls.push(["leave", tree, pointerId]),
    textInput: (input: EditingInput) => calls.push(["text", input]),
    editingTarget: () => ({ multiline: true, ...editor }),
    observeHostBlur: (tree: string) => {
      calls.push(["blur", tree]);
    },
    observeHostFocus: (tree: string) => {
      calls.push(["focus", tree]);
    },
  };
  const keyboard: NativeInputKeyboard = ownKeyboard ?? {
    dispatch: (event: KeyInput) => keys.push(event),
    admitsText: () => true,
    captureCancellation: () => ({
      finish() {
        cancellations++;
      },
    }),
  };
  const window: NativeInputWindow<string> = {
    root: "window",
    trees: () => ["window", "popup"],
    hit: (tree, x, y) => (tree === "popup" ? hitPopup(x, y) : true),
    pointerOwner: undefined,
    buttons: 0,
    capture: (value) => {
      captures.push(value);
    },
  };
  return {
    calls,
    keys,
    captures,
    renderer,
    keyboard,
    window,
    cancellations: () => cancellations,
    send: (event: ReturnType<typeof record>) =>
      dispatchNativeInput(renderer, keyboard, window, event),
  };
}

test("a mouse's other buttons keep their own numbers", () => {
  const r = recording();
  for (const button of [4, 5, 9]) {
    r.send(record(3, { 2: 5, 3: 5, 4: button }));
    r.send(record(4, { 2: 5, 3: 5, 4: button }));
  }
  expect(
    r.calls.map(([, , sample]) => {
      const { type, button, buttons } = sample as SkiaPointerSample;
      return [type, button, buttons];
    }),
  ).toEqual([
    ["down", 3, 8],
    ["up", 3, 0],
    ["down", 4, 16],
    ["up", 4, 0],
    ["down", 8, 0],
    ["up", 8, 0],
  ]);
});

test("motion, a press and its release: hit tree, capture, buttons and modifiers", () => {
  const r = recording((x) => x > 100);
  r.send(record(2, { 2: 150, 3: 20, 8: 0 }));
  r.send(record(3, { 2: 150, 3: 20, 4: 3, 8: SHIFT }));
  // The pressed pointer stays with the popup it went down on.
  r.send(record(2, { 2: 10, 3: 20 }));
  r.send(record(4, { 2: 10, 3: 20, 4: 3 }));
  const [move, down, drag, up] = r.calls;
  expect(move?.[1]).toBe("popup");
  expect(move?.[2]).toMatchObject({ type: "move", x: 150, y: 20, button: 0 });
  expect(down?.[1]).toBe("popup");
  expect(down?.[2]).toMatchObject({
    type: "down",
    button: 2,
    streamCapture: "confirmed",
    modifiers: { shift: true, meta: false },
  });
  expect(drag?.[1]).toBe("popup");
  // A move between press and release holds the pressed button (SDL's motion
  // record says none): the drag goes on.
  expect(move?.[2]).toMatchObject({ buttons: 0 });
  expect(down?.[2]).toMatchObject({ buttons: 2 });
  expect(drag?.[2]).toMatchObject({ type: "move", buttons: 2 });
  expect(up?.[2]).toMatchObject({ type: "up", button: 2, buttons: 0 });
  expect(r.captures).toEqual([true, false]);
  expect(r.window.pointerOwner).toBeUndefined();
  // Released, the next move goes where it is.
  r.send(record(2, { 2: 10, 3: 20 }));
  expect(r.calls.at(-1)?.[1]).toBe("window");
});

test("a pointer that leaves is over nothing, but not while it is pressed", () => {
  const r = recording();
  r.send(record(2, { 2: 10, 3: 20 }));
  expect(r.send(record(44))).toBe(true);
  expect(r.calls.slice(1)).toEqual([
    ["leave", "window", 1],
    ["leave", "popup", 1],
  ]);
  r.send(record(3, { 2: 10, 3: 20, 4: 1 }));
  r.calls.length = 0;
  r.send(record(44));
  expect(r.calls).toEqual([]);
  r.send(record(4, { 2: 10, 3: -40, 4: 1 }));
  r.send(record(44));
  expect(r.calls.map(([call]) => call)).toEqual(["pointer", "leave", "leave"]);
});

test("a press the OS refuses to capture still arrives, marked refused", () => {
  const r = recording();
  r.window.capture = () => {
    throw new Error("no capture");
  };
  r.send(record(3, { 2: 5, 3: 5, 4: 1 }));
  expect(r.calls[0]?.[2]).toMatchObject({ type: "down", button: 0, streamCapture: "refused" });
});

test("wheel: SDL's deltas inverted, in lines", () => {
  const r = recording();
  r.send(record(5, { 2: 30, 3: 40, 10: 1, 11: -2, 8: META }));
  const [kind, tree, sample] = r.calls[0] ?? [];
  expect([kind, tree]).toEqual(["wheel", "window"]);
  expect(sample).toMatchObject({
    x: 30,
    y: 40,
    deltaX: -1,
    deltaY: 2,
    unit: "line",
    lineStep: 16,
    modifiers: { meta: true },
  });
});

test("wheel pinch: pixel units, unnegated deltaY, pinch flag, and zoom directions", () => {
  const r = recording();
  const zoomInDelta = -100 * Math.log(1.25);
  const zoomOutDelta = -100 * Math.log(0.8);
  r.send(record(5, { 2: 30, 3: 40, 10: 0, 11: zoomInDelta, 8: META, 14: 1 }));
  r.send(record(5, { 2: 30, 3: 40, 10: 0, 11: zoomOutDelta, 8: 0, 14: 1 }));
  const [kind, tree, inSample] = r.calls[0] ?? [];
  expect([kind, tree]).toEqual(["wheel", "window"]);
  expect(inSample).toEqual({
    x: 30,
    y: 40,
    deltaX: 0,
    deltaY: zoomInDelta,
    unit: "pixel",
    pinch: true,
    modifiers: { meta: true, shift: false, alt: false, ctrl: false },
  });
  expect((inSample as SkiaWheelSample).lineStep).toBeUndefined();
  expect(r.calls[1]?.[2]).toEqual({
    x: 30,
    y: 40,
    deltaX: 0,
    deltaY: zoomOutDelta,
    unit: "pixel",
    pinch: true,
    modifiers: { meta: false, shift: false, alt: false, ctrl: false },
  });
});

test("an invalid wheel pinch flag is refused", () => {
  const r = recording();
  expect(() => r.send(record(5, { 2: 30, 3: 40, 11: 0, 14: 2 }))).toThrow(
    "Invalid native wheel pinch flag",
  );
});

test("key down and up with modifiers reach the keyboard, in the editor's context", () => {
  const r = recording();
  const a = "a".codePointAt(0) ?? 0;
  r.send(record(6, { 6: a, 7: 4, 8: META | SHIFT, 9: 0, 13: 0, 14: 0 }));
  r.send(record(7, { 6: a, 7: 4, 8: 0, 9: 0, 13: 0, 14: 0 }));
  expect(r.keys).toHaveLength(2);
  expect(r.keys[0]).toMatchObject({
    kind: "down",
    code: "KeyA",
    meta: true,
    shift: true,
    repeat: false,
    inText: true,
    inMultilineText: true,
  });
  expect(r.keys[1]).toMatchObject({ kind: "up", code: "KeyA", meta: false });
});

test("an invalid key location is refused", () => {
  const r = recording();
  expect(() => r.send(record(6, { 6: 97, 7: 4, 14: 9 }))).toThrow("Invalid native key location");
});

test("text, and an IME edit whose offsets count code points", () => {
  const r = recording();
  r.send(record(8, {}, "é"));
  // "😀に": the edit starts after the emoji (one code point, two UTF-16
  // units) and spans one code point.
  r.send(record(9, { 13: 1, 14: 1 }, "😀に"));
  expect(r.calls).toEqual([
    ["text", { type: "text", text: "é" }],
    ["text", { type: "preedit", text: "😀に", start: 2, length: 1 }],
  ]);
});

test("focus lost cancels the pointer and key captures and blurs every root, until it is back", () => {
  const r = recording();
  r.send(record(3, { 2: 5, 3: 5, 4: 1 }));
  r.calls.length = 0;
  r.send(record(10));
  expect(r.calls).toEqual([
    ["text", { type: "focus", focused: false }],
    ["pointer", "window", expect.objectContaining({ type: "cancel" })],
    ["blur", "window"],
    ["blur", "popup"],
  ]);
  expect(r.window.pointerOwner).toBeUndefined();
  expect(r.cancellations()).toBe(1);
  r.calls.length = 0;
  r.send(record(11));
  expect(r.calls).toEqual([
    ["text", { type: "focus", focused: true }],
    ["focus", "window"],
    ["focus", "popup"],
  ]);
});

test("a window that gets the keyboard lets go of the key that closed the one before it", () => {
  const keyboard = new UiKeyboard();
  const r = recording(undefined, keyboard);
  const dialog = keyboard.push("dialog", () => true);
  r.send(keyC(6));
  dialog();
  // The dialog's window went with the key's release and its own focus lost.
  r.send(record(11));
  r.send(record(8, {}, "é"));
  expect(typed(r)).toEqual([{ type: "text", text: "é" }]);
});

test("a record that is not input is left alone", () => {
  const r = recording();
  expect(r.send(record(28, { 2: 1, 3: 2 }))).toBe(false);
  expect(r.send(record(1))).toBe(false);
  expect(r.calls).toEqual([]);
});

test("a turn's run of wheel records becomes one wheel of their sum", () => {
  const wheel = (y: number, time: number, extra: Record<number, number> = {}) => ({
    ...record(5, { 1: time, 2: 40, 3: 50, 11: y, ...extra }),
    window: 1,
  });
  const move = { ...record(1, { 2: 41, 3: 50 }), window: 1 };
  const merged = coalesceNativeWheels([
    wheel(-1, 10),
    wheel(-2, 18),
    wheel(-3.5, 26),
    move,
    wheel(4, 34),
  ]);
  expect(merged.map((event) => [event.values[0], event.values[1], event.values[11]])).toEqual([
    [5, 26, -6.5],
    [1, 0, 0],
    [5, 34, 4],
  ]);
});

test("wheels of another window, other modifiers or a pinch stay apart", () => {
  const wheel = (window: number, fields: Record<number, number>) => ({
    ...record(5, { 11: 1, ...fields }),
    window,
  });
  const events = [
    wheel(1, {}),
    wheel(2, {}),
    wheel(2, { 8: SHIFT }),
    wheel(2, { 8: SHIFT, 14: 1 }),
    wheel(2, { 8: SHIFT }),
  ];
  expect(coalesceNativeWheels(events)).toBe(events);
  const alone = [wheel(1, {})];
  expect(coalesceNativeWheels(alone)).toBe(alone);
});

test("single-root window routes pointer and wheel straight to root without redundant hit-test", () => {
  const r = recording();
  let hits = 0;
  r.window.trees = () => ["window"];
  r.window.hit = () => {
    hits++;
    return true;
  };
  r.send(record(2, { 2: 20, 3: 30 }));
  r.send(record(5, { 2: 20, 3: 30, 11: -2 }));
  expect(hits).toBe(0);
  expect(r.calls.map(([kind, tree]) => [kind, tree])).toEqual([
    ["pointer", "window"],
    ["wheel", "window"],
  ]);
});

/** The C key (keycode 99, scancode 6), and the text it types. */
const keyC = (kind: 6 | 7, repeat = 0) => record(kind, { 6: 99, 7: 6, 9: repeat });
const typed = (r: ReturnType<typeof recording>) =>
  r.calls.flatMap(([name, input]) => (name === "text" ? [input] : []));

test("a key an open menu takes types nothing, and its text comes back once the menu is gone", () => {
  const keyboard = new UiKeyboard();
  const r = recording(undefined, keyboard);
  const close = keyboard.push("context-menu", (event) => event.kind === "down", { keys: "all" });
  r.send(keyC(6));
  r.send(record(8, {}, "c"));
  r.send(keyC(7));
  expect(typed(r)).toEqual([]);

  // An input method's text comes with no key of its own.
  r.send(record(9, { 13: 0, 14: 1 }, "か"));
  r.send(record(8, {}, "か"));
  expect(typed(r)).toEqual([]);

  close();
  r.send(keyC(6));
  r.send(record(8, {}, "c"));
  expect(typed(r)).toEqual([{ type: "text", text: "c" }]);
});

test("a key that closes the menu types nothing, held down or not", () => {
  const keyboard = new UiKeyboard();
  const r = recording(undefined, keyboard);
  const close = keyboard.push(
    "context-menu",
    (event) => {
      if (event.kind === "down") close();
      return true;
    },
    { keys: "all" },
  );
  r.send(keyC(6));
  r.send(record(8, {}, "c"));
  r.send(keyC(6, 1));
  r.send(record(8, {}, "c"));
  expect(typed(r)).toEqual([]);
  r.send(keyC(7));
  r.send(record(8, {}, "é"));
  expect(typed(r)).toEqual([{ type: "text", text: "é" }]);
});

test("a widget's own handler that takes a key takes its text, unless the widget wants both", () => {
  for (const sendsBoth of [undefined, true] as const) {
    const keyboard = new UiKeyboard();
    const r = recording(undefined, keyboard, { composing: false, ...(sendsBoth && { sendsBoth }) });
    keyboard.push("semantic-widget-input", () => true, { tier: "semantic" });
    r.send(keyC(6));
    r.send(record(8, {}, "c"));
    expect(typed(r)).toEqual(sendsBoth ? [{ type: "text", text: "c" }] : []);
    r.send(keyC(7));

    // A menu over such a canvas still has every key.
    keyboard.push("context-menu", () => true, { keys: "all" });
    r.calls.length = 0;
    r.send(keyC(6));
    r.send(record(8, {}, "c"));
    expect(typed(r)).toEqual([]);
  }
});

test("a handler that keeps the text leaves it to the focused widget", () => {
  const keyboard = new UiKeyboard();
  const r = recording(undefined, keyboard, { composing: false, sendsBoth: true });
  keyboard.push("remote-desktop", () => true, { keepsText: true });
  r.send(keyC(6));
  r.send(record(8, {}, "c"));
  expect(typed(r)).toEqual([{ type: "text", text: "c" }]);
});

test("a mode over an open menu types into its own field", () => {
  const keyboard = new UiKeyboard();
  const r = recording(undefined, keyboard);
  keyboard.push("context-menu", () => true, { keys: "all" });
  let takes = false;
  const leave = keyboard.push("mode", () => takes, { tier: "first", exclusive: true });
  r.send(keyC(6));
  r.send(record(8, {}, "c"));
  r.send(keyC(7));
  // An input method's text comes with no key of its own.
  r.send(record(8, {}, "か"));
  expect(typed(r)).toEqual([
    { type: "text", text: "c" },
    { type: "text", text: "か" },
  ]);

  r.calls.length = 0;
  takes = true;
  r.send(keyC(6));
  r.send(record(8, {}, "c"));
  r.send(keyC(7));
  leave();
  // The menu has the keys again.
  r.send(record(8, {}, "か"));
  expect(typed(r)).toEqual([]);
});

test("a composition a menu opens over is ended, not left open", () => {
  const keyboard = new UiKeyboard();
  const r = recording(undefined, keyboard, { composing: true });
  keyboard.push("context-menu", () => true, { keys: "all" });
  r.send(record(8, {}, "か"));
  expect(typed(r)).toEqual([{ type: "preedit", text: "", start: 0, length: 0 }]);
});

test("the late keys of a menu that closed are nobody's, and what is composed past them arrives whole", () => {
  const keyboard = new UiKeyboard();
  const r = recording(undefined, keyboard);
  const menu = keyboard.push("context-menu", () => true, { keys: "all" });
  expect([keyboard.holdsEveryKey(), keyboard.hasOpenMenu()]).toEqual([true, true]);
  menu();
  const late = keyboard.push("late-keys", () => true, { keys: "all", late: true });
  expect([keyboard.holdsEveryKey(), keyboard.hasOpenMenu()]).toEqual([true, false]);
  r.send(keyC(6));
  r.send(record(8, {}, "c"));
  r.send(keyC(7));
  r.send(record(9, { 13: 0, 14: 1 }, "か"));
  expect(typed(r)).toEqual([]);
  late();
  expect(keyboard.holdsEveryKey()).toBe(false);
  r.send(record(9, { 13: 0, 14: 2 }, "かな"));
  r.send(record(8, {}, "かな"));
  expect(typed(r)).toEqual([
    { type: "preedit", text: "かな", start: 0, length: 2 },
    { type: "text", text: "かな" },
  ]);
});

test("a mouse held in place says how far it went; one that is not is where it is", () => {
  const r = recording();
  const motion = record(2, { 2: 20, 3: 30, 6: -4, 7: 9 });
  r.send(motion);
  r.send(record(3, { 2: 20, 3: 30, 4: 1, 6: 7 }));
  expect(r.calls.some(([, , sample]) => Object.hasOwn(sample as object, "movementX"))).toBe(false);
  dispatchNativeInput(r.renderer, r.keyboard, { ...r.window, relative: true }, motion);
  expect(r.calls.at(-1)?.[2]).toMatchObject({ x: 20, y: 30, movementX: -4, movementY: 9 });
});
