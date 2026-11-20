import { expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import type { ControlState } from "../../platform/renderer/types.ts";
import {
  MountedSliderController,
  type MountedSliderSnapshot,
} from "./mounted-slider-controller.ts";
import {
  MountedSliderInputCoordinator,
  type MountedSliderInputHooks,
} from "./mounted-slider-input.ts";

const fixture = () => {
  let snapshot: MountedSliderSnapshot = {
    id: 1,
    value: "50",
    min: 0,
    max: 100,
    step: 1,
    authoredRevision: 0,
  };
  let throwInput = false;
  let inputCallback = () => {};
  const changes = { count: 0 };
  const control: { -readonly [K in keyof ControlState]: ControlState[K] } = {
    value: "50",
    min: 0,
    max: 100,
    step: 1,
  };
  const controller = new MountedSliderController(1, {
    current: () => true,
    eligible: () => true,
    capture: () => () => true,
    snapshot: () => snapshot,
    control: () => control,
    commitSemantic: (value) => {
      snapshot = { ...value, authoredRevision: 0 };
      control.value = value.value;
    },
    rollbackSemantic: (value) => {
      snapshot = value;
      control.value = value.value;
    },
    prepareProjection: () => ({ commit() {}, rollback() {}, publish() {} }),
    dispatchInput: () => {
      inputCallback();
      if (throwInput) throw new Error("input failed");
      return { type: "ignored" };
    },
    dispatchChange: () => {
      changes.count++;
      return { type: "ignored" };
    },
    projectActive() {},
    releaseLogicalCapture() {},
    retire() {},
  });
  const input = new MountedSliderInputCoordinator();
  let targetController = controller;
  const hooks: MountedSliderInputHooks = {
    target: () => ({
      controller: targetController,
      current: () => true,
      value: () => snapshot.value,
    }),
    dispatchPointer: () => ({ type: "ignored" }),
    requestFocus() {},
    keyExecutor: () => "shared",
    prepareKey() {},
  };
  return {
    input,
    hooks,
    controller,
    changes,
    control,
    setTarget: (value: MountedSliderController) => {
      targetController = value;
    },
    onInput: (callback: () => void) => {
      inputCallback = callback;
    },
    setThrowInput: (value: boolean) => {
      throwInput = value;
    },
  };
};

const pointerDown = (operation: number) => ({
  type: "slider-pointer" as const,
  id: 1,
  operation,
  phase: "down" as const,
  pointerId: operation,
  fraction: 0.75,
  onThumb: false,
  streamCapture: "confirmed" as const,
  sample: {
    pointerId: operation,
    pointerType: "mouse" as const,
    primary: true,
    button: 0,
    buttons: 1,
    detail: 1,
    clientX: 0,
    clientY: 0,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  },
});

const arrow = (): KeyInput => ({
  kind: "down",
  key: "ArrowRight",
  code: "ArrowRight",
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
});

test("superseded and replayed pointer starts keep only the live correlation", () => {
  const { input, hooks } = fixture();
  input.receive(pointerDown(1), { type: "ignored" }, false, hooks);
  input.receive(pointerDown(2), { type: "ignored" }, false, hooks);
  expect(input.pendingPointerCount).toBe(1);
  input.receive(pointerDown(1), { type: "ignored" }, false, hooks);
  expect(input.pendingPointerCount).toBe(1);
  expect(input.pointerFraction(2, 1)).toBe(0.75);
});

test("a throwing shared input publication retires its key route and a fresh key succeeds", () => {
  const { input, hooks, setThrowInput } = fixture();
  setThrowInput(true);
  expect(() => input.key(1, arrow(), { type: "ignored" }, false, hooks)).toThrow("input failed");
  expect(input.pendingKeyCount).toBe(0);
  setThrowInput(false);
  expect(input.key(1, arrow(), { type: "ignored" }, false, hooks)?.handled).toBe(true);
});

test("native key preparation failures retire exactly that route and permit recovery", () => {
  const { input, hooks } = fixture();
  let failing: "down" | "up" | null = "down";
  hooks.keyExecutor = () => "native-peer";
  hooks.prepareKey = (_id, _operation, _key, phase) => {
    if (phase === failing) throw new Error(`${phase} failed`);
  };
  expect(() => input.key(1, arrow(), { type: "ignored" }, false, hooks)).toThrow("down failed");
  expect(input.pendingKeyCount).toBe(0);

  failing = null;
  input.key(1, arrow(), { type: "ignored" }, false, hooks);
  expect(input.pendingKeyCount).toBe(1);
  failing = "up";
  expect(() => input.key(1, { ...arrow(), kind: "up" }, { type: "ignored" }, false, hooks)).toThrow(
    "up failed",
  );
  expect(input.pendingKeyCount).toBe(0);
  failing = null;
  expect(input.key(1, arrow(), { type: "ignored" }, false, hooks)?.handled).toBe(true);
});

test("an old receive cannot prune a delayed pointer owned by a replacement controller", () => {
  const old = fixture();
  const replacement = fixture();
  old.input.receive(pointerDown(1), { type: "ignored" }, false, old.hooks);
  old.onInput(() => {
    old.controller.cancel();
    old.setTarget(replacement.controller);
    old.input.receive(pointerDown(2), { type: "ignored" }, false, old.hooks);
  });
  old.input.receive(
    { type: "slider-capture-result", id: 1, operation: 1, pointerId: 1, result: "confirmed" },
    { type: "ignored" },
    false,
    old.hooks,
  );
  expect(old.input.pointerFraction(2, 1)).toBe(0.75);
  expect(old.input.pendingPointerCount).toBe(1);
});

test("reentrant native preparation preserves a newer same-key correlation", () => {
  const { input, hooks } = fixture();
  hooks.keyExecutor = () => "native-peer";
  let newer = 0;
  hooks.prepareKey = () => {
    newer = input.beginKey(1, "ArrowRight");
    throw new Error("prepare failed");
  };
  expect(() => input.key(1, arrow(), { type: "ignored" }, false, hooks)).toThrow("prepare failed");
  expect(input.pendingKeyCount).toBe(1);
  expect(input.endKey(1, "ArrowRight")).toBe(newer);
});

test("a declared page step runs Page keys through shared policy even on a native peer", () => {
  const { input, hooks, control } = fixture();
  hooks.keyExecutor = () => "native-peer";
  const prepared: string[] = [];
  hooks.prepareKey = (_id, _operation, key, phase) => void prepared.push(`${key}:${phase}`);
  const page = (kind: "down" | "up") => ({ ...arrow(), key: "PageUp", code: "PageUp", kind });
  // Without one, the native range pages itself.
  input.key(1, page("down"), { type: "ignored" }, false, hooks);
  input.key(1, page("up"), { type: "ignored" }, false, hooks);
  expect(prepared).toEqual(["PageUp:down", "PageUp:up"]);
  expect(control.value).toBe("50");
  prepared.length = 0;
  control.pageStep = 25;
  const down = input.key(1, page("down"), { type: "ignored" }, false, hooks);
  expect(down?.nativeDefault).toBe("suppress");
  expect(control.value).toBe("75");
  input.key(1, page("up"), { type: "ignored" }, false, hooks);
  expect(prepared).toEqual([]);
});

test("page-stop marks run Page keys through shared policy on a native peer; a scale runs every key", () => {
  const { input, hooks, control } = fixture();
  hooks.keyExecutor = () => "native-peer";
  const prepared: string[] = [];
  hooks.prepareKey = (_id, _operation, key, phase) => void prepared.push(`${key}:${phase}`);
  const key = (name: string, kind: "down" | "up") => ({ ...arrow(), key: name, code: name, kind });
  control.marks = [{ value: 60 }, { value: 80, pageStop: false }, { value: 90 }];
  const down = input.key(1, key("PageUp", "down"), { type: "ignored" }, false, hooks);
  input.key(1, key("PageUp", "up"), { type: "ignored" }, false, hooks);
  expect(down?.nativeDefault).toBe("suppress");
  expect(control.value).toBe("60");
  // An arrow is still the native peer's without a scale.
  input.key(1, key("ArrowRight", "down"), { type: "ignored" }, false, hooks);
  input.key(1, key("ArrowRight", "up"), { type: "ignored" }, false, hooks);
  expect(prepared).toEqual(["ArrowRight:down", "ArrowRight:up"]);
  expect(control.value).toBe("60");
  prepared.length = 0;
  control.scale = [
    { from: 0, to: 50, share: 1 },
    { from: 50, to: 100, share: 3 },
  ];
  const arrowDown = input.key(1, key("ArrowRight", "down"), { type: "ignored" }, false, hooks);
  input.key(1, key("ArrowRight", "up"), { type: "ignored" }, false, hooks);
  expect(arrowDown?.nativeDefault).toBe("suppress");
  expect(control.value).toBe("61");
  input.key(1, key("End", "down"), { type: "ignored" }, false, hooks);
  input.key(1, key("End", "up"), { type: "ignored" }, false, hooks);
  expect(control.value).toBe("100");
  expect(prepared).toEqual([]);
});

test("a held key's repeats run through shared policy on a native peer and settle once on release", () => {
  const { input, hooks, control, controller, changes } = fixture();
  hooks.keyExecutor = () => "native-peer";
  const prepared: string[] = [];
  hooks.prepareKey = (_id, _operation, key, phase) => void prepared.push(`${key}:${phase}`);
  const key = (kind: "down" | "up", repeat: boolean) => ({ ...arrow(), kind, repeat });
  // The first press is the native peer's.
  input.key(1, key("down", false), { type: "ignored" }, false, hooks);
  expect(prepared).toEqual(["ArrowRight:down"]);
  // Its repeats are the shared policy's: the value moves live, no change.
  for (let i = 0; i < 4; i++) {
    const r = input.key(1, key("down", true), { type: "ignored" }, false, hooks);
    expect(r?.nativeDefault).toBe("suppress");
  }
  expect(control.value).toBe("54");
  expect(changes.count).toBe(0);
  expect(input.heldKeyCount).toBe(1);
  // The hold ended the first press's native correlation.
  expect(prepared).toEqual(["ArrowRight:down", "ArrowRight:up"]);
  // Release: one change, and no native key-up for the hold.
  const up = input.key(1, key("up", false), { type: "ignored" }, false, hooks);
  expect(up?.nativeDefault).toBe("suppress");
  expect(changes.count).toBe(1);
  expect(input.heldKeyCount).toBe(0);
  expect(input.pendingKeyCount).toBe(0);
  expect(controller.pendingRouteCount).toBe(0);
  expect(prepared).toEqual(["ArrowRight:down", "ArrowRight:up"]);
});

test("a key-up after its hold already ended takes the ordinary path", () => {
  const { input, hooks, controller } = fixture();
  hooks.keyExecutor = () => "native-peer";
  const prepared: string[] = [];
  hooks.prepareKey = (_id, operation, key, phase) =>
    void prepared.push(`${key}:${phase}:${String(operation)}`);
  const key = (kind: "down" | "up", repeat: boolean) => ({ ...arrow(), kind, repeat });
  input.key(1, key("down", false), { type: "ignored" }, false, hooks);
  input.key(1, key("down", true), { type: "ignored" }, false, hooks);
  // Something else ended the hold's operation (it is no longer live).
  for (const operation of controller.liveOperations()) controller.cancelOperation(operation);
  const held = input.heldKeyCount;
  expect(held).toBe(1);
  const before = prepared.length;
  input.key(1, key("up", false), { type: "ignored" }, false, hooks);
  expect(input.heldKeyCount).toBe(0);
  expect(input.pendingKeyCount).toBe(0);
  // The ordinary up path ran: the native peer hears the key-up.
  expect(prepared.length).toBe(before + 1);
  expect(prepared.at(-1)).toMatch(/^ArrowRight:up:/);
});
