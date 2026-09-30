import { colorPaint } from "../../toolkit.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import type { Rect, WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { IconGrid } from "./icon-grid.ts";
import { type Widget, accentColor, transparentColor } from "./widget.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function drag(
  id: WidgetId,
  phase: "start" | "move" | "end" | "cancel",
  point: { readonly x: number; readonly y: number },
  start = { x: 313, y: 333 },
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
    bounds: { left: 290, top: 142, right: 759, bottom: 494, width: 469, height: 352 },
    modifiers,
  };
}

function measured(rect: Rect) {
  return { type: "rect" as const, rect };
}

test("IconGrid configures and exposes stable semantic tile widgets", () => {
  let configured: Widget | undefined;
  const source = { paths: () => ["/Home/readme.txt"] };
  const grid = new IconGrid().tile(new Box(), {
    id: "/Home/readme.txt",
    configure: (tile) => {
      configured = tile.fileDragSource(source);
    },
  });

  expect(grid.tileWidget("/Home/readme.txt")).toBe(configured);
  expect(grid.tileWidget("/Home/missing.txt")).toBeUndefined();

  const renderer = new RecordingRenderer();
  grid.mount(renderer, "root");
  expect(renderer.mounts[0].root.children[0].state.interactions.fileDragSource).toBe(true);
});

test("IconGrid can keep a navigation-only tile visually enabled", () => {
  const grid = new IconGrid().tile(new Box(), {
    id: "/Home/Folder",
    selectable: false,
    dimmed: false,
  });

  expect(grid.tileWidget("/Home/Folder")?.state.paint.opacity).toBeUndefined();
  expect(grid.tileWidget("/Home/Folder")?.state.semantics.disabled).toBe(false);
});

test("IconGrid marquee snaps to its local grid and uses a crosshair only while dragging", () => {
  const grid = new IconGrid().tile(new Box(), { id: "inside" });
  const renderer = new RecordingRenderer();
  grid.mount(renderer, "root");

  expect(renderer.emit(drag(grid.id, "start", { x: 313, y: 333 }))).toEqual({
    type: "prevent-default",
  });
  const marquee = grid.childNodes.at(-1)!;
  renderer.commandResults.push(
    measured({ left: 290, top: 142, right: 759, bottom: 494, width: 469, height: 352 }),
    measured({ left: 500, top: 350, right: 580, bottom: 410, width: 80, height: 60 }),
  );
  expect(renderer.emit(drag(grid.id, "move", { x: 607, y: 451 }))).toEqual({
    type: "prevent-default",
  });

  expect(grid.state.paint.cursor).toBe("crosshair");
  expect(marquee.state.layout).toMatchObject({
    left: { unit: "px", value: 20 },
    top: { unit: "px", value: 190 },
    width: { unit: "px", value: 300 },
    height: { unit: "px", value: 120 },
  });
  expect(grid.selectedIds()).toEqual(new Set(["inside"]));

  expect(renderer.emit(drag(grid.id, "end", { x: 607, y: 451 }))).toEqual({ type: "consume" });
  expect(grid.state.paint.cursor).toBeUndefined();
  expect(marquee.lifecycle).toBe("disposed");
});

test("IconGrid is one Tab stop with one focus ring: its own, or the selected tile's", () => {
  const ring = (grid: IconGrid) => grid.state.paint.states?.focus?.outline;
  const own = { color: colorPaint(accentColor(0.55)), width: 1, offset: -1, pattern: "dashed" };
  const handedOff = {
    color: colorPaint(transparentColor()),
    width: 1,
    offset: -1,
    pattern: "dashed",
  };

  const empty = new IconGrid();
  expect(empty.state.control.focusStop).toBe(true);
  // Never the browser's own outline: the grid always declares a focus ring.
  expect(ring(empty)).toEqual(own);

  const grid = new IconGrid()
    .tile(new Box(), { id: "a" })
    .tile(new Box(), { id: "b", selected: true });
  expect(ring(grid)).toEqual(handedOff);
  grid.mount(new RecordingRenderer(), "root");

  grid.value([]);
  expect(ring(grid)).toEqual(own);
  expect(grid.handleKey({ key: "ArrowRight" })).toBe(true);
  expect(grid.selectedIds()).toEqual(new Set(["a"]));
  expect(ring(grid)).toEqual(handedOff);

  grid.clear();
  expect(ring(grid)).toEqual(own);
});
