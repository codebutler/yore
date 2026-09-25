import { describe, expect, test } from "bun:test";
import type { ButtonControlInput, WidgetEventResponse } from "../../platform/renderer/types.ts";
import {
  buttonNativeDefault,
  initialButtonBehaviorState,
  transitionButton,
  type ButtonBehaviorContext,
  type ButtonBehaviorState,
} from "./button-behavior.ts";

const ignored: WidgetEventResponse = { type: "ignored" };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const bounds = { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
const context = (changes: Partial<ButtonBehaviorContext> = {}): ButtonBehaviorContext => ({
  eligible: true,
  response: ignored,
  shortcutConsumed: false,
  executor: "shared",
  ...changes,
});
const run = (
  state: ButtonBehaviorState,
  input: ButtonControlInput | Parameters<typeof transitionButton>[1],
  changes: Partial<ButtonBehaviorContext> = {},
) => transitionButton(state, input, context(changes));
const pointer = (
  phase: "down" | "up" | "cancel",
  operation: number,
  changes: Partial<Extract<ButtonControlInput, { type: "button-pointer" }>> = {},
): Extract<ButtonControlInput, { type: "button-pointer" }> => ({
  type: "button-pointer",
  id: 1,
  operation,
  phase,
  inside: true,
  sample: {
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: 1,
    clientX: 4,
    clientY: 5,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds,
    modifiers,
  },
  ...changes,
});
const key = (
  operation: number,
  changes: Partial<Extract<ButtonControlInput, { type: "button-key" }>["sample"]> = {},
): Extract<ButtonControlInput, { type: "button-key" }> => ({
  type: "button-key",
  id: 1,
  operation,
  sample: {
    kind: "down",
    key: "Enter",
    code: "Enter",
    repeat: false,
    composing: false,
    modifiers,
    ...changes,
  },
});
const native = (
  operation: number,
  cause: "pointer" | "keyboard" | "programmatic" | "assistive",
): Extract<ButtonControlInput, { type: "button-native-activation" }> => ({
  type: "button-native-activation",
  id: 1,
  operation,
  cause,
  sample: { button: 0, clientX: 0, clientY: 0, clickCount: 1, bounds, modifiers },
});

describe("shared Button behavior", () => {
  test("primary pointer activates once on an eligible release inside", () => {
    let state = run(initialButtonBehaviorState(), pointer("down", 1)).state;
    const up = run(state, pointer("up", 1));
    state = up.state;
    expect(up.effect).toEqual({ type: "activate", operation: 1, cause: "pointer" });
    expect(run(state, pointer("up", 1)).effect.type).toBe("none");
  });

  test("pointer outside, cancellation, ineligibility, and non-primary input do not activate", () => {
    let state = run(initialButtonBehaviorState(), pointer("down", 1)).state;
    expect(run(state, pointer("up", 1, { inside: false })).effect.type).toBe("none");
    state = run(initialButtonBehaviorState(), pointer("down", 2)).state;
    expect(run(state, pointer("cancel", 2)).effect.type).toBe("none");
    expect(run(initialButtonBehaviorState(), pointer("down", 3), { eligible: false }).handled).toBe(
      false,
    );
    expect(
      run(
        initialButtonBehaviorState(),
        pointer("down", 4, {
          sample: { ...pointer("down", 4).sample, primary: false },
        }),
      ).state.pointerArm,
    ).toBeNull();
  });

  test("pointer responses preserve activation while down prevention suppresses only focus", () => {
    const responses: WidgetEventResponse[] = [
      { type: "ignored" },
      { type: "stop-propagation" },
      { type: "prevent-default" },
      { type: "consume" },
    ];
    for (const [index, response] of responses.entries()) {
      const operation = 40 + index;
      const down = run(initialButtonBehaviorState(), pointer("down", operation), { response });
      expect(down.state.pointerArm?.operation).toBe(operation);
      expect(down.focusDefault).toBe(
        response.type === "prevent-default" || response.type === "consume" ? "suppress" : "allow",
      );
      const up = run(down.state, pointer("up", operation), { response });
      expect(up.effect).toEqual({ type: "activate", operation, cause: "pointer" });
      expect(up.focusDefault).toBe("suppress");
    }
  });

  test("an unrelated pointer cannot clear the active primary arm", () => {
    const armed = run(initialButtonBehaviorState(), pointer("down", 6)).state;
    const unrelated = run(
      armed,
      pointer("cancel", 7, {
        sample: { ...pointer("cancel", 7).sample, pointerId: 2 },
      }),
    );
    expect(unrelated.state).toBe(armed);
    expect(run(unrelated.state, pointer("up", 6)).effect.type).toBe("activate");
  });

  test("focus loss retires an arm so late release cannot resurrect it", () => {
    const armed = run(initialButtonBehaviorState(), pointer("down", 8)).state;
    const cancelled = run(armed, { type: "button-cancel", reason: "focus-loss" });
    expect(cancelled.state).toMatchObject({ pointerArm: null, completedOperation: 8 });
    expect(run(cancelled.state, pointer("up", 8)).effect.type).toBe("none");
  });

  test("Space arms once, ignores repeat, and activates on matching up", () => {
    let state = run(initialButtonBehaviorState(), key(9, { key: " ", code: "Space" })).state;
    const repeated = run(state, key(9, { key: " ", code: "Space", repeat: true }));
    expect(repeated.state).toBe(state);
    const up = run(repeated.state, key(9, { kind: "up", key: " ", code: "Space" }));
    expect(up.effect).toEqual({ type: "activate", operation: 9, cause: "keyboard" });
  });

  test("Space up cancellation clears without activation", () => {
    const armed = run(initialButtonBehaviorState(), key(10, { key: " ", code: "Space" })).state;
    const up = run(armed, key(10, { kind: "up", key: " ", code: "Space" }), {
      response: { type: "consume" },
    });
    expect(up).toMatchObject({ state: { keyArm: null }, effect: { type: "none" } });
  });

  test("Enter distinguishes composition, cancellation, shortcut use, and propagation", () => {
    const state = initialButtonBehaviorState();
    expect(run(state, key(11, { composing: true })).effect.type).toBe("none");
    expect(run(state, key(12), { response: { type: "prevent-default" } }).effect.type).toBe("none");
    expect(run(state, key(13), { shortcutConsumed: true }).effect.type).toBe("none");
    expect(run(state, key(14), { response: { type: "stop-propagation" } }).effect).toEqual({
      type: "activate",
      operation: 14,
      cause: "keyboard",
    });
  });

  test("composition clears existing shared and delegated key arms", () => {
    let state = run(initialButtonBehaviorState(), key(15, { key: " ", code: "Space" })).state;
    state = run(state, key(16, { composing: true })).state;
    expect(state.keyArm).toBeNull();
    expect(run(state, key(15, { kind: "up", key: " ", code: "Space" })).effect.type).toBe("none");

    state = run(initialButtonBehaviorState(), key(17), { executor: "native-peer" }).state;
    state = run(state, key(18, { composing: true }), { executor: "native-peer" }).state;
    expect(state.pendingNativeKeyOperation).toBeNull();
    expect(run(state, native(17, "keyboard")).effect.type).toBe("none");
  });

  test("native key execution waits for and accepts one correlated click", () => {
    const proposed = run(initialButtonBehaviorState(), key(19), { executor: "native-peer" });
    expect(proposed).toMatchObject({ nativeDefault: "allow", effect: { type: "none" } });
    expect(run(proposed.state, native(20, "keyboard")).effect.type).toBe("none");
    const observed = run(proposed.state, native(19, "keyboard"));
    expect(observed).toMatchObject({
      nativeDefault: "allow",
      effect: { type: "activate", operation: 19, cause: "keyboard" },
    });
    expect(run(observed.state, native(19, "keyboard")).effect.type).toBe("none");
  });

  test("native Space keeps one operation through down, repeat, up, and click", () => {
    let state = run(initialButtonBehaviorState(), key(20, { key: " ", code: "Space" }), {
      executor: "native-peer",
    }).state;
    state = run(state, key(20, { key: " ", code: "Space", repeat: true }), {
      executor: "native-peer",
    }).state;
    const up = run(state, key(20, { kind: "up", key: " ", code: "Space" }), {
      executor: "native-peer",
    });
    expect(up).toMatchObject({ nativeDefault: "allow", effect: { type: "none" } });
    expect(run(up.state, native(20, "keyboard")).effect).toEqual({
      type: "activate",
      operation: 20,
      cause: "keyboard",
    });
  });

  test("consumed or shortcut-handled native Space up retires the pending click", () => {
    for (const changes of [
      { response: { type: "consume" } as WidgetEventResponse },
      { shortcutConsumed: true },
    ]) {
      let state = run(initialButtonBehaviorState(), key(24, { key: " ", code: "Space" }), {
        executor: "native-peer",
      }).state;
      const up = run(state, key(24, { kind: "up", key: " ", code: "Space" }), {
        executor: "native-peer",
        ...changes,
      });
      state = up.state;
      expect(up.nativeDefault).toBe("suppress");
      expect(state.completedOperation).toBe(24);
      expect(run(state, native(24, "keyboard")).effect.type).toBe("none");
    }
  });

  test("an ineligible native observation retires pending activation", () => {
    const proposed = run(initialButtonBehaviorState(), key(25), { executor: "native-peer" });
    const rejected = run(proposed.state, native(25, "keyboard"), { eligible: false });
    expect(rejected.state).toMatchObject({
      pendingNativeKeyOperation: null,
      pendingNativeProgrammaticOperation: null,
      completedOperation: 25,
    });
    expect(run(rejected.state, native(25, "keyboard"), { eligible: true }).effect.type).toBe(
      "none",
    );
  });

  test("cancel retires delegated operation while a fresh assistive click works", () => {
    const proposed = run(initialButtonBehaviorState(), key(21), { executor: "native-peer" });
    const cancelled = run(proposed.state, { type: "button-cancel", reason: "focus-loss" });
    expect(cancelled.state.completedOperation).toBe(21);
    expect(run(cancelled.state, native(21, "keyboard")).effect.type).toBe("none");
    expect(run(cancelled.state, native(22, "assistive")).effect).toEqual({
      type: "activate",
      operation: 22,
      cause: "assistive",
    });
  });

  test("lifecycle cancellation retires every active route", () => {
    for (const reason of ["disabled", "hidden", "detached", "disposed"] as const) {
      const pending = run(initialButtonBehaviorState(), key(26), { executor: "native-peer" }).state;
      const cancelled = run(pending, { type: "button-cancel", reason });
      expect(cancelled.state).toMatchObject({
        pointerArm: null,
        keyArm: null,
        pendingNativeKeyOperation: null,
        pendingNativeProgrammaticOperation: null,
        completedOperation: 26,
      });
      expect(run(cancelled.state, native(26, "keyboard")).effect.type).toBe("none");
    }
  });

  test("native programmatic execution requests click before semantic activation", () => {
    const request: ButtonControlInput = {
      type: "button-programmatic-activation",
      id: 1,
      operation: 23,
    };
    const proposed = run(initialButtonBehaviorState(), request, { executor: "native-peer" });
    expect(proposed.effect).toEqual({ type: "request-native-activation", operation: 23 });
    expect(proposed.state.completedOperation).toBe(-1);
    const duplicateRequest = run(proposed.state, request, { executor: "native-peer" });
    expect(duplicateRequest.effect).toEqual({ type: "none" });
    expect(duplicateRequest.state).toBe(proposed.state);
    const observed = run(proposed.state, native(23, "programmatic"));
    expect(observed.effect).toEqual({ type: "activate", operation: 23, cause: "programmatic" });
    expect(run(observed.state, native(23, "programmatic")).effect.type).toBe("none");
  });

  test("custom pointer facts cannot be routed through a native executor", () => {
    expect(() =>
      run(initialButtonBehaviorState(), pointer("down", 24), { executor: "native-peer" }),
    ).toThrow("pointer input requires the shared executor");
  });

  test("native default follows eventual public press cancellation without changing propagation", () => {
    expect(buttonNativeDefault({ type: "ignored" })).toBe("allow");
    expect(buttonNativeDefault({ type: "stop-propagation" })).toBe("allow");
    expect(buttonNativeDefault({ type: "prevent-default" })).toBe("suppress");
    expect(buttonNativeDefault({ type: "consume" })).toBe("suppress");
  });

  test("shared programmatic and fresh native clicks use bounded scalar deduplication", () => {
    const first = run(initialButtonBehaviorState(), {
      type: "button-programmatic-activation",
      id: 1,
      operation: 30,
    });
    expect(first.effect).toEqual({ type: "activate", operation: 30, cause: "programmatic" });
    expect(run(first.state, native(30, "assistive")).effect.type).toBe("none");
    expect(run(first.state, native(31, "assistive")).effect.type).toBe("activate");
  });

  test("an older native observation does not clear a newer pointer arm", () => {
    let state = run(initialButtonBehaviorState(), key(32), { executor: "native-peer" }).state;
    state = run(state, pointer("down", 33)).state;
    const older = run(state, native(32, "keyboard"));
    expect(older.effect.type).toBe("activate");
    expect(older.state.pointerArm?.operation).toBe(33);
    expect(run(older.state, pointer("up", 33)).effect).toEqual({
      type: "activate",
      operation: 33,
      cause: "pointer",
    });
  });

  test("a synchronous native programmatic click retires a held native Space gesture", () => {
    let state = run(initialButtonBehaviorState(), key(40, { key: " ", code: "Space" }), {
      executor: "native-peer",
    }).state;
    const request = run(
      state,
      { type: "button-programmatic-activation", id: 1, operation: 41 },
      { executor: "native-peer" },
    );
    state = request.state;
    expect(request.effect).toEqual({ type: "request-native-activation", operation: 41 });

    const programmatic = run(state, native(41, "programmatic"));
    state = programmatic.state;
    expect(programmatic.effect).toEqual({
      type: "activate",
      operation: 41,
      cause: "programmatic",
    });
    expect(state.pendingNativeKeyOperation).toBeNull();

    const spaceClick = run(state, native(40, "keyboard"));
    expect(spaceClick.effect.type).toBe("none");
  });

  test("route-local cancellation preserves overlapping gestures", () => {
    let state = run(initialButtonBehaviorState(), pointer("down", 50)).state;
    state = run(state, key(51, { key: "x", code: "KeyX" }), {
      response: { type: "consume" },
    }).state;
    expect(run(state, pointer("up", 50)).effect).toEqual({
      type: "activate",
      operation: 50,
      cause: "pointer",
    });

    state = run(initialButtonBehaviorState(), key(52, { key: " ", code: "Space" })).state;
    state = run(state, pointer("cancel", 53)).state;
    expect(run(state, key(52, { kind: "up", key: " ", code: "Space" })).effect).toEqual({
      type: "activate",
      operation: 52,
      cause: "keyboard",
    });
  });

  test("a native pointer held across a programmatic click still activates", () => {
    let state = run(
      initialButtonBehaviorState(),
      { type: "button-native-pointer", id: 1, operation: 60, phase: "down", pointerId: 1 },
      { executor: "native-peer" },
    ).state;
    const request = run(
      state,
      { type: "button-programmatic-activation", id: 1, operation: 61 },
      { executor: "native-peer" },
    );
    state = run(request.state, native(61, "programmatic")).state;
    const pointerClick = run(state, native(60, "pointer"));
    expect(pointerClick.effect).toEqual({ type: "activate", operation: 60, cause: "pointer" });
  });
});
