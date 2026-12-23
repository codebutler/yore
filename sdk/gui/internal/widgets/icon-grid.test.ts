import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { optionalTestKernel } from "../test-widget-node.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import type { Rect, WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { IconGrid } from "./icon-grid.ts";
import { IconGridLabel } from "./icon-grid-label.ts";
import { FileTile } from "./file-tile.ts";
import { signal } from "../../../std/signal.ts";
import type { Widget } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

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
  const configured: Widget | undefined = optionalTestKernel(
    grid.tileWidget("/Home/readme.txt"),
  )?.fileDragSource(source);

  expect(grid.tileWidget("/Home/readme.txt")).toBe(configured);
  expect(grid.tileWidget("/Home/missing.txt")).toBeUndefined();

  const renderer = new RecordingRenderer();
  widgetKernel(grid).mount(renderer, "root");
  expect(renderer.mounts[0].root.children[0].state.interactions.fileDragSource).toBe(true);
});

test("large icon grids realize nearby tiles and reveal keyboard selection", () => {
  const grid = new IconGrid().w(320).h(200);
  for (let index = 0; index < 1000; index++) grid.tile(new Box(), { id: String(index) });
  const mounted = widgetKernel(grid).mount(new RecordingRenderer(), "large-grid");
  const spacer = grid.childNodes[0];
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

test("virtual icon navigation skips disabled Home, stays in a row, and scrolls minimally", () => {
  const grid = new IconGrid().w(320).h(200);
  for (let index = 0; index < 200; index++)
    grid.tile(new Box(), { id: String(index), selectable: index !== 0 });
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "virtual-navigation");
  grid.value(["50"]);
  expect(grid.handleKey({ key: "Home" })).toBe(true);
  expect(grid.selectedIds()).toEqual(["1"]);
  grid.value(["2"]);
  expect(grid.handleKey({ key: "ArrowRight" })).toBe(true);
  expect(grid.selectedIds()).toEqual(["2"]);
  grid.value(["17"]);
  expect(grid.handleKey({ key: "ArrowDown" })).toBe(true);
  expect(grid.selectedIds()).toEqual(["20"]);
  expect(renderer.commands.filter((command) => command.type === "scroll-to").at(-1)).toMatchObject({
    type: "scroll-to",
    top: 24,
  });
  mounted.dispose();
});

test("virtual icon wrappers retire offscreen while tile content survives", () => {
  const content = Array.from({ length: 1000 }, () => new Box());
  const grid = new IconGrid().w(320).h(200);
  const needed: string[] = [];
  grid.onTileNeeded((id) => needed.push(id));
  content.forEach((widget, index) => grid.tile(widget, { id: String(index) }));
  const mounted = widgetKernel(grid).mount(new RecordingRenderer(), "virtual-lifecycle");
  const first = requiredFixtureValue(
    grid.tileWidget("0"),
    'virtual icon wrappers retire offscreen while tile content survives requires grid.tileWidget("0")',
  );
  expect(grid.revealTile("500")).toBe(true);
  expect(first.lifecycle).toBe("disposed");
  expect(content[0].lifecycle).not.toBe("disposed");
  expect(grid.revealTile("0")).toBe(true);
  expect(grid.tileWidget("0")).not.toBe(first);
  expect(needed.filter((id) => id === "0").length).toBeGreaterThan(1);
  const pending = requiredFixtureValue(
    grid.tileWidget("700"),
    'virtual icon wrappers retire offscreen while tile content survives requires grid.tileWidget("700")',
  );
  for (let index = 701; index < 850; index++) grid.tileWidget(String(index));
  expect(pending.lifecycle).toBe("disposed");
  expect(content[700].lifecycle).not.toBe("disposed");
  mounted.dispose();
  grid.dispose();
  expect(content[700].lifecycle).toBe("disposed");
});

test("data-backed icon grids build only visible content and release it on scroll", () => {
  const made: Box[] = [];
  const grid = new IconGrid().w(320).h(200);
  grid.data(
    Array.from({ length: 100_000 }, (_, index) => ({
      id: String(index),
      title: `File ${String(index)}`,
    })),
    () => {
      const tile = new Box().h(24);
      made.push(tile);
      return tile;
    },
  );
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "on-request-grid");
  expect(made.length).toBeLessThan(40);
  const first = made[0];
  const release = grid.holdTile("0");
  renderer.emit({ type: "scroll", id: grid.id, left: 0, top: 30_000, width: 320, height: 200 });
  expect(grid.visibleTileWidget("0")).toBeDefined();
  expect(first.lifecycle).not.toBe("disposed");
  expect(made.length).toBeLessThan(80);
  release();
  expect(grid.visibleTileWidget("0")).toBeUndefined();
  expect(first.lifecycle).toBe("disposed");
  expect(grid.revealTile("99999")).toBe(true);
  expect(grid.visibleTileWidget("99999")).toBeDefined();
  expect(made.length).toBeLessThan(120);
  mounted.dispose();
});

test("data-backed icon grids keep overlapping tiles through 200 one-row scrolls", () => {
  const made: Box[] = [];
  const grid = new IconGrid().w(320).h(200);
  grid.data(
    Array.from({ length: 100_000 }, (_, index) => ({ id: String(index) })),
    () => {
      const content = new Box().h(24);
      made.push(content);
      return content;
    },
  );
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "sustained-grid");
  renderer.emit({ type: "resize", id: grid.id, width: 320, height: 200 });
  const firstWindow = made.length;
  const retained = requiredFixtureValue(
    grid.visibleTileWidget("15"),
    'data-backed icon grids keep overlapping tiles through 200 one-row scrolls requires grid.visibleTileWidget("15")',
  );
  const sameRow = grid.holdTile("0");
  const secondHold = grid.holdTile("0");
  let maxPerStep = 0;
  for (let step = 1; step <= 200; step++) {
    const before = made.length;
    renderer.emit({
      type: "scroll",
      id: grid.id,
      left: 0,
      top: step * 32,
      width: 320,
      height: 3_200_000,
    });
    maxPerStep = Math.max(maxPerStep, made.length - before);
    if (step === 1) expect(grid.visibleTileWidget("15")).toBe(retained);
  }
  expect(maxPerStep).toBeLessThanOrEqual(6);
  expect(made.length).toBeLessThan(firstWindow + 200 * 6);
  expect(grid.visibleTileWidget("0")).toBeDefined();
  sameRow();
  expect(grid.visibleTileWidget("0")).toBeDefined();
  secondHold();
  expect(grid.visibleTileWidget("0")).toBeUndefined();
  mounted.dispose();
});

test("a held offscreen tile follows a column change until its final release", () => {
  const grid = new IconGrid().w(320).h(200);
  grid.data(
    Array.from({ length: 1000 }, (_, index) => ({ id: String(index) })),
    () => new Box().h(24),
  );
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "held-resize-grid");
  const first = grid.holdTile("10");
  const second = grid.holdTile("10");
  renderer.emit({ type: "scroll", id: grid.id, left: 0, top: 3000, width: 320, height: 32_000 });
  const tile = requiredFixtureValue(
    grid.visibleTileWidget("10"),
    'a held offscreen tile follows a column change until its final release requires grid.visibleTileWidget("10")',
  );
  expect(tile.lifecycle).toBe("mounted");
  renderer.emit({ type: "resize", id: grid.id, width: 450, height: 200 });
  expect(optionalTestKernel(tile.parent)?.state.layout.left).toEqual({ unit: "px", value: 186 });
  expect(optionalTestKernel(tile.parent)?.state.layout.top).toEqual({ unit: "px", value: 74 });
  first();
  expect(tile.lifecycle).toBe("mounted");
  second();
  expect(tile.lifecycle).toBe("disposed");
  mounted.dispose();
});

test("a file drag source survives autoscroll and receives its end event", () => {
  const grid = new IconGrid().w(320).h(200);
  let ended = 0;
  grid.onTileNeeded((id, tile) => {
    if (id !== "0") return;
    let release: (() => void) | null = null;
    widgetKernel(tile).fileDragSource({
      paths: () => [id],
      onStart: () => {
        release = grid.holdTile(id);
      },
      onEnd: () => {
        release?.();
        ended++;
      },
    });
  });
  grid.data(
    Array.from({ length: 1000 }, (_, index) => ({ id: String(index) })),
    () => new Box(),
  );
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "dragged-grid");
  const source = requiredFixtureValue(
    grid.visibleTileWidget("0"),
    'a file drag source survives autoscroll and receives its end event requires grid.visibleTileWidget("0")',
  );
  expect(renderer.emit({ type: "file-drag-start", id: source.id }).type).toBe("file-drag-start");
  renderer.emit({ type: "scroll", id: grid.id, left: 0, top: 20_000, width: 320, height: 200 });
  expect(source.lifecycle).toBe("mounted");
  renderer.emit({ type: "file-drag-end", id: source.id });
  expect(ended).toBe(1);
  expect(source.lifecycle).toBe("disposed");
  mounted.dispose();
});

test("virtual icon tiles handle press, context press, and marquee", () => {
  const grid = new IconGrid().w(320).h(200);
  for (let index = 0; index < 1000; index++) grid.tile(new Box(), { id: String(index) });
  const contexts: string[] = [];
  grid.onTileContextMenu(({ id }) => contexts.push(id));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "virtual-interactions");
  const tile = requiredFixtureValue(
    grid.tileWidget("0"),
    'virtual icon tiles handle press, context press, and marquee requires grid.tileWidget("0")',
  );
  renderer.emit({
    type: "press",
    id: tile.id,
    button: 0,
    clientX: 500,
    clientY: 350,
    clickCount: 1,
    bounds: { left: 500, top: 350, right: 580, bottom: 410, width: 80, height: 60 },
    modifiers,
  });
  expect(grid.selectedIds()).toEqual(["0"]);
  renderer.emit({ type: "context-press", id: tile.id, clientX: 500, clientY: 350, modifiers });
  expect(contexts).toEqual(["0"]);
  grid.value([]);
  renderer.emit(drag(grid.id, "start", { x: 313, y: 333 }));
  const visible = grid.childNodes[0].childNodes.length;
  renderer.commandResults.push(
    measured({ left: 290, top: 142, right: 759, bottom: 494, width: 469, height: 352 }),
    ...Array.from({ length: visible }, (_, index) =>
      measured(
        index === 0
          ? { left: 500, top: 350, right: 580, bottom: 410, width: 80, height: 60 }
          : { left: 100, top: 100, right: 180, bottom: 160, width: 80, height: 60 },
      ),
    ),
  );
  renderer.emit(drag(grid.id, "move", { x: 607, y: 451 }));
  expect(grid.selectedIds()).toEqual(["0"]);
  renderer.emit(drag(grid.id, "end", { x: 607, y: 451 }));
  mounted.dispose();
});

test("IconGrid opens a tile once on a touch double-tap and on a mouse double-click", () => {
  const grid = new IconGrid()
    .iconTile({ id: "a", icon: "file", label: "Alpha" })
    .iconTile({ id: "b", icon: "file", label: "Beta" });
  const opened: string[] = [];
  grid.onOpen((id) => opened.push(id));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "touch-open-grid");
  const tile = requiredFixtureValue(grid.tileWidget("a"), 'requires grid.tileWidget("a")');
  const press = (clickCount: number, pointerType: "mouse" | "touch") =>
    renderer.emit({
      type: "press",
      id: tile.id,
      button: 0,
      clientX: 10,
      clientY: 10,
      clickCount,
      pointerType,
      bounds: { left: 0, top: 0, right: 80, bottom: 60, width: 80, height: 60 },
      modifiers,
    });
  press(1, "touch");
  press(2, "touch");
  expect(opened).toEqual(["a"]);
  press(1, "mouse");
  expect(opened).toEqual(["a"]);
  press(2, "mouse");
  expect(opened).toEqual(["a", "a"]);
  mounted.dispose();
});

test("IconGrid typeahead selects a matching label", () => {
  const grid = new IconGrid()
    .iconTile({ id: "a", icon: "file", label: "Alpha" })
    .iconTile({ id: "b", icon: "file", label: "Beta" });
  widgetKernel(grid).mount(new RecordingRenderer(), "typeahead-grid");
  expect(grid.handleKey({ key: "B" })).toBe(true);
  expect(grid.selectedIds()).toEqual(["b"]);
});

test("IconGrid can keep a navigation-only tile visually enabled", () => {
  const grid = new IconGrid().tile(new Box(), {
    id: "/Home/Folder",
    selectable: false,
    dimmed: false,
  });

  expect(optionalTestKernel(grid.tileWidget("/Home/Folder"))?.state.paint.opacity).toBeUndefined();
  expect(optionalTestKernel(grid.tileWidget("/Home/Folder"))?.state.semantics.disabled).toBe(false);
});

test("IconGrid marquee snaps to its local grid and uses a crosshair only while dragging", () => {
  const grid = new IconGrid().tile(new Box(), { id: "inside" });
  const renderer = new RecordingRenderer();
  widgetKernel(grid).mount(renderer, "root");

  expect(renderer.emit(drag(grid.id, "start", { x: 313, y: 333 }))).toEqual({
    type: "prevent-default",
  });
  const marquee = requiredFixtureValue(
    grid.childNodes.at(-1),
    "IconGrid marquee snaps to its local grid and uses a crosshair only while dragging requires grid.childNodes.at(-1)",
  );
  renderer.commandResults.push(
    measured({ left: 290, top: 142, right: 759, bottom: 494, width: 469, height: 352 }),
    measured({ left: 500, top: 350, right: 580, bottom: 410, width: 80, height: 60 }),
  );
  expect(renderer.emit(drag(grid.id, "move", { x: 607, y: 451 }))).toEqual({
    type: "prevent-default",
  });

  expect(widgetKernel(grid).state.paint.cursor).toBe("crosshair");
  expect(widgetKernel(marquee).state.layout).toMatchObject({
    left: { unit: "px", value: 20 },
    top: { unit: "px", value: 190 },
    width: { unit: "px", value: 300 },
    height: { unit: "px", value: 120 },
  });
  expect(grid.selectedIds()).toEqual(["inside"]);

  expect(renderer.emit(drag(grid.id, "end", { x: 607, y: 451 }))).toEqual({ type: "consume" });
  expect(widgetKernel(grid).state.paint.cursor).toBeUndefined();
  expect(marquee.lifecycle).toBe("disposed");
});

test("IconGrid marquee stays under the pointer when its content is scrolled", () => {
  const grid = new IconGrid().tile(new Box(), { id: "inside" });
  const renderer = new RecordingRenderer();
  widgetKernel(grid).mount(renderer, "root");
  renderer.emit({ type: "scroll", id: grid.id, left: 17, top: 53, width: 600, height: 800 });
  renderer.emit(drag(grid.id, "start", { x: 313, y: 333 }));
  const marquee = requiredFixtureValue(
    grid.childNodes.at(-1),
    "IconGrid marquee stays under the pointer when its content is scrolled requires grid.childNodes.at(-1)",
  );
  renderer.commandResults.push(
    measured({ left: 290, top: 142, right: 759, bottom: 494, width: 469, height: 352 }),
    measured({ left: 500, top: 350, right: 580, bottom: 410, width: 80, height: 60 }),
  );
  renderer.emit(drag(grid.id, "move", { x: 607, y: 451 }));

  expect(widgetKernel(marquee).state.layout).toMatchObject({
    left: { unit: "px", value: 37 },
    top: { unit: "px", value: 243 },
    width: { unit: "px", value: 300 },
    height: { unit: "px", value: 120 },
  });
  expect(grid.selectedIds()).toEqual(["inside"]);
});

test("IconGrid is one Tab stop with one focus ring: its own, or the selected tile's", () => {
  const ring = (grid: IconGrid) => widgetKernel(grid).state.paint.states?.focus?.focusRing;
  const own = "inside";
  const handedOff = "none";

  const empty = new IconGrid();
  expect(widgetKernel(empty).state.control.focusStop).toBe(true);
  // Never the browser's own outline: the grid always declares a focus ring.
  expect(ring(empty)).toEqual(own);

  const grid = new IconGrid()
    .tile(new Box(), { id: "a" })
    .tile(new Box(), { id: "b", selected: true });
  expect(ring(grid)).toEqual(handedOff);
  widgetKernel(grid).mount(new RecordingRenderer(), "root");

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
    return requiredFixtureValue(
      walk(grid),
      "an icon tile's name follows tileWidth set after it requires walk(grid)",
    );
  };
  expect(widgetKernel(label()).state.layout.maxWidth).toEqual({ unit: "px", value: 72 });
  grid.tileWidth(48);
  expect(widgetKernel(label()).state.layout.maxWidth).toEqual({ unit: "px", value: 40 });
});

test("IconGrid groups share one selection and clear with their headings", () => {
  const grid = new IconGrid()
    .group("Apps")
    .iconTile({ id: "a", icon: "file", label: "A", selected: true })
    .group("Libraries")
    .iconTile({ id: "b", icon: "file", label: "B" });
  expect(grid.childNodes).toHaveLength(2);
  expect(optionalTestKernel(grid.childNodes[0])?.state.semantics).toMatchObject({
    role: "group",
    label: "Apps",
  });
  expect(optionalTestKernel(grid.childNodes[1])?.state.semantics).toMatchObject({
    role: "group",
    label: "Libraries",
  });
  expect(grid.selectedIds()).toEqual(["a"]);
  grid.tileWidth(96);
  expect(widgetKernel(grid).state.layout.mode).toBe("column");
  expect(optionalTestKernel(grid.tileWidget("b"))?.state.layout.width).toEqual({
    unit: "px",
    value: 96,
  });
  grid.value(["b"]);
  expect(grid.selectedIds()).toEqual(["b"]);
  grid.clear();
  expect(grid.childNodes).toHaveLength(0);
  expect(grid.selectedIds()).toEqual([]);
});

/** The key a user presses on `id`; whether it was consumed. */
function press(renderer: RecordingRenderer, id: WidgetId, key: string, shift = false) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    key,
    code: key,
    repeat: false,
    composing: false,
    modifiers: { ...modifiers, shift },
  });
}

function fileTile(grid: IconGrid, id: string): FileTile {
  const tile = grid.tileWidget(id)?.childNodes[0];
  if (!(tile instanceof FileTile)) throw new Error(`no file tile ${id}`);
  return tile;
}

test("fileTiles keeps a file's tile when only its title, picture or badge changes", () => {
  const files = signal([
    { id: "a", title: "Notes.txt", icon: "file" },
    { id: "b", title: "Cat.png" },
  ]);
  const grid = new IconGrid().w(320).h(200).bindFileTiles(files);
  widgetKernel(grid).mount(new RecordingRenderer(), "root");
  const [notes, cat] = [fileTile(grid, "a"), fileTile(grid, "b")];
  files.set([
    { id: "a", title: "Notes 2.txt", icon: "file" },
    { id: "b", title: "Cat.png", picture: "blob:cat" } as { id: string; title: string },
  ]);
  expect(fileTile(grid, "a")).toBe(notes);
  expect(fileTile(grid, "b")).toBe(cat);
  expect(notes.getTitle()).toBe("Notes 2.txt");
  expect(cat.getSpec()).toEqual({ fileImg: "blob:cat" });
  expect(grid.getFileTiles()).toEqual(files.get());

  files.set([{ id: "b", title: "Cat.png" }]);
  expect(grid.tileWidget("a")).toBeUndefined();
  expect(cat.lifecycle).toBe("disposed");
  expect(fileTile(grid, "b").getSpec()).toBe("px-file");
  grid.fileTiles(null);
  expect(grid.getFileTiles()).toEqual([]);
});

test("a selection asked for before its files arrive is made when they do", () => {
  const grid = new IconGrid().w(320).h(200);
  grid.value(["b"]).fileTiles([
    { id: "a", title: "A" },
    { id: "b", title: "B" },
  ]);
  expect(grid.selectedIds()).toEqual(["b"]);
  // The selected file stays selected while it is there.
  grid.fileTiles([
    { id: "b", title: "B" },
    { id: "c", title: "C" },
  ]);
  expect(grid.selectedIds()).toEqual(["b"]);
  grid.fileTiles([{ id: "c", title: "C" }]);
  expect(grid.selectedIds()).toEqual([]);
});

test("arrowKeys: the grid opens its selection with Enter; off, it leaves every key", () => {
  const grid = new IconGrid()
    .w(320)
    .h(200)
    .fileTiles([
      { id: "a", title: "A" },
      { id: "b", title: "B" },
    ]);
  const opened: string[] = [];
  grid.onOpen((id) => opened.push(id));
  const renderer = new RecordingRenderer();
  widgetKernel(grid).mount(renderer, "root");
  const { id } = renderer.mounts[0].root;

  grid.value(["b"]);
  press(renderer, id, "Enter");
  expect(opened).toEqual([]);
  grid.arrowKeys();
  expect(grid.isArrowKeys()).toBe(true);
  press(renderer, id, "Enter", true);
  expect(opened).toEqual([]);
  press(renderer, id, "Enter");
  expect(opened).toEqual(["b"]);
  grid.arrowKeys(false);
  press(renderer, id, "Enter");
  expect(opened).toEqual(["b"]);
});
