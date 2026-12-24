// The iOS app's input reports every touch, pointer, wheel and key to the
// desktop's input observers (sdk/platform/input.ts), before it routes them,
// as the Bun desktop (scripts/native/desktop.ts) and the browser
// (browser-input.ts) do. The idle timer, awareness and the screensaver hear
// input only through those observers (#2914).

import { afterEach, describe, expect, test } from "bun:test";
import {
  bindInputObservers,
  onAwarenessActivity,
  onDesktopPointer,
  onGlobalKeys,
  onIdleResetActivity,
  onScreensaverPointerActivity,
  onWindowBlur,
  type RawInputSample,
} from "../../sdk/platform/input.ts";
import { UiKeyboard } from "../../sdk/platform/ui-keyboard.ts";
import { createSurfaceInput, TOUCH_EVENT, type SurfaceInputHost } from "./surface-input.ts";

/** A native event: its kind in slot 0, then `slots` by index. */
function event(kind: number, slots: Record<number, number> = {}, text = "") {
  const values = new Float64Array(16);
  values[0] = kind;
  for (const [index, value] of Object.entries(slots)) values[Number(index)] = value;
  return { values, text };
}
const touch = (phase: 1 | 2 | 3 | 4, x: number, y: number, finger = 7) =>
  event(TOUCH_EVENT, { 2: x, 3: y, 4: phase, 5: finger, 6: 1 });
const mouse = (kind: 2 | 3 | 4, x: number, y: number, button = 1, dx = 0, dy = 0) =>
  event(kind, { 2: x, 3: y, 4: button, 6: dx, 7: dy });
/** The A key (scancode 4), down (6) or up (7). */
const keyA = (kind: 6 | 7) => event(kind, { 6: 97, 7: 4 });

let unbind: (() => void) | null = null;
afterEach(() => {
  unbind?.();
  unbind = null;
});

/** createSurfaceInput over a router that records what reaches it, with the real
 *  input observers bound to what the input reports. */
function harness(
  options: {
    shielded?: () => boolean;
    router?: Pick<SurfaceInputHost["router"], "key" | "admitsText">;
    editing?: SurfaceInputHost["editing"];
  } = {},
) {
  const routed: string[] = [];
  /** Each pointer sample's button and mask. */
  const buttons: unknown[] = [];
  const observed = new Set<(sample: RawInputSample) => void>();
  unbind = bindInputObservers({
    onInput(callback) {
      observed.add(callback);
      return () => {
        observed.delete(callback);
      };
    },
    isAppInputCaptured: () => false,
  });
  const host: SurfaceInputHost = {
    router: {
      pointer(sample) {
        routed.push(`pointer ${sample.type} ${String(sample.pointerType)}`);
        buttons.push([sample.type, sample.button, sample.buttons]);
        return true;
      },
      wheel() {
        routed.push("wheel");
        return false;
      },
      key(sample) {
        routed.push(`key ${sample.kind} ${sample.key}`);
        return null;
      },
      admitsText: () => true,
      cancelPointer(id) {
        routed.push(`cancel ${String(id)}`);
      },
      ...options.router,
    },
    admission: { current: () => true },
    // A clock that never moves: no long press or fling fires mid-test.
    clock: { now: () => 0, frame: () => () => {}, delay: () => () => {} },
    reducedMotion: () => true,
    background: () => true,
    capture() {},
    text(input) {
      routed.push(`${input.type} ${input.text}`);
    },
    focus() {},
    observe(sample) {
      for (const callback of Array.from(observed)) callback(sample);
    },
    shielded: options.shielded ?? (() => false),
    editing: options.editing ?? (() => null),
  };
  return { input: createSurfaceInput(host), routed, buttons };
}

/** Counts what each activity observer heard. */
function activity() {
  const heard = { idle: 0, awareness: 0, saverPress: 0, saverMove: 0, keys: 0, blur: 0 };
  const stops = [
    onIdleResetActivity(() => heard.idle++),
    onAwarenessActivity(() => heard.awareness++),
    onScreensaverPointerActivity({
      onMove: () => heard.saverMove++,
      onPress: () => heard.saverPress++,
    }),
    onGlobalKeys(() => heard.keys++),
    onWindowBlur(() => heard.blur++),
  ];
  return {
    heard,
    stop: () => {
      for (const stop of stops) stop();
    },
  };
}

describe("the iOS app's input observers", () => {
  test("a tap is activity: the idle timer, awareness and the saver hear it", () => {
    const { input, routed } = harness();
    const { heard, stop } = activity();
    input.dispatch(touch(1, 100, 200));
    expect(heard.idle).toBeGreaterThan(0);
    expect(heard.awareness).toBeGreaterThan(0);
    expect(heard.saverPress).toBeGreaterThan(0);
    input.dispatch(touch(3, 100, 200));
    expect(routed).toEqual(["pointer down touch", "pointer up touch"]);
    stop();
  });

  test("a finger that pans is movement the idle timer hears", () => {
    const { input } = harness();
    input.dispatch(touch(1, 100, 200));
    const { heard, stop } = activity();
    input.dispatch(touch(2, 100, 260));
    expect(heard.idle).toBe(1);
    expect(heard.saverMove).toBe(1);
    stop();
  });

  test("a pointer press, a wheel and a key are activity", () => {
    const { input, routed } = harness();
    const { heard, stop } = activity();
    input.dispatch(mouse(3, 10, 10));
    input.dispatch(mouse(4, 10, 10));
    input.dispatch(event(5, { 2: 10, 3: 10, 16: 0 }));
    input.dispatch(keyA(6));
    // press, wheel, key down (a release is not activity)
    expect(heard.idle).toBe(3);
    expect(heard.awareness).toBe(3);
    expect(heard.keys).toBe(1);
    expect(routed).toContain("key down a");
    stop();
  });

  test("a mouse click without movement is reported as a click", () => {
    const { input } = harness();
    const phases: string[] = [];
    // Desktop pointer observers (Screen.onPointer) hear each phase.
    const stop = onDesktopPointer((sample) => {
      phases.push(sample.phase);
      return undefined;
    });
    input.dispatch(mouse(3, 10, 10));
    input.dispatch(mouse(4, 11, 10));
    expect(phases).toEqual(["down", "up", "click"]);
    stop();
  });

  test("a mouse's back and forward are themselves, and no click", () => {
    const { input, buttons } = harness();
    const clicks: string[] = [];
    const stop = onDesktopPointer((sample) => {
      if (sample.phase === "click") clicks.push("click");
    });
    input.dispatch(mouse(3, 10, 10, 4));
    input.dispatch(event(2, { 2: 11, 3: 10, 5: 8 }));
    input.dispatch(mouse(4, 11, 10, 4));
    input.dispatch(mouse(3, 10, 10, 5));
    // The left one beside it is still the left one.
    input.dispatch(mouse(3, 10, 10, 1));
    input.dispatch(event(2, { 2: 11, 3: 10, 5: 16 | 4 | 2 | 1 }));
    expect(buttons).toEqual([
      ["down", 3, 8],
      ["move", undefined, 8],
      ["up", 3, 0],
      ["down", 4, 16],
      ["down", 0, 17],
      ["move", undefined, 16 | 4 | 2 | 1],
    ]);
    expect(clicks).toEqual([]);
    stop();
  });

  test("losing focus and leaving the foreground are a blur", () => {
    const { input } = harness();
    const { heard, stop } = activity();
    input.dispatch(event(10));
    input.cancel();
    expect(heard.blur).toBe(2);
    stop();
  });

  test("input the observers took (a waking tap) does not reach the desktop underneath", () => {
    let shield = true;
    const { input, routed } = harness({ shielded: () => shield });
    const { heard, stop } = activity();
    input.dispatch(touch(1, 100, 200));
    expect(heard.saverPress).toBeGreaterThan(0);
    shield = false;
    // The finger that woke the saver stays its own until it lifts.
    input.dispatch(touch(2, 100, 260));
    input.dispatch(touch(3, 100, 260));
    expect(routed).toEqual([]);
    // The next tap is the desktop's again.
    input.dispatch(touch(1, 50, 50, 8));
    input.dispatch(touch(3, 50, 50, 8));
    expect(routed).toEqual(["pointer down touch", "pointer up touch"]);
    stop();
  });

  test("a key an observer stopped is not routed", () => {
    const { input, routed } = harness();
    const stop = onGlobalKeys((sample) => {
      sample.stopPropagation?.();
    });
    input.dispatch(keyA(6));
    // Nor is what it types.
    input.dispatch(event(8, {}, "a"));
    expect(routed).toEqual([]);
    stop();
    input.dispatch(keyA(7));
    input.dispatch(event(8, {}, "a"));
    expect(routed).toEqual(["key up a", "text a"]);
  });

  test("a key pressed while text is composed says so, and the text it confirms arrives", () => {
    const keyboard = new UiKeyboard();
    let composing = true;
    const heard: boolean[] = [];
    const { input, routed } = harness({
      editing: () => ({ composing }),
      router: {
        key: (sample) =>
          keyboard.dispatch({
            ...sample,
            ...sample.modifiers,
            inText: true,
            preventDefault() {},
            consume() {},
          }),
        admitsText: () => keyboard.admitsText(),
      },
    });
    // What takes a key, unless an input method has it: a dialog's Enter.
    keyboard.push("dialog", (sample) => {
      heard.push(sample.composing);
      return !sample.composing;
    });
    input.dispatch(keyA(6));
    input.dispatch(event(8, {}, "か"));
    expect(routed).toEqual(["text か"]);
    composing = false;
    input.dispatch(keyA(7));
    input.dispatch(keyA(6));
    expect(heard).toEqual([true, false, false]);
  });

  test("the text of a key the desktop took is dropped, and so is an input method's under a menu", () => {
    const keyboard = new UiKeyboard();
    const { input, routed } = harness({
      router: {
        key: (sample) =>
          keyboard.dispatch({
            ...sample,
            ...sample.modifiers,
            inText: true,
            preventDefault() {},
            consume() {},
          }),
        admitsText: () => keyboard.admitsText(),
      },
    });
    const close = keyboard.push("context-menu", () => true, { keys: "all" });
    input.dispatch(keyA(6));
    input.dispatch(event(8, {}, "a"));
    input.dispatch(keyA(7));
    input.dispatch(event(9, { 13: 0, 14: 1 }, "か"));
    input.dispatch(event(8, {}, "か"));
    expect(routed).toEqual([]);
    close();
    input.dispatch(keyA(6));
    input.dispatch(event(8, {}, "a"));
    expect(routed).toEqual(["text a"]);
  });
});
