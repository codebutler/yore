import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import type { WidgetEvent, WidgetId } from "../../platform/renderer/types.ts";
import { recordingEnvironment } from "../test-environment.ts";
import { Box } from "./widgets/box.ts";
import { Text } from "./widgets/text.ts";
import { dragging } from "./drag-drop.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function pointer(
  id: WidgetId,
  phase: "down" | "move" | "up",
  x: number,
  y: number,
): Extract<WidgetEvent, { type: "pointer" }> {
  return {
    type: "pointer",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: phase === "up" ? 0 : 1,
    clientX: x,
    clientY: y,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds: { left: 0, top: 0, right: 80, bottom: 24, width: 80, height: 24 },
    modifiers,
  } as Extract<WidgetEvent, { type: "pointer" }>;
}

/** A window's worth of widgets in its own environment: a draggable source. */
function side() {
  const host = recordingEnvironment();
  const source = new Text("drag me").draggable(true);
  const ends: boolean[] = [];
  source.onDragEnd((e) => ends.push(e.dropped));
  const root = new Box().child(source);
  host.environment.mount(root);
  const tree = requiredFixtureValue(
    host.renderer.mounts.at(-1),
    "sdk/gui/internal/drag-drop.test.ts requires host.renderer.mounts.at(-1)",
  );
  const emit = (event: WidgetEvent) => host.renderer.emit(event, tree);
  return { host, source, ends, emit };
}

test("a press in one environment never ends a drag running in another", () => {
  const desktop = side();
  desktop.emit(pointer(desktop.source.id, "down", 10, 10));
  desktop.emit(pointer(desktop.source.id, "move", 60, 10));
  expect(dragging(desktop.source)).toBe(true);

  // A sandbox (a test run) presses its own draggable.
  const sandbox = side();
  sandbox.emit(pointer(sandbox.source.id, "down", 10, 10));
  sandbox.emit(pointer(sandbox.source.id, "move", 60, 10));
  expect(dragging(sandbox.source)).toBe(true);

  // The desktop's drag is untouched: still running, no DragEnd.
  expect(dragging(desktop.source)).toBe(true);
  expect(desktop.ends).toEqual([]);
  desktop.emit(pointer(desktop.source.id, "up", 60, 10));
  expect(dragging(desktop.source)).toBe(false);
  expect(desktop.ends).toEqual([false]);
  expect(dragging(sandbox.source)).toBe(true);
  desktop.host.environment.dispose();
  sandbox.host.environment.dispose();
});

test("a drag's targets are only its own window's", () => {
  const desktop = side();
  const target = new Box().allowDrop(true);
  const overs: string[] = [];
  target.onDragOver((e) => overs.push(e.state));
  desktop.host.environment.mount(new Box().child(target));
  // Everything measures over the pointer.
  const full = { left: 0, top: 0, right: 500, bottom: 500, width: 500, height: 500 };
  const command = desktop.host.renderer.command.bind(desktop.host.renderer);
  desktop.host.renderer.command = (tree, request) =>
    request.type === "measure" ? { type: "rect", rect: full } : command(tree, request);
  desktop.emit(pointer(desktop.source.id, "down", 10, 10));
  desktop.emit(pointer(desktop.source.id, "move", 60, 10));
  expect(dragging(desktop.source)).toBe(true);
  // The target sits in another root: it hears nothing.
  expect(overs).toEqual([]);
  desktop.emit(pointer(desktop.source.id, "up", 60, 10));
  desktop.host.environment.dispose();
});

/** A source and a drop target in one window, everything measured over the
 *  pointer; `wrap` is the target's parent. */
function oneWindow(wrap: Box) {
  const host = recordingEnvironment();
  const source = new Text("drag me").draggable(true);
  const target = new Box().allowDrop(true);
  const overs: string[] = [];
  const ends: boolean[] = [];
  target.onDragOver((e) => overs.push(e.state));
  source.onDragEnd((e) => ends.push(e.dropped));
  host.environment.mount(new Box().child(source).child(wrap.child(target)));
  const tree = requiredFixtureValue(host.renderer.mounts.at(-1), "mounted drag tree");
  const full = { left: 0, top: 0, right: 500, bottom: 500, width: 500, height: 500 };
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (t, request) =>
    request.type === "measure" ? { type: "rect", rect: full } : command(t, request);
  const emit = (event: WidgetEvent) => host.renderer.emit(event, tree);
  return { host, source, target, overs, ends, emit };
}

test("a drop target inside an inert or disabled widget takes no drop", () => {
  const cases: [Box, boolean][] = [
    [new Box(), true],
    [new Box().inert(true), false],
    [new Box().enabled(false), false],
  ];
  for (const [wrap, takes] of cases) {
    const w = oneWindow(wrap);
    w.emit(pointer(w.source.id, "down", 10, 10));
    w.emit(pointer(w.source.id, "move", 60, 10));
    w.emit(pointer(w.source.id, "up", 60, 10));
    expect(w.overs.includes("enter")).toBe(takes);
    expect(w.ends).toEqual([takes]);
    w.host.environment.dispose();
  }
});
