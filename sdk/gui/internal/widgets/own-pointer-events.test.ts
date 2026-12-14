// Generic Widget.onOwn* background pointer/click events (Slice 2b).

import { expect, test } from "bun:test";
import type { WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import { required as requiredFixture } from "../../../std/testing/required.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Text } from "./text.ts";

const bounds = { left: 10, top: 20, right: 210, bottom: 140, width: 200, height: 120 };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function pointer(id: WidgetId, phase: "down" | "move" | "up"): WidgetEvent {
  return {
    type: "pointer",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: phase === "up" ? 0 : 1,
    clientX: 35,
    clientY: 55,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds,
    modifiers,
  };
}

function press(id: WidgetId, clickCount = 1): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 35,
    clientY: 55,
    clickCount,
    pointerType: "mouse",
    bounds,
    modifiers,
  };
}

test("onOwn* ignores descendant events and fires on own hits with local coordinates", () => {
  const local = recordingEnvironment();
  const child = new Button("Child");
  const surface = new Box().children([child]);
  const seen: string[] = [];
  surface
    .onOwnMouseDown((e) => void seen.push(`down ${String(e.x)},${String(e.y)}`))
    .onOwnMouseMove((e) => void seen.push(`move ${String(e.x)},${String(e.y)}`))
    .onOwnMouseUp((e) => void seen.push(`up ${String(e.x)},${String(e.y)}`))
    .onOwnClick((e) => void seen.push(`click ${String(e.x)},${String(e.y)}`))
    .onOwnDoubleClick((e) => void seen.push(`dbl ${String(e.x)},${String(e.y)}`));

  local.environment.mount(surface);
  const tree = requiredFixture(local.renderer.mounts.at(-1), "expected mount");

  local.renderer.emit(pointer(child.id, "down"), tree);
  local.renderer.emit(pointer(child.id, "move"), tree);
  local.renderer.emit(pointer(child.id, "up"), tree);
  local.renderer.emit(press(child.id, 1), tree);
  local.renderer.emit(press(child.id, 2), tree);
  // Press began on child, release/press reported on surface: must NOT fire click!
  local.renderer.emit(press(surface.id, 1), tree);
  expect(seen).toEqual([]);

  // Own press sequence
  local.renderer.emit(pointer(surface.id, "down"), tree);
  local.renderer.emit(pointer(surface.id, "move"), tree);
  local.renderer.emit(pointer(surface.id, "up"), tree);
  local.renderer.emit(press(surface.id, 1), tree);
  local.renderer.emit(press(surface.id, 2), tree);
  expect(seen).toEqual([
    "down 25,35",
    "move 25,35",
    "up 25,35",
    "click 25,35",
    "click 25,35",
    "dbl 25,35",
  ]);
  local.environment.dispose();
});

test("onOwnMouse* suppresses events while a drag is active", () => {
  const local = recordingEnvironment();
  const source = new Text("drag").draggable(true);
  const surface = new Box().child(source);
  const moves: number[] = [];
  surface.onOwnMouseMove(() => {
    moves.push(1);
  });
  local.environment.mount(surface);
  const tree = requiredFixture(local.renderer.mounts.at(-1), "expected mount");

  local.renderer.emit(pointer(source.id, "down"), tree);
  local.renderer.emit({ ...pointer(source.id, "move"), clientX: 80, movementX: 45 }, tree);
  local.renderer.emit(pointer(surface.id, "move"), tree);
  expect(moves).toEqual([]);
  local.renderer.emit(pointer(source.id, "up"), tree);
  local.renderer.emit(pointer(surface.id, "move"), tree);
  expect(moves).toEqual([1]);
  local.environment.dispose();
});
