import { expect, test } from "bun:test";
import { bindLegacyWorkerInput, type LegacyWorkerInputCanvas } from "./legacy-worker-input.ts";

function harness() {
  const events: Partial<Record<string, (value?: unknown) => unknown>> = {};
  const sent: unknown[] = [];
  let captures = 0;
  let focus = 0;
  const canvas: LegacyWorkerInputCanvas = {
    measure: () => ({ left: 10, top: 20, width: 200, height: 100 }),
    focus: () => focus++,
    capturePointer: () => captures++,
    onPointer: (handler) => {
      events.pointer = handler as (value?: unknown) => unknown;
    },
    onWheel: (handler) => {
      events.wheel = handler as (value?: unknown) => unknown;
    },
    onKeyStroke: (handler) => {
      events.key = handler as (value?: unknown) => unknown;
    },
    onBlur: (handler) => {
      events.blur = handler;
    },
  };
  return {
    events,
    sent,
    canvas,
    worker: { postMessage: (message: unknown) => sent.push(message) },
    get captures() {
      return captures;
    },
    get focus() {
      return focus;
    },
  };
}

const modifiers = { ctrl: false, shift: false, alt: false, meta: false };

test("captured SDL input maps content coordinates and releases held keys on blur", () => {
  const h = harness();
  const stop = bindLegacyWorkerInput(h.canvas, h.worker, {
    release: "capture",
    wheelDeltaMode: true,
  });
  h.events.pointer?.({
    phase: "down",
    pointerId: 7,
    button: 0,
    clientX: 110,
    clientY: 70,
    modifiers,
  });
  h.events.key?.({
    kind: "down",
    key: "x",
    code: "KeyX",
    keyCode: 88,
    location: 0,
    repeat: false,
    ...modifiers,
  });
  h.events.wheel?.({ clientX: 110, clientY: 70, deltaY: 2, unit: "line" });
  expect(h.focus).toBe(1);
  expect(h.captures).toBe(1);
  expect(h.sent).toContainEqual(
    expect.objectContaining({ kind: "mousedown", fx: 0.5, fy: 0.5, buttons: 1 }),
  );
  expect(h.sent).toContainEqual(expect.objectContaining({ kind: "wheel", deltaMode: 1 }));
  h.events.blur?.();
  expect(h.sent).toContainEqual(expect.objectContaining({ kind: "keyup", code: "KeyX" }));
  expect(h.sent).toContainEqual(expect.objectContaining({ kind: "mouseup", buttons: 0 }));
  const count = h.sent.length;
  stop();
  h.events.key?.({
    kind: "down",
    key: "x",
    code: "KeyX",
    keyCode: 88,
    location: 0,
    repeat: false,
    ...modifiers,
  });
  expect(h.sent.length).toBe(count);
});

test("desktop release reaches a guest after the pointer leaves its canvas", () => {
  const h = harness();
  let desktop: ((event: unknown) => void) | null = null;
  const stop = bindLegacyWorkerInput(h.canvas, h.worker, {
    release: "desktop",
    clickDetail: true,
    onDesktopPointer: (handler) => {
      desktop = handler as (event: unknown) => void;
    },
  });
  h.events.pointer?.({
    phase: "down",
    pointerId: 1,
    button: 2,
    clientX: 60,
    clientY: 45,
    detail: 2,
    modifiers,
  });
  expect(h.captures).toBe(0);
  expect(h.sent).toContainEqual(
    expect.objectContaining({ kind: "mousedown", buttons: 2, detail: 2 }),
  );
  desktop?.({ phase: "up", button: "right", x: 400, y: 300, detail: 2, ...modifiers });
  expect(h.sent).toContainEqual(
    expect.objectContaining({ kind: "mouseup", buttons: 0, button: 2 }),
  );
  stop();
});

test("a press or key going down reports the user's gesture", () => {
  const h = harness();
  let gestures = 0;
  bindLegacyWorkerInput(h.canvas, h.worker, { release: "capture", onGesture: () => gestures++ });
  h.events.pointer?.({ phase: "move", pointerId: 1, button: 0, clientX: 0, clientY: 0, modifiers });
  expect(gestures).toBe(0);
  h.events.pointer?.({ phase: "down", pointerId: 1, button: 0, clientX: 0, clientY: 0, modifiers });
  const key = { key: "a", code: "KeyA", keyCode: 65, location: 0, repeat: false, ...modifiers };
  h.events.key?.({ kind: "down", ...key });
  h.events.key?.({ kind: "up", ...key });
  expect(gestures).toBe(2);
});
