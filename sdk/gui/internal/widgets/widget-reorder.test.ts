import { expect, jest, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import type { Rect, WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { REORDER_ARM_HOLD_MS } from "./widget.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function drag(
  id: WidgetId,
  phase: "start" | "move" | "end" | "cancel",
  point: { readonly x: number; readonly y: number },
  start = { x: 10, y: 10 },
): Extract<WidgetEvent, { type: "drag" }> {
  return {
    type: "drag",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    startX: start.x,
    startY: start.y,
    clientX: point.x,
    clientY: point.y,
    deltaX: point.x - start.x,
    deltaY: point.y - start.y,
    stepX: point.x - start.x,
    stepY: point.y - start.y,
    bounds: { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 },
    modifiers,
  };
}

function measured(rect: Rect) {
  return { type: "rect" as const, rect };
}

function mountStrip() {
  const renderer = new RecordingRenderer();
  const first = new Box().cursor("pointer").reorderItem("first");
  const second = new Box().cursor("pointer").reorderItem("second");
  const host = new Box().reorderable({ onReorder() {}, axis: "x" }).children([first, second]);
  host.mount(renderer, "root");
  return { renderer, first, second, host };
}

function pushStripRects(renderer: RecordingRenderer) {
  const host = { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 };
  const first = { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 };
  const second = { left: 20, top: 0, right: 40, bottom: 20, width: 20, height: 20 };
  renderer.commandResults.push(measured(host), measured(first), measured(second));
}

test("reorder items keep their pointer cursor on a click", () => {
  const { renderer, first } = mountStrip();

  expect(renderer.emit(drag(first.id, "start", { x: 10, y: 10 }))).toEqual({
    type: "prevent-default",
  });
  expect(first.state.paint.cursor).toBe("pointer");
  expect(first.state.paint.opacity).toBeUndefined();

  expect(renderer.emit(drag(first.id, "end", { x: 10, y: 10 }))).toEqual({
    type: "prevent-default",
  });
  expect(first.state.paint.cursor).toBe("pointer");
});

test("reorder items keep their pointer cursor until the drag threshold", () => {
  const { renderer, first } = mountStrip();

  renderer.emit(drag(first.id, "start", { x: 10, y: 10 }));
  expect(renderer.emit(drag(first.id, "move", { x: 12, y: 10 }))).toEqual({
    type: "prevent-default",
  });
  expect(first.state.paint.cursor).toBe("pointer");
  expect(first.state.paint.opacity).toBeUndefined();

  renderer.emit(drag(first.id, "end", { x: 12, y: 10 }));
});

test("reorder items switch to grabbing once the pointer starts dragging", () => {
  const { renderer, first } = mountStrip();
  renderer.emit(drag(first.id, "start", { x: 10, y: 10 }));
  pushStripRects(renderer);

  expect(renderer.emit(drag(first.id, "move", { x: 20, y: 10 }))).toEqual({
    type: "prevent-default",
  });
  expect(first.state.paint.cursor).toBe("grabbing");
  expect(first.state.paint.opacity).toBe(0.4);

  pushStripRects(renderer);
  expect(renderer.emit(drag(first.id, "end", { x: 20, y: 10 }))).toEqual({ type: "consume" });
  expect(first.state.paint.cursor).toBe("pointer");
  expect(first.state.paint.opacity).toBeUndefined();
});

test("reorder items switch to grabbing after a click-and-hold", () => {
  jest.useFakeTimers();
  try {
    const { renderer, first } = mountStrip();
    renderer.emit(drag(first.id, "start", { x: 10, y: 10 }));
    expect(first.state.paint.cursor).toBe("pointer");

    jest.advanceTimersByTime(REORDER_ARM_HOLD_MS);
    expect(first.state.paint.cursor).toBe("grabbing");
    expect(first.state.paint.opacity).toBe(0.4);

    expect(renderer.emit(drag(first.id, "end", { x: 10, y: 10 }))).toEqual({
      type: "prevent-default",
    });
    expect(first.state.paint.cursor).toBe("pointer");
  } finally {
    jest.useRealTimers();
  }
});
