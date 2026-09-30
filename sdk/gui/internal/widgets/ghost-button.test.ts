import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { GhostButton } from "./ghost-button.ts";
import { INHERIT_PAINT } from "./widget.ts";

const bounds = { left: 10, top: 20, right: 40, bottom: 50, width: 30, height: 30 };
const modifiers = { shift: false, alt: false, ctrl: true, meta: false };

test("GhostButton preserves the semantic label constructor and fluent compatibility", () => {
  const button = new GhostButton("Close")
    .paint({ foreground: INHERIT_PAINT })
    .tabIndex(-1)
    .hidden();

  expect(button.state.content.text).toBe("Close");
  expect(button.state.paint.recipe).toBe("ghost-button");
  expect(button.state.paint.foreground).toEqual({ token: "inherit" });
  expect(button.state.semantics).toMatchObject({ role: "button", focusable: false, tabIndex: -1 });
  expect(button.isHidden()).toBe(true);
  button.setHidden(false);
  expect(button.isHidden()).toBe(false);
});

test("GhostButton projects renderer-neutral pointer presses into the fluent event shape", () => {
  const renderer = new RecordingRenderer();
  const samples: Array<{ left: number; bottom: number; ctrl: boolean }> = [];
  const button = new GhostButton().onPointerPress((event) => {
    samples.push({ left: event.left, bottom: event.bottom, ctrl: event.ctrl });
    event.preventDefault();
    event.consume();
  });
  const mounted = button.mount(renderer, "root");

  const response = renderer.emit({
    type: "pointer",
    id: button.id,
    phase: "down",
    pointerId: 4,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: 1,
    clientX: 15,
    clientY: 25,
    pressure: 0.5,
    bounds,
    modifiers,
  });

  expect(samples).toEqual([{ left: 10, bottom: 50, ctrl: true }]);
  expect(response).toEqual({ type: "consume" });
  mounted.dispose();
});

test("GhostButton click callbacks expose flattened anchor bounds", () => {
  const renderer = new RecordingRenderer();
  const samples: Array<{ left: number; bottom: number }> = [];
  const button = new GhostButton().onClick((event) => {
    samples.push({ left: event.left, bottom: event.bottom });
  });
  const mounted = button.mount(renderer, "root");

  renderer.emit({
    type: "press",
    id: button.id,
    button: 0,
    clientX: 15,
    clientY: 25,
    clickCount: 1,
    bounds,
    modifiers,
  });

  expect(samples).toEqual([{ left: 10, bottom: 50 }]);
  mounted.dispose();
});
