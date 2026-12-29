import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { describe, expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { Box } from "./widgets/box.ts";
import type { WidgetEvent, WidgetEventResponse, WidgetId } from "../../platform/renderer/types.ts";
import { dragOwner, type DragSample } from "./drag-gesture.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const bounds = { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 };

function pointer(
  id: WidgetId,
  phase: "down" | "move" | "up" | "cancel",
  clientX: number,
  clientY = 10,
  pointerId = 1,
): Extract<WidgetEvent, { type: "pointer" }> {
  return {
    type: "pointer",
    id,
    phase,
    pointerId,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: phase === "up" || phase === "cancel" ? 0 : 1,
    detail: 1,
    clientX,
    clientY,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds,
    modifiers,
  };
}

function press(id: WidgetId): Extract<WidgetEvent, { type: "press" }> {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 40,
    clientY: 10,
    clickCount: 1,
    pointerType: "mouse",
    bounds,
    modifiers,
  };
}

function mountDragHost() {
  const drags: DragSample[] = [];
  const presses: WidgetId[] = [];
  const child = new Box();
  const blocked = new Box().noDrag();
  const host = new Box().children([child, blocked]);
  host.onDrag((event) => {
    drags.push(event);
    return { type: "prevent-default" } satisfies WidgetEventResponse;
  });
  host.onClick(() => {
    presses.push(host.id);
  });
  const renderer = new RecordingRenderer();
  widgetKernel(host).mount(renderer, "root");
  return { renderer, host, child, blocked, drags, presses };
}

test("only the left button drags", () => {
  const { renderer, host, drags } = mountDragHost();
  for (const button of [1, 2, 3, 4]) {
    for (const [phase, x] of [
      ["down", 10],
      ["move", 60],
      ["up", 60],
    ] as const)
      renderer.emit({ ...pointer(host.id, phase, x), button, buttons: 8 });
  }
  expect(drags).toEqual([]);
  renderer.emit(pointer(host.id, "down", 10));
  renderer.emit(pointer(host.id, "move", 60));
  expect(drags.length).toBeGreaterThan(0);
});

describe("dragOwner", () => {
  test("is the nearest drag listener unless a blocker sits below it", () => {
    expect(
      dragOwner([
        { id: 3, drag: false, dragBlock: false },
        { id: 2, drag: true, dragBlock: false },
        { id: 1, drag: true, dragBlock: false },
      ]),
    ).toBe(2);
    expect(
      dragOwner([
        { id: 3, drag: false, dragBlock: true },
        { id: 2, drag: true, dragBlock: false },
      ]),
    ).toBeNull();
    // A listener's own block does not stop its own drag.
    expect(dragOwner([{ id: 2, drag: true, dragBlock: true }])).toBe(2);
  });
});

describe("shared drag recognition", () => {
  test("a pointer stream over a child becomes the owner's drag", () => {
    const { renderer, host, child, drags } = mountDragHost();
    const down = renderer.emit(pointer(child.id, "down", 10));
    expect(down).toEqual({ type: "prevent-default" });
    renderer.emit(pointer(child.id, "move", 25, 14));
    renderer.emit(pointer(child.id, "move", 40, 20));
    renderer.emit(pointer(child.id, "up", 40, 20));

    expect(drags.map((event) => event.phase)).toEqual(["start", "move", "move", "end"]);
    expect(drags.every((event) => event.id === host.id)).toBe(true);
    expect(drags[1]).toMatchObject({ deltaX: 15, deltaY: 4, stepX: 15, stepY: 4 });
    expect(drags[2]).toMatchObject({ deltaX: 30, deltaY: 10, stepX: 15, stepY: 6 });
    expect(drags[3]).toMatchObject({ startX: 10, startY: 10, clientX: 40, stepX: 0 });
    // The owner holds the stream while it drags, and lets it go at the end.
    const captures = renderer.commands.filter(
      (command) => command.type === "capture-pointer" || command.type === "release-pointer",
    );
    expect(captures).toEqual([
      { type: "capture-pointer", id: host.id, pointerId: 1 },
      { type: "release-pointer", id: host.id, pointerId: 1 },
    ]);
  });

  test("a press on a drag-blocking child starts no drag", () => {
    const { renderer, blocked, drags } = mountDragHost();
    renderer.emit(pointer(blocked.id, "down", 10));
    renderer.emit(pointer(blocked.id, "move", 60));
    renderer.emit(pointer(blocked.id, "up", 60));
    expect(drags).toEqual([]);
  });

  test("the click a real drag ends in is swallowed; a still press clicks", () => {
    const { renderer, host, drags, presses } = mountDragHost();
    renderer.emit(pointer(host.id, "down", 10));
    renderer.emit(pointer(host.id, "move", 30));
    renderer.emit(pointer(host.id, "up", 30));
    expect(renderer.emit(press(host.id))).toEqual({ type: "consume" });
    expect(presses).toEqual([]);

    renderer.emit(pointer(host.id, "down", 10));
    renderer.emit(pointer(host.id, "move", 12));
    renderer.emit(pointer(host.id, "up", 12));
    renderer.emit(press(host.id));
    expect(presses).toEqual([host.id]);
    expect(drags.filter((event) => event.phase === "start")).toHaveLength(2);
  });

  test("a drag's click window closes after its input turn", async () => {
    const { renderer, host, presses } = mountDragHost();
    renderer.emit(pointer(host.id, "down", 10));
    renderer.emit(pointer(host.id, "move", 30));
    // Released outside the owner: no click follows.
    renderer.emit(pointer(host.id, "up", 30));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // A later activation (a key, a program) is a real press.
    renderer.emit(press(host.id));
    expect(presses).toEqual([host.id]);
  });

  test("a host-cancelled stream cancels the drag at its last position", () => {
    const { renderer, host, drags } = mountDragHost();
    renderer.emit(pointer(host.id, "down", 10));
    renderer.emit(pointer(host.id, "move", 50));
    requiredFixtureValue(
      renderer.mounts.at(-1),
      "a host-cancelled stream cancels the drag at its last position requires renderer.mounts.at(-1)",
    ).inputs.cancelPointerGestures(null);
    expect(drags.map((event) => event.phase)).toEqual(["start", "move", "cancel"]);
    expect(drags[2]).toMatchObject({ clientX: 50, deltaX: 40, stepX: 0 });
    // The stream is over: later samples on it drag nothing.
    renderer.emit(pointer(host.id, "move", 70));
    expect(drags).toHaveLength(3);
  });

  test("a pointer cancel sample cancels the drag", () => {
    const { renderer, host, drags } = mountDragHost();
    renderer.emit(pointer(host.id, "down", 10));
    renderer.emit(pointer(host.id, "cancel", 20));
    expect(drags.map((event) => event.phase)).toEqual(["start", "cancel"]);
  });

  test("a drag that outlives its owner ends silently", () => {
    const { renderer, host, child, drags } = mountDragHost();
    renderer.emit(pointer(child.id, "down", 10));
    host.dispose();
    renderer.emit(pointer(child.id, "move", 50));
    expect(drags.map((event) => event.phase)).toEqual(["start"]);
  });
});
