import { expect, test } from "bun:test";

import { createLegacyWorkerInputEvent } from "./legacy-worker-input-event.ts";

test("SDL1 hosts keep fixed click detail and only the fields they expose", () => {
  const view = {};
  const event = createLegacyWorkerInputEvent(
    "keydown",
    { x: 12, y: 34, detail: 3, key: "a", code: "KeyA", keyCode: 65, shift: true },
    { view, detail: "one" },
  ) as Event & Record<string, unknown>;
  expect(event.bubbles).toBe(true);
  expect(event.cancelable).toBe(true);
  expect(event.clientX).toBe(12);
  expect(event.screenY).toBe(34);
  expect(event.detail).toBe(1);
  expect(event.view).toBe(view);
  expect(event.keyCode).toBe(65);
  expect(event.which).toBe(65);
  expect(event.shiftKey).toBe(true);
  expect((event.getModifierState as (key: string) => boolean)("Shift")).toBe(false);
  expect("offsetX" in event).toBe(false);
  expect("deltaY" in event).toBe(false);
});

test("DOSBox keypress and wheel retain their SDL1-specific event values", () => {
  const event = createLegacyWorkerInputEvent(
    "keypress",
    { key: ">", code: "Period", keyCode: 190, detail: 2, deltaY: -3, deltaMode: 1 },
    { view: {}, detail: "reported", offsets: true, wheel: "delta-mode" },
    62,
  ) as Event & Record<string, unknown>;
  expect(event.keyCode).toBe(62);
  expect(event.which).toBe(62);
  expect(event.charCode).toBe(62);
  expect(event.detail).toBe(2);
  expect(event.offsetX).toBe(0);
  expect(event.deltaY).toBe(-3);
  expect(event.deltaMode).toBe(1);
});

test("Executor can query the reported modifier state", () => {
  const event = createLegacyWorkerInputEvent(
    "keydown",
    { shift: true, ctrl: false, alt: true, meta: false },
    { view: {}, detail: "reported", offsets: true, wheel: "delta", modifierState: "reported" },
  ) as Event & Record<string, unknown>;
  const get = event.getModifierState as (key: string) => boolean;
  expect(get("Shift")).toBe(true);
  expect(get("Control")).toBe(false);
  expect(get("Alt")).toBe(true);
  expect(get("Meta")).toBe(false);
  expect("deltaMode" in event).toBe(false);
});
