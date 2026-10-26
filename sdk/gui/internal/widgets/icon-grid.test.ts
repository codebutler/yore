import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import type { Rect, WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { IconGrid } from "./icon-grid.ts";
import { IconGridLabel } from "./icon-grid-label.ts";
import { type Widget, accentColor, transparentColor } from "./widget.ts";
import { colorPaint } from "../../canvas-surface.ts";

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

test("IconGrid exposes stable semantic tile widgets", () => {
  const source = { paths: () => ["/Home/readme.txt"] };
  const grid = new IconGrid().tile(new Box(), { id: "/Home/readme.txt" });
  const configured: Widget | undefined = grid
    .tileWidget("/Home/readme.txt")
    ?.fileDragSource(source);

  expect(grid.tileWidget("/Home/readme.txt")).toBe(configured);
  expect(grid.tileWidget("/Home/missing.txt")).toBeUndefined();

  const renderer = new RecordingRenderer();
  grid.mount(renderer, "root");
  expect(renderer.mounts[0].root.children[0].state.interactions.fileDragSource).toBe(true);
});

test("large icon grids realize nearby tiles and reveal keyboard selection", () => {
  const grid = new IconGrid().w(320).h(200);
  for (let index = 0; index < 1000; index++) grid.tile(new Box(), { id: String(index) });
  const mounted = grid.mount(new RecordingRenderer(), "large-grid");
  const spacer = grid.childNodes[0]!;
  expect(spacer.childNodes.length).toBeLessThan(35);
  grid.value(["997"]);
  expect(grid.handleKey({ key: "ArrowRight" })).toBe(true);
  expect(grid.selectedIds()).toEqual(["998"]);
  expect(grid.tileWidget("998")?.lifecycle).toBe("mounted");
  expect(grid.handleKey({ key: "End" })).toBe(true);
  expect(grid.selectedIds()).toEqual(["999"]);
  expect(grid.handleKey({ key: "Home" })).toBe(true);
  expect(grid.selectedIds()).toEqual(["0"]);
  expect(grid.handleKey({ key: "PageDown" })).toBe(true);
  expect(grid.selectedIds()).not.toEqual(["0"]);
  expect(spacer.childNodes.length).toBeLessThan(35);
  mounted.dispose();
});

test("IconGrid typeahead selects a matching label", () => {
  const grid = new IconGrid()
    .iconTile({ id: "a", icon: "file", label: "Alpha" })
    .iconTile({ id: "b", icon: "file", label: "Beta" });
  grid.mount(new RecordingRenderer(), "typeahead-grid");
  expect(grid.handleKey({ key: "B" })).toBe(true);
  expect(grid.selectedIds()).toEqual(["b"]);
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
  expect(grid.selectedIds()).toEqual(["inside"]);

  expect(renderer.emit(drag(grid.id, "end", { x: 607, y: 451 }))).toEqual({ type: "consume" });
  expect(grid.state.paint.cursor).toBeUndefined();
  expect(marquee.lifecycle).toBe("disposed");
});

test("IconGrid marquee stays under the pointer when its content is scrolled", () => {
  const grid = new IconGrid().tile(new Box(), { id: "inside" });
  const renderer = new RecordingRenderer();
  grid.mount(renderer, "root");
  renderer.emit({ type: "scroll", id: grid.id, left: 17, top: 53, width: 600, height: 800 });
  renderer.emit(drag(grid.id, "start", { x: 313, y: 333 }));
  const marquee = grid.childNodes.at(-1)!;
  renderer.commandResults.push(
    measured({ left: 290, top: 142, right: 759, bottom: 494, width: 469, height: 352 }),
    measured({ left: 500, top: 350, right: 580, bottom: 410, width: 80, height: 60 }),
  );
  renderer.emit(drag(grid.id, "move", { x: 607, y: 451 }));

  expect(marquee.state.layout).toMatchObject({
    left: { unit: "px", value: 37 },
    top: { unit: "px", value: 243 },
    width: { unit: "px", value: 300 },
    height: { unit: "px", value: 120 },
  });
  expect(grid.selectedIds()).toEqual(["inside"]);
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
  expect(grid.selectedIds()).toEqual(["a"]);
  expect(ring(grid)).toEqual(handedOff);

  grid.clear();
  expect(ring(grid)).toEqual(own);
});

test("an icon tile's name follows tileWidth set after it", () => {
  const grid = new IconGrid().iconTile({ id: "a", icon: "file", label: "A long name" });
  const label = () => {
    const walk = (w: Widget): Widget | null =>
      w instanceof IconGridLabel
        ? w
        : ((w.childNodes as Widget[]).map(walk).find((x) => x !== null) ?? null);
    return walk(grid)!;
  };
  expect(label().state.layout.maxWidth).toEqual({ unit: "px", value: 72 });
  grid.tileWidth(48);
  expect(label().state.layout.maxWidth).toEqual({ unit: "px", value: 40 });
});

test("IconGrid groups share one selection and clear with their headings", () => {
  const grid = new IconGrid()
    .group("Apps")
    .iconTile({ id: "a", icon: "file", label: "A", selected: true })
    .group("Libraries")
    .iconTile({ id: "b", icon: "file", label: "B" });
  expect(grid.childNodes).toHaveLength(2);
  expect(grid.childNodes[0]?.state.semantics).toMatchObject({ role: "group", label: "Apps" });
  expect(grid.childNodes[1]?.state.semantics).toMatchObject({ role: "group", label: "Libraries" });
  expect(grid.selectedIds()).toEqual(["a"]);
  grid.tileWidth(96);
  expect(grid.state.layout.mode).toBe("column");
  expect(grid.tileWidget("b")?.state.layout.width).toEqual({ unit: "px", value: 96 });
  grid.value(["b"]);
  expect(grid.selectedIds()).toEqual(["b"]);
  grid.clear();
  expect(grid.childNodes).toHaveLength(0);
  expect(grid.selectedIds()).toEqual([]);
});
