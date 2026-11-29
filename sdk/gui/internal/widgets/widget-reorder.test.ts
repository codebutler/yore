import { widgetKernel } from "../widget-kernel-access.ts";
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
  const host = new Box().reorderable({ axis: "x" }).children([first, second]);
  widgetKernel(host).mount(renderer, "root");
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
  expect(widgetKernel(first).state.paint.cursor).toBe("pointer");
  expect(widgetKernel(first).state.paint.opacity).toBeUndefined();

  expect(renderer.emit(drag(first.id, "end", { x: 10, y: 10 }))).toEqual({
    type: "prevent-default",
  });
  expect(widgetKernel(first).state.paint.cursor).toBe("pointer");
});

test("reorder items keep their pointer cursor until the drag threshold", () => {
  const { renderer, first } = mountStrip();

  renderer.emit(drag(first.id, "start", { x: 10, y: 10 }));
  expect(renderer.emit(drag(first.id, "move", { x: 12, y: 10 }))).toEqual({
    type: "prevent-default",
  });
  expect(widgetKernel(first).state.paint.cursor).toBe("pointer");
  expect(widgetKernel(first).state.paint.opacity).toBeUndefined();

  renderer.emit(drag(first.id, "end", { x: 12, y: 10 }));
});

test("reorder items switch to grabbing once the pointer starts dragging", () => {
  const { renderer, first } = mountStrip();
  renderer.emit(drag(first.id, "start", { x: 10, y: 10 }));
  pushStripRects(renderer);

  expect(renderer.emit(drag(first.id, "move", { x: 20, y: 10 }))).toEqual({
    type: "prevent-default",
  });
  expect(widgetKernel(first).state.paint.cursor).toBe("grabbing");
  expect(widgetKernel(first).state.paint.opacity).toBe(0.4);

  pushStripRects(renderer);
  expect(renderer.emit(drag(first.id, "end", { x: 20, y: 10 }))).toEqual({ type: "consume" });
  expect(widgetKernel(first).state.paint.cursor).toBe("pointer");
  expect(widgetKernel(first).state.paint.opacity).toBeUndefined();
});

test("reorder items switch to grabbing after a click-and-hold", () => {
  jest.useFakeTimers();
  try {
    const { renderer, first } = mountStrip();
    renderer.emit(drag(first.id, "start", { x: 10, y: 10 }));
    expect(widgetKernel(first).state.paint.cursor).toBe("pointer");

    jest.advanceTimersByTime(REORDER_ARM_HOLD_MS);
    expect(widgetKernel(first).state.paint.cursor).toBe("grabbing");
    expect(widgetKernel(first).state.paint.opacity).toBe(0.4);

    expect(renderer.emit(drag(first.id, "end", { x: 10, y: 10 }))).toEqual({
      type: "prevent-default",
    });
    expect(widgetKernel(first).state.paint.cursor).toBe("pointer");
  } finally {
    jest.useRealTimers();
  }
});

test("a drag from another strip past the last item shows the line after that item", () => {
  const renderer = new RecordingRenderer();
  const mime = "application/x-test-adopt";
  const chip = new Box().reorderItem("chip");
  const source = new Box().reorderable({ mime }).child(chip);
  const first = new Box().reorderItem("first");
  const last = new Box().reorderItem("last");
  const adopted: unknown[] = [];
  const target = new Box()
    .reorderable({ mime })
    .onItemAdopt((move) => void adopted.push(move))
    .children([first, last]);
  widgetKernel(new Box().children([source, target])).mount(renderer, "root");
  // Source strip at y 0–20; target strip at y 40–60, items at x 0–20 and 20–40.
  const pushRects = () =>
    renderer.commandResults.push(
      measured({ left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 }),
      measured({ left: 0, top: 40, right: 200, bottom: 60, width: 200, height: 20 }),
      measured({ left: 0, top: 40, right: 20, bottom: 60, width: 20, height: 20 }),
      measured({ left: 20, top: 40, right: 40, bottom: 60, width: 20, height: 20 }),
    );
  renderer.emit(drag(chip.id, "start", { x: 10, y: 10 }));
  pushRects();
  renderer.emit(drag(chip.id, "move", { x: 150, y: 50 }));
  expect(widgetKernel(last).state.paint.borderRight?.width).toBe(2);
  expect(widgetKernel(first).state.paint.borderRight).toBeUndefined();
  pushRects();
  renderer.emit(drag(chip.id, "end", { x: 150, y: 50 }));
  expect(adopted).toEqual([{ item: "chip", target: null, after: true }]);
  expect(widgetKernel(last).state.paint.borderRight).toBeUndefined();
});
