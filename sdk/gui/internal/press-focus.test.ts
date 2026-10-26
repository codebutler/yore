// keepFocusOnPress(): a pointer press on a control that declares
// `pressFocus: "keep"` requests no focus in shared control policy (the Skia
// path, whose button and check executors are shared), and the DOM's native
// peer is told to keep its default focus off.

import { expect, test } from "bun:test";
import { RecordingRenderer, WidgetNode } from "../widget-kernel.ts";
import { Button } from "./widgets/button.ts";
import { widgetKernel } from "./widget-kernel-access.ts";

const sample = (down: boolean) => ({
  pointerId: 1,
  pointerType: "mouse" as const,
  primary: true,
  button: 0,
  buttons: down ? 1 : 0,
  clientX: 1,
  clientY: 1,
  bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
});

function pressButton(keep: boolean) {
  const renderer = new RecordingRenderer();
  const button = new Button("Copy");
  if (keep) button.keepFocusOnPress();
  let presses = 0;
  button.onClick(() => presses++);
  const mounted = button.mount(renderer, "desktop");
  const inputs = renderer.mounts[0].inputs;
  const pointer = (phase: "down" | "up") => ({
    type: "button-pointer" as const,
    id: button.id,
    operation: 1,
    phase,
    inside: true,
    sample: sample(phase === "down"),
  });
  inputs.button(pointer("down"));
  inputs.button(pointer("up"));
  const requested = renderer.focusRequests.map((request) => request.id);
  mounted.dispose();
  return { requested, presses, id: button.id };
}

test("keepFocusOnPress declares pressFocus keep", () => {
  const button = new Button("Copy").keepFocusOnPress();
  expect(widgetKernel(button).state.control.pressFocus).toBe("keep");
  expect(widgetKernel(new Button("Copy")).state.control.pressFocus).toBeUndefined();
});

test("a pressed button takes the focus by default", () => {
  const { requested, presses, id } = pressButton(false);
  expect(requested).toEqual([id]);
  expect(presses).toBe(1);
});

test("a keep-focus button is pressed without taking the focus", () => {
  const { requested, presses } = pressButton(true);
  expect(requested).toEqual([]);
  expect(presses).toBe(1);
});

test("a keep-focus check box toggles without taking the focus", () => {
  for (const keep of [false, true]) {
    const checkbox = new WidgetNode("checkbox")
      .control({ checked: false, enabled: true, ...(keep ? { pressFocus: "keep" } : {}) })
      .semantics({ checked: false });
    const renderer = new RecordingRenderer();
    const mounted = checkbox.mount(renderer, "check");
    const inputs = renderer.mounts[0].inputs;
    const operation = inputs.beginCheckOperation(checkbox.id, "pointer");
    const pointer = (phase: "down" | "up") =>
      inputs.check({
        type: "check-pointer",
        id: checkbox.id,
        operation,
        phase,
        inside: true,
        sample: sample(phase === "down"),
      });
    pointer("down");
    pointer("up");
    expect(checkbox.state.semantics.checked).toBe(true);
    expect(renderer.focusRequests.map((request) => request.id)).toEqual(keep ? [] : [checkbox.id]);
    mounted.dispose();
  }
});
