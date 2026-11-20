import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { describe, expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Slider } from "./slider.ts";
import {
  makeDesignSurface,
  type DesignChange,
  type DesignConnect,
  type DesignItem,
  type DesignTool,
} from "./design-surface.ts";

function setup(
  initial: DesignItem[] = [
    { id: "a", x: 20, y: 20, width: 40, height: 40 },
    { id: "b", x: 100, y: 20, width: 40, height: 40 },
  ],
) {
  const items = signal<readonly DesignItem[]>(initial);
  const selection = signal<string[]>([]);
  const tool = signal<DesignTool>({ kind: "pointer" });
  const changes: DesignChange[] = [];
  const phases: string[] = [];
  let mounts = 0;
  const surface = makeDesignSurface();
  surface
    .bindSurfaceSize(signal({ width: 200, height: 150 }))
    .grid(10)
    .bindSelection(selection)
    .onSelectionChange((ids) => {
      selection.set([...ids]);
    })
    .bindTool(tool)
    .onItemNeeded((item) => {
      mounts++;
      surface.itemContent(item.id, new Button(item.id));
    })
    .bindDesignItems(items)
    .onChange((change) => changes.push(change))
    .onGesture((phase) => phases.push(phase));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(surface).mount(renderer, "test");
  const capture = surface.childNodes[3];
  const bounds = { left: 0, top: 0, width: 200, height: 150, right: 200, bottom: 150 };
  function pointer(
    phase: "down" | "move" | "up" | "cancel",
    x: number,
    y: number,
    shift = false,
    alt = false,
  ) {
    if (phase === "down") renderer.commandResults.push({ type: "rect", rect: bounds });
    renderer.emit({
      type: "pointer",
      id: capture.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: phase === "up" ? 0 : 1,
      clientX: x,
      clientY: y,
      pressure: 0.5,
      bounds,
      modifiers: { ctrl: false, meta: false, shift, alt },
    });
  }
  return {
    items,
    selection,
    tool,
    changes,
    phases,
    surface,
    renderer,
    mounted,
    pointer,
    mounts: () => mounts,
  };
}

test("capture reserves touch gestures and corner handles use both diagonal cursors", () => {
  const s = setup();
  expect(widgetKernel(s.surface.childNodes[3]).state.paint.ownsTouch).toBe(true);
  s.selection.set(["a"]);
  const handles = s.surface.childNodes[2].childNodes.slice(1);
  expect(handles.map((handle) => widgetKernel(handle).state.paint.cursor)).toEqual([
    "nwse-resize",
    "ns-resize",
    "nesw-resize",
    "ew-resize",
    "nwse-resize",
    "ns-resize",
    "nesw-resize",
    "ew-resize",
  ]);
  s.mounted.dispose();
});

test("selection retains real inert widgets; interact releases exactly one subtree", () => {
  const s = setup();
  s.pointer("down", 35, 35);
  s.pointer("up", 35, 35);
  expect(s.selection.get()).toEqual(["a"]);
  s.pointer("down", 115, 35, true);
  s.pointer("up", 115, 35, true);
  expect(s.selection.get()).toEqual(["a", "b"]);
  expect(s.mounts()).toBe(2);
  const wrappers = s.surface.childNodes[1].childNodes;
  expect(wrappers.map((node) => widgetKernel(node).state.semantics.inert)).toEqual([true, true]);
  s.tool.set({ kind: "interact", id: "b" });
  expect(wrappers.map((node) => widgetKernel(node).state.semantics.inert)).toEqual([true, false]);
  expect(widgetKernel(s.surface.childNodes[3]).state.paint.pointerEvents).toBe("none");
  expect(widgetKernel(s.surface.childNodes[1]).state.paint.pointerEvents).toBe("auto");
  s.tool.set({ kind: "pointer" });
  expect(wrappers.map((node) => widgetKernel(node).state.semantics.inert)).toEqual([true, true]);
  expect(s.changes).toEqual([]);
  s.mounted.dispose();
});

test("group move previews real children, emits one frozen proposal, never edits the document", () => {
  const s = setup();
  s.selection.set(["a", "b"]);
  s.pointer("down", 35, 35);
  s.pointer("move", 48, 59);
  expect(s.changes).toEqual([]);
  expect(s.items.get()[0].x).toBe(20);
  expect(widgetKernel(s.surface.childNodes[1].childNodes[0]).state.layout.left).toEqual({
    unit: "px",
    value: 30,
  });
  s.pointer("up", 48, 59);
  expect(s.changes).toEqual([{ type: "move", ids: ["a", "b"], dx: 10, dy: 20 }]);
  expect(Object.isFrozen(s.changes[0])).toBe(true);
  expect(widgetKernel(s.surface.childNodes[1].childNodes[0]).state.layout.left).toEqual({
    unit: "px",
    value: 20,
  });
  expect(s.phases).toEqual(["begin", "end"]);
  s.mounted.dispose();
});

test("all eight handles propose bounded geometry without document mutation", () => {
  const resizeSamples: readonly [number, number, number, number][] = [
    [20, 20, -10, -10],
    [40, 20, 0, -10],
    [60, 20, 10, -10],
    [60, 40, 10, 0],
    [60, 60, 10, 10],
    [40, 60, 0, 10],
    [20, 60, -10, 10],
    [20, 40, -10, 0],
  ];
  for (const [x, y, dx, dy] of resizeSamples) {
    const s = setup();
    s.selection.set(["a"]);
    s.pointer("down", x, y);
    s.pointer("up", x + dx, y + dy);
    expect(s.changes[0]?.type).toBe("resize");
    expect(s.items.get()[0]).toEqual({ id: "a", x: 20, y: 20, width: 40, height: 40 });
    s.mounted.dispose();
  }
});

test("marquee, Alt bypass, cancellation and remote removal follow the contract", () => {
  const s = setup();
  s.pointer("down", 5, 5);
  s.pointer("up", 155, 70);
  expect(s.selection.get()).toEqual(["a", "b"]);
  expect(s.changes).toEqual([]);
  s.pointer("down", 35, 35);
  s.pointer("up", 48, 39, false, true);
  expect(s.changes[0]).toEqual({ type: "move", ids: ["a", "b"], dx: 13, dy: 4 });
  s.pointer("down", 35, 35);
  s.pointer("move", 70, 70);
  s.pointer("cancel", 70, 70);
  expect(s.changes).toHaveLength(1);
  s.pointer("down", 35, 35);
  s.items.set([s.items.get()[1]]);
  s.pointer("up", 90, 90);
  expect(s.changes).toHaveLength(1);
  expect(s.selection.get()).toEqual(["b"]);
  s.mounted.dispose();
});

test("unchanged item identities retain children; create is a value-only proposal", () => {
  const s = setup();
  s.items.set([...s.items.get()]);
  expect(s.mounts()).toBe(2);
  s.tool.set({ kind: "create", token: "control" });
  s.pointer("down", 180, 130);
  s.pointer("up", 250, 200);
  expect(s.changes).toEqual([
    { type: "create", token: "control", x: 180, y: 130, width: 20, height: 20, dragged: true },
  ]);
  s.pointer("down", 50, 50);
  s.pointer("up", 50, 50);
  expect(s.changes[1]).toMatchObject({ type: "create", dragged: false });
  s.mounted.dispose();
});

test("locked items remain selectable without moving; unselectable items stay outside selection", () => {
  const s = setup([
    { id: "a", x: 20, y: 20, width: 40, height: 40, locked: true },
    { id: "b", x: 100, y: 20, width: 40, height: 40, selectable: false },
  ]);
  s.pointer("down", 35, 35);
  s.pointer("up", 70, 80);
  expect(s.selection.get()).toEqual(["a"]);
  expect(s.changes).toEqual([]);
  s.pointer("down", 115, 35);
  s.pointer("up", 115, 35);
  expect(s.selection.get()).toEqual([]);
  s.mounted.dispose();
});

test("remote replacement with a surviving id continues from gesture-start geometry", () => {
  const s = setup();
  s.pointer("down", 35, 35);
  s.pointer("move", 45, 45);
  s.items.set(s.items.get().map((item) => ({ ...item, x: item.x + 5 })));
  s.pointer("up", 55, 55);
  expect(s.changes).toEqual([{ type: "move", ids: ["a"], dx: 20, dy: 20 }]);
  expect(s.items.get()[0].x).toBe(25);
  s.mounted.dispose();
});

test("retained content owns its reactive scope across item reconciliation", () => {
  const item = { id: "a", x: 0, y: 0, width: 100, height: 30 };
  const items = signal<readonly DesignItem[]>([item]);
  const label = signal("before");
  const child = new Button();
  const surface = makeDesignSurface();
  surface
    .onItemNeeded((item) => surface.itemContent(item.id, child.bindText(label)))
    .bindDesignItems(items);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(surface).mount(renderer, "test");
  items.set([item]);
  label.set("after");
  expect(widgetKernel(child).state.content.text).toBe("after");
  mounted.dispose();
  label.set("disposed");
  expect(widgetKernel(child).state.content.text).toBe("after");
});

test("topmost selectable content wins regardless of inertness or lock; only nonselectable content falls through", () => {
  const underneath = { id: "under", x: 20, y: 20, width: 80, height: 60 };
  const top = { ...underneath, id: "top", locked: true };
  const decoration = { ...underneath, id: "paint", selectable: false };
  const s = setup([underneath, top, decoration]);
  // Pointer mode makes every content subtree inert; inert does not mean
  // unselectable. A locked item must still occlude selection beneath it.
  expect(
    s.surface.childNodes[1].childNodes.every((node) => widgetKernel(node).state.semantics.inert),
  ).toBe(true);
  s.pointer("down", 50, 45);
  s.pointer("up", 50, 45);
  expect(s.selection.get()).toEqual(["top"]);
  expect(s.changes).toEqual([]);
  s.items.set([underneath, { ...top, selectable: false }, decoration]);
  s.pointer("down", 50, 45);
  s.pointer("up", 50, 45);
  expect(s.selection.get()).toEqual(["under"]);
  s.mounted.dispose();
});

test("interact un-clips the artboard and the designated item's own press never dismisses", () => {
  const s = setup();
  let dismissed = 0;
  s.surface.onDismiss(() => dismissed++);
  expect(widgetKernel(s.surface).state.layout.overflowX).toBe("hidden");
  s.tool.set({ kind: "interact", id: "a" });
  expect(widgetKernel(s.surface).state.layout.overflowX).toBe("visible");
  const bounds = { left: 0, top: 0, width: 200, height: 150, right: 200, bottom: 150 };
  const press = (id: number, x: number, y: number) => {
    s.renderer.commandResults.push({ type: "rect", rect: bounds });
    s.renderer.emit({
      type: "pointer",
      id,
      phase: "down",
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 1,
      clientX: x,
      clientY: y,
      pressure: 0.5,
      bounds,
      modifiers: { ctrl: false, meta: false, shift: false, alt: false },
    });
  };
  // Inside the item's subtree but OUTSIDE its rectangle (a format bar).
  const content = s.surface.childNodes[1].childNodes[0].childNodes[0];
  press(content.id, 30, 80);
  expect(dismissed).toBe(0);
  // The artboard itself, outside the item.
  press(s.surface.id, 150, 120);
  expect(dismissed).toBe(1);
  s.tool.set({ kind: "pointer" });
  expect(widgetKernel(s.surface).state.layout.overflowX).toBe("hidden");
  s.mounted.dispose();
});

test("a 50-item switch is one renderer batch even with a Slider in the window", () => {
  // The S3a regression: slider admission flushed once per child mutation,
  // so replacing 50 children ran 154 flushes. Guard the count, not the clock.
  const make = (prefix: string) =>
    Array.from({ length: 50 }, (_, i) => ({
      id: `${prefix}${String(i)}`,
      x: (i % 10) * 20,
      y: Math.floor(i / 10) * 20,
      width: 18,
      height: 18,
    }));
  const items = signal<readonly DesignItem[]>(make("a"));
  const surface = makeDesignSurface();
  surface
    .bindSurfaceSize(signal({ width: 200, height: 150 }))
    .bindSelection(signal<string[]>([]))
    .bindTool(signal<DesignTool>({ kind: "pointer" }))
    .onItemNeeded((item) => surface.itemContent(item.id, new Button(item.id)))
    .bindDesignItems(items);
  const root = new Box().children([new Slider(1, 1, 40), surface]);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(root).mount(renderer, "test");
  mounted.flush();
  const before = renderer.batches.length;
  items.set(make("b"));
  mounted.flush();
  expect(surface.childNodes[1].childNodes.length).toBe(50);
  expect(renderer.batches.length - before).toBe(1);
  mounted.dispose();
});

test("snap(false) lands moves on any pixel while the grid stays; Alt bypasses snap too", () => {
  const s = setup();
  s.selection.set(["a"]);
  s.pointer("down", 30, 30);
  s.pointer("move", 43, 37);
  s.pointer("up", 43, 37);
  expect(s.changes.at(-1)).toEqual({ type: "move", ids: ["a"], dx: 10, dy: 10 });
  s.pointer("down", 30, 30, false, true);
  s.pointer("move", 43, 37, false, true);
  s.pointer("up", 43, 37, false, true);
  expect(s.changes.at(-1)).toEqual({ type: "move", ids: ["a"], dx: 13, dy: 7 });
  s.surface.snap(false);
  s.pointer("down", 30, 30);
  s.pointer("move", 44, 36);
  s.pointer("up", 44, 36);
  expect(s.changes.at(-1)).toEqual({ type: "move", ids: ["a"], dx: 14, dy: 6 });
  s.mounted.dispose();
});

test("an overlay sits above capture, takes the pointer, and is disposed when replaced", () => {
  const s = setup();
  const first = new Box();
  s.surface.overlay(first);
  expect(s.surface.childNodes.at(-1)).toBe(first);
  expect(widgetKernel(first).state.layout.zIndex).toBe(3);
  expect(widgetKernel(first).state.layout.position).toBe("absolute");
  const second = new Box();
  s.surface.overlay(second);
  expect(first.lifecycle).toBe("disposed");
  expect(s.surface.childNodes.includes(first)).toBe(false);
  s.surface.overlay(null);
  expect(second.lifecycle).toBe("disposed");
  expect(s.surface.childNodes.length).toBe(4);
  s.mounted.dispose();
});

test("hidden items are not drawn, hit, swept or moved, yet stay selectable from outside", () => {
  const under = { id: "under", x: 20, y: 20, width: 80, height: 60 };
  const hid = { ...under, id: "hid", hidden: true };
  const s = setup([under, hid]);
  const wrappers = s.surface.childNodes[1].childNodes;
  expect(wrappers.map((node) => widgetKernel(node).state.layout.hidden === true)).toEqual([
    false,
    true,
  ]);
  // The hidden item is on top, but the click reaches the one beneath it.
  s.pointer("down", 50, 45);
  s.pointer("up", 50, 45);
  expect(s.selection.get()).toEqual(["under"]);
  // A marquee over both sweeps only the drawn one.
  s.pointer("down", 5, 5);
  s.pointer("up", 190, 140);
  expect(s.selection.get()).toEqual(["under"]);
  // Another view selects it: an items publish keeps it, and no chrome shows.
  s.selection.set(["hid"]);
  s.items.set([under, hid]);
  expect(s.selection.get()).toEqual(["hid"]);
  const chrome = s.surface.childNodes[2];
  expect(chrome.childNodes).toHaveLength(0);
  // Dragging the drawn one with both selected leaves the hidden one alone.
  s.selection.set(["under", "hid"]);
  // The drawn one is the only selection on the surface: box + eight handles.
  expect(chrome.childNodes).toHaveLength(9);
  s.pointer("down", 50, 45);
  s.pointer("move", 70, 65);
  s.pointer("up", 70, 65);
  expect(s.changes).toEqual([{ type: "move", ids: ["under"], dx: 20, dy: 20 }]);
  s.mounted.dispose();
});

test("a press focuses the surface without scrolling it", () => {
  const s = setup();
  s.pointer("down", 150, 120);
  s.pointer("up", 150, 120);
  const focus = s.renderer.commands.find((command) => command.type === "focus");
  expect(focus).toMatchObject({ type: "focus", id: s.surface.id, preventScroll: true });
});

describe("nested items", () => {
  const frame = { id: "frame", x: 20, y: 20, width: 100, height: 80, container: true };
  const child = { id: "child", x: 10, y: 10, width: 30, height: 20, parent: "frame" };
  const loose = { id: "loose", x: 150, y: 20, width: 30, height: 30 };

  test("a child's wrapper sits inside its container's wrapper, which clips it", () => {
    const kid: DesignItem = { ...child };
    const s = setup([frame, kid, loose]);
    const top = s.surface.childNodes[1].childNodes;
    expect(top).toHaveLength(2);
    const frameWrapper = top[0];
    expect(frameWrapper.childNodes).toHaveLength(2);
    expect(widgetKernel(frameWrapper.childNodes[1]).state.layout.left).toEqual({
      unit: "px",
      value: 10,
    });
    expect(widgetKernel(frameWrapper).state.layout.overflowX).toBe("hidden");
    // Reparent to the surface: the wrapper (same widget) moves out.
    const moved = frameWrapper.childNodes[1];
    // A store keeps the item's identity and rewrites its fields.
    kid.parent = undefined;
    s.items.set([frame, kid, loose]);
    expect(s.surface.childNodes[1].childNodes).toContain(moved);
    expect(frameWrapper.childNodes).toHaveLength(1);
    expect(s.mounts()).toBe(3);
    s.mounted.dispose();
  });

  test("a click hits the innermost item; chrome is drawn at its surface position", () => {
    const s = setup([frame, child, loose]);
    s.pointer("down", 35, 35);
    s.pointer("up", 35, 35);
    expect(s.selection.get()).toEqual(["child"]);
    const box = s.surface.childNodes[2].childNodes[0];
    expect(widgetKernel(box).state.layout.left).toEqual({ unit: "px", value: 28 });
    expect(widgetKernel(box).state.layout.top).toEqual({ unit: "px", value: 28 });
    s.mounted.dispose();
  });

  test("a held tool shows its container and its landing box, kept inside; createAt lands there", () => {
    const s = setup([frame, child, loose]);
    const chrome = s.surface.childNodes[2];
    const px = (w: (typeof chrome.childNodes)[number], key: "left" | "top" | "width" | "height") =>
      (w.state.layout[key] as { value: number }).value;
    // Over the frame at (95, 63): snapped to (80, 40) in its frame, then
    // kept inside it — a 60 × 50 box in a 100 × 80 frame starts at 40, 30.
    s.surface.dropPreview({ x: 95, y: 63, width: 60, height: 50 });
    expect(chrome.childNodes).toHaveLength(2);
    const [containerValue, boxValue] = chrome.childNodes;
    const container = requiredFixtureValue(containerValue, "drop preview container");
    const box = requiredFixtureValue(boxValue, "drop preview box");
    expect([px(container, "left"), px(container, "top"), px(container, "width")]).toEqual([
      20, 20, 100,
    ]);
    expect([px(box, "left"), px(box, "top"), px(box, "width"), px(box, "height")]).toEqual([
      60, 50, 60, 50,
    ]);
    expect(s.surface.createAt("thing", 95, 63)).toBe(true);
    expect(s.surface.getDropPreview()).toBeNull();
    expect(chrome.childNodes).toHaveLength(0);
    expect(s.changes.at(-1)).toMatchObject({ type: "create", parent: "frame", x: 80, y: 40 });
    // Outside the surface: nothing shows, nothing is made.
    s.surface.dropPreview({ x: 400, y: 10, width: 60, height: 50 });
    expect(chrome.childNodes).toHaveLength(0);
    expect(s.surface.createAt("thing", 400, 10)).toBe(false);
    s.mounted.dispose();
  });

  test("a child moves within its container, clamped to it", () => {
    const s = setup([frame, child, loose]);
    s.pointer("down", 35, 35);
    s.pointer("move", 45, 45);
    s.pointer("up", 45, 45);
    expect(s.changes.at(-1)).toEqual({ type: "move", ids: ["child"], dx: 10, dy: 10 });
    s.mounted.dispose();
  });

  test("dragging a child out lands it on the surface, in the surface's frame", () => {
    const s = setup([frame, child, loose]);
    s.pointer("down", 35, 35);
    s.pointer("move", 75, 125);
    s.pointer("up", 75, 125);
    // abs 30,30 → 70,120; parent-relative dx in the surface frame: 70 - 10.
    expect(s.changes.at(-1)).toEqual({
      type: "move",
      ids: ["child"],
      dx: 60,
      dy: 110,
      parent: null,
    });
    s.mounted.dispose();
  });

  test("dropping an item on a container reparents it in the container's frame", () => {
    const s = setup([frame, child, loose]);
    s.pointer("down", 155, 25);
    s.pointer("move", 75, 75);
    s.pointer("up", 75, 75);
    // loose 150,20 → abs 70,70 → frame-relative 50,50.
    expect(s.changes.at(-1)).toEqual({
      type: "move",
      ids: ["loose"],
      dx: -100,
      dy: 30,
      parent: "frame",
    });
    s.mounted.dispose();
  });

  test("a selection across containers drags by the delta each frame allows", () => {
    const narrow = { id: "frame", x: 0, y: 0, width: 100, height: 80, container: true };
    const edge = { id: "child", x: 70, y: 10, width: 20, height: 20, parent: "frame" };
    const loose = { id: "loose", x: 160, y: 10, width: 30, height: 20 };
    const s = setup([narrow, edge, loose]);
    s.pointer("down", 80, 20);
    s.pointer("up", 80, 20);
    s.pointer("down", 165, 15, true);
    s.pointer("up", 165, 15, true);
    expect(s.selection.get()).toEqual(["child", "loose"]);
    // 20px right would leave the child, which only has 10px. Both still move.
    s.pointer("down", 80, 20);
    s.pointer("move", 100, 20);
    s.pointer("up", 100, 20);
    expect(s.changes.at(-1)).toEqual({ type: "move", ids: ["child", "loose"], dx: 10, dy: 0 });
    s.mounted.dispose();
  });

  test("a container moving carries its selected child once", () => {
    const s = setup([frame, child, loose]);
    s.selection.set(["frame", "child"]);
    s.pointer("down", 25, 25);
    s.pointer("move", 35, 25);
    s.pointer("up", 35, 25);
    expect(s.changes.at(-1)).toEqual({ type: "move", ids: ["frame"], dx: 10, dy: 0 });
    s.mounted.dispose();
  });

  test("create inside a container carries its parent and a container-relative rect", () => {
    const s = setup([frame, child, loose]);
    s.tool.set({ kind: "create", token: "control" });
    s.pointer("down", 70, 60);
    s.pointer("up", 100, 90);
    expect(s.changes.at(-1)).toEqual({
      type: "create",
      token: "control",
      x: 50,
      y: 40,
      width: 30,
      height: 30,
      dragged: true,
      parent: "frame",
    });
    s.mounted.dispose();
  });
});

describe("flow containers", () => {
  // A renderer that lays out: `measure` answers from rects set by widget id.
  class LayoutRenderer extends RecordingRenderer {
    readonly rects = new Map<
      number,
      { left: number; top: number; width: number; height: number }
    >();
    override command(
      tree: Parameters<RecordingRenderer["command"]>[0],
      command: Parameters<RecordingRenderer["command"]>[1],
    ) {
      if (command.type === "measure" && this.rects.has(command.id)) {
        const r = requiredFixtureValue(
          this.rects.get(command.id),
          "sdk/gui/internal/widgets/design-surface.test.ts requires this.rects.get(command.id)",
        );
        return {
          type: "rect" as const,
          rect: { ...r, right: r.left + r.width, bottom: r.top + r.height },
        };
      }
      return super.command(tree, command);
    }
  }
  const row = {
    id: "row",
    x: 20,
    y: 20,
    width: 160,
    height: 40,
    container: true,
    flow: {
      direction: "row" as const,
      gap: 10,
      padding: 5,
      justify: "start" as const,
      align: "start" as const,
    },
  };
  const a = { id: "a", x: 0, y: 0, width: 40, height: 30, parent: "row" };
  const b = {
    id: "b",
    x: 0,
    y: 0,
    width: 40,
    height: 30,
    parent: "row",
    sizing: { width: "fill" as const, height: "fill" as const },
  };

  function flowSetup() {
    const items = signal<readonly DesignItem[]>([{ ...row }, { ...a }, { ...b }]);
    const selection = signal<string[]>([]);
    const tool = signal<DesignTool>({ kind: "pointer" });
    const changes: DesignChange[] = [];
    const surface = makeDesignSurface();
    surface
      .bindSurfaceSize(signal({ width: 200, height: 150 }))
      .grid(10)
      .bindSelection(selection)
      .onSelectionChange((ids) => {
        selection.set([...ids]);
      })
      .bindTool(tool)
      .onItemNeeded((item) => surface.itemContent(item.id, new Button(item.id)))
      .bindDesignItems(items)
      .onChange((change) => changes.push(change));
    const renderer = new LayoutRenderer();
    const mounted = widgetKernel(surface).mount(renderer, "test");
    const rowWrapper = surface.childNodes[1].childNodes[0];
    const layer = rowWrapper.childNodes[1];
    const [wa, wb] = layer.childNodes;
    renderer.rects.set(surface.id, { left: 0, top: 0, width: 200, height: 150 });
    renderer.rects.set(rowWrapper.id, { left: 20, top: 20, width: 160, height: 40 });
    renderer.rects.set(wa.id, { left: 25, top: 25, width: 40, height: 30 });
    renderer.rects.set(wb.id, { left: 75, top: 25, width: 100, height: 30 });
    const capture = surface.childNodes[3];
    const pointer = (phase: "down" | "move" | "up", x: number, y: number) =>
      renderer.emit({
        type: "pointer",
        id: capture.id,
        phase,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button: 0,
        buttons: phase === "up" ? 0 : 1,
        clientX: x,
        clientY: y,
        pressure: 0.5,
        bounds: { left: 0, top: 0, width: 200, height: 150, right: 200, bottom: 150 },
        modifiers: { ctrl: false, meta: false, shift: false, alt: false },
      });
    return { items, selection, tool, changes, surface, layer, wa, wb, pointer, mounted, renderer };
  }

  test("a held tool over a row shows the insertion line; createAt lands at that index", () => {
    const s = flowSetup();
    // Between a (25–65) and b (75–175).
    s.surface.dropPreview({ x: 70, y: 40, width: 40, height: 30 });
    const chrome = s.surface.childNodes[2];
    // The row's highlight, then the line (no box: the row places it).
    expect(chrome.childNodes).toHaveLength(2);
    expect(
      requiredFixtureValue(chrome.childNodes[1], "flow insertion highlight").state.paint.background,
    ).toBeTruthy();
    s.surface.createAt("thing", 70, 40);
    expect(s.changes.at(-1)).toMatchObject({ type: "create", parent: "row", index: 1 });
    s.mounted.dispose();
  });

  test("children sit in a row box: Fixed along the flow, or Fill grown and stretched", () => {
    const s = flowSetup();
    expect(widgetKernel(s.layer).state.layout.mode).toBe("row");
    expect(widgetKernel(s.layer).state.layout.gap).toBe(10);
    expect(widgetKernel(s.wa).state.layout.position).toBe("relative");
    expect(widgetKernel(s.wa).state.layout.width).toEqual({ unit: "px", value: 40 });
    expect(widgetKernel(s.wb).state.layout.grow).toBe(1);
    expect(widgetKernel(s.wb).state.layout.alignSelf).toBe("stretch");
    s.mounted.dispose();
  });

  test("a grid child's span is its wrapper's column span; a bad one is one column", () => {
    const s = flowSetup();
    const grid = { ...row, flow: { ...row.flow, direction: "grid" as const, columns: 3 } };
    s.items.set([grid, { ...a, span: 2 }, { ...b, span: 0 }]);
    const layer = s.surface.childNodes[1].childNodes[0].childNodes[1];
    const [wa, wb] = layer.childNodes;
    expect(widgetKernel(wa).state.layout.columnSpan).toBe(2);
    expect(widgetKernel(wb).state.layout.columnSpan).toBeUndefined();
    s.mounted.dispose();
  });

  test("a grid flow's Row Sizes set the flow layer's rows", () => {
    const s = flowSetup();
    const grid = { ...row, flow: { ...row.flow, direction: "grid" as const, columns: 2 } };
    s.items.set([grid, { ...a }, { ...b }]);
    const layer = () => s.surface.childNodes[1].childNodes[0].childNodes[1];
    expect(widgetKernel(layer()).state.layout.rowTracks).toBeUndefined();
    s.items.set([{ ...grid, flow: { ...grid.flow, rowSizes: "1 1" } }, { ...a }, { ...b }]);
    expect(widgetKernel(layer()).state.layout.rowTracks).toEqual([
      { unit: "fraction", value: 1 },
      { unit: "fraction", value: 1 },
    ]);
    // A value a script hands in that is not shares gives automatic rows, not an error.
    s.items.set([{ ...grid, flow: { ...grid.flow, rowSizes: "1 x" } }, { ...a }, { ...b }]);
    expect(widgetKernel(layer()).state.layout.rowTracks).toBeUndefined();
    // Back to automatic rows.
    s.items.set([grid, { ...a }, { ...b }]);
    expect(widgetKernel(layer()).state.layout.rowTracks).toBeUndefined();
    s.mounted.dispose();
  });

  test("only a grid's children span; a row's or column's do not, and leaving a grid clears it", () => {
    const s = flowSetup();
    const grid = { ...row, flow: { ...row.flow, direction: "grid" as const, columns: 3 } };
    s.items.set([{ ...row }, { ...a, span: 2 }, { ...b, span: 2 }]);
    let layer = s.surface.childNodes[1].childNodes[0].childNodes[1];
    expect(widgetKernel(layer.childNodes[0]).state.layout.columnSpan).toBeUndefined();
    s.items.set([
      { ...row, flow: { ...row.flow, direction: "column" as const } },
      { ...a, span: 2 },
      { ...b },
    ]);
    layer = s.surface.childNodes[1].childNodes[0].childNodes[1];
    expect(widgetKernel(layer.childNodes[0]).state.layout.columnSpan).toBeUndefined();
    // A grid child that leaves for the surface keeps no span.
    s.items.set([grid, { ...a, span: 2 }, { ...b }]);
    const view = s.surface.childNodes[1];
    const wrapper = view.childNodes[0].childNodes[1].childNodes[0];
    expect(widgetKernel(wrapper).state.layout.columnSpan).toBe(2);
    s.items.set([grid, { ...a, parent: undefined, span: 2 }, { ...b }]);
    const moved = s.surface.childNodes[1].childNodes.find((n) => n.id === wrapper.id);
    expect(moved).toBeDefined();
    expect(
      widgetKernel(
        requiredFixtureValue(
          moved,
          "only a grid's children span; a row's or column's do not, and leaving a grid clears it requires moved",
        ),
      ).state.layout.columnSpan,
    ).toBeUndefined();
    s.mounted.dispose();
  });

  test("a Hug container's flow box sizes it; a Hug item is measured, not its width", () => {
    const s = flowSetup();
    s.items.set([
      { ...row, sizing: { width: "hug", height: "hug" } },
      { ...a, sizing: { width: "hug", height: "fixed" } },
      { ...b },
    ]);
    // New item objects, new wrappers.
    const layer = s.surface.childNodes[1].childNodes[0].childNodes[1];
    const wa = layer.childNodes[0];
    // The flow box is in flow, Filling — which in a Hug row means Hugging.
    expect(widgetKernel(layer).state.layout.position).toBe("relative");
    expect(widgetKernel(layer).state.layout.grow).toBe(0);
    expect(widgetKernel(wa).state.layout.width).toEqual({ unit: "auto" });
    const view = s.surface.childNodes[1];
    s.renderer.rects.set(view.id, { left: 0, top: 0, width: 200, height: 150 });
    s.renderer.rects.set(view.childNodes[0].id, { left: 20, top: 20, width: 100, height: 40 });
    s.renderer.rects.set(wa.id, { left: 25, top: 25, width: 36, height: 30 });
    s.renderer.rects.set(layer.childNodes[1].id, { left: 71, top: 25, width: 44, height: 30 });
    expect(s.surface.placed().find((i) => i.id === "row")).toMatchObject({ width: 100 });
    expect(s.surface.placed().find((i) => i.id === "a")).toMatchObject({ width: 36 });
    // The selection outline follows the measured (Hug) box, not the stored one.
    s.selection.set(["row"]);
    const outline = s.surface.childNodes[2].childNodes[0];
    expect(widgetKernel(outline).state.layout.width).toEqual({ unit: "px", value: 104 });
    s.mounted.dispose();
  });

  test("a Box content is the flow box; replacing the content moves the children", () => {
    const items = signal<readonly DesignItem[]>([{ ...row }, { ...a }, { ...b }]);
    const surface = makeDesignSurface();
    const box = new Box().bordered();
    surface
      .bindSurfaceSize(signal({ width: 200, height: 150 }))
      .onItemNeeded((item) =>
        surface.itemContent(item.id, item.id === "row" ? box : new Button(item.id)),
      )
      .bindDesignItems(items);
    const mounted = widgetKernel(surface).mount(new RecordingRenderer(), "test");
    const rowWrapper = surface.childNodes[1].childNodes[0];
    // The Box itself lays the children out (its border insets them), as a
    // running form's Box does: there is no flow box over it.
    expect(rowWrapper.childNodes).toEqual([box]);
    expect(box.childNodes.length).toBe(2);
    const [wa, wb] = box.childNodes;
    expect(widgetKernel(box).state.layout.mode).toBe("row");
    expect(widgetKernel(box).state.layout.position).toBe("relative");
    expect(widgetKernel(wa).state.layout.position).toBe("relative");
    // Another Box takes the children over.
    const next = new Box();
    surface.itemContent("row", next);
    expect(box.lifecycle).toBe("disposed");
    expect(rowWrapper.childNodes).toEqual([next]);
    expect(next.childNodes).toEqual([wa, wb]);
    expect(wa.lifecycle).not.toBe("disposed");
    // A content that is not a Box gets a flow box laid over it.
    const face = new Button("row");
    surface.itemContent("row", face);
    expect(rowWrapper.childNodes.length).toBe(2);
    expect(rowWrapper.childNodes[0]).toBe(face);
    expect(widgetKernel(face).state.layout.position).toBe("absolute");
    expect(rowWrapper.childNodes[1].childNodes).toEqual([wa, wb]);
    // And back to a Box: the children leave the flow box for it.
    const last = new Box();
    surface.itemContent("row", last);
    expect(rowWrapper.childNodes).toEqual([last]);
    expect(last.childNodes).toEqual([wa, wb]);
    mounted.dispose();
  });

  test("dragging a handle reports it; double-clicking one asks to Hug its axes", () => {
    const s = flowSetup();
    s.selection.set(["a"]);
    // a sits at 25,25 40×30: its east handle is at 65,40.
    s.pointer("down", 65, 40);
    s.pointer("move", 85, 40);
    s.pointer("up", 85, 40);
    expect(s.changes.at(-1)).toMatchObject({ type: "resize", id: "a", handle: "e" });
    const asked: unknown[] = [];
    s.surface.onHandleDoubleClick((sample) => asked.push(sample));
    const capture = s.surface.childNodes[3];
    s.renderer.emit({
      type: "press",
      id: capture.id,
      button: 0,
      clientX: 45,
      clientY: 55,
      clickCount: 2,
      bounds: { left: 0, top: 0, right: 200, bottom: 150, width: 200, height: 150 },
      modifiers: { ctrl: false, meta: false, shift: false, alt: false },
    });
    expect(asked).toEqual([{ id: "a", handle: "s", width: false, height: true }]);
    s.mounted.dispose();
  });

  test("placed() reports a flowed child where it was measured", () => {
    const s = flowSetup();
    const placed = s.surface.placed();
    expect(placed.find((item) => item.id === "a")).toMatchObject({
      x: 5,
      y: 5,
      width: 40,
      height: 30,
    });
    expect(placed.find((item) => item.id === "b")).toMatchObject({
      x: 55,
      y: 5,
      width: 100,
      height: 30,
    });
    expect(placed.find((item) => item.id === "row")).toMatchObject({ x: 20, y: 20 });
    s.mounted.dispose();
  });

  test("a click hits a flowed child where it was laid out", () => {
    const s = flowSetup();
    s.pointer("down", 120, 35);
    s.pointer("up", 120, 35);
    expect(s.selection.get()).toEqual(["b"]);
    s.mounted.dispose();
  });

  test("dragging within the row reorders by index; dragging out gives positions", () => {
    const s = flowSetup();
    s.pointer("down", 40, 35);
    s.pointer("move", 150, 35);
    s.pointer("up", 150, 35);
    expect(s.changes.at(-1)).toEqual({
      type: "move",
      ids: ["a"],
      dx: 0,
      dy: 0,
      parent: "row",
      index: 1,
    });
    s.pointer("down", 40, 35);
    s.pointer("move", 40, 110);
    s.pointer("up", 40, 110);
    const out = requiredFixtureValue(
      s.changes.at(-1),
      "dragging within the row reorders by index; dragging out gives positions requires s.changes.at(-1)",
    );
    expect(out).toMatchObject({ type: "move", ids: ["a"], parent: null });
    if (out.type !== "move") throw new Error("not a move");
    // Laid out at 25,25; dragged 75 down, snapped to the grid.
    expect(out.positions).toEqual([{ id: "a", x: 30, y: 100 }]);
    s.mounted.dispose();
  });

  test("an item taken out of the row is placed at its x/y again", () => {
    const s = flowSetup();
    expect(widgetKernel(s.wa).state.layout.position).toBe("relative");
    // The store keeps the item's identity and rewrites its fields.
    const moved = s.items.get()[1];
    Object.assign(moved, { parent: undefined, x: 30, y: 100 });
    s.items.set([...s.items.get()]);
    expect(widgetKernel(s.wa).state.layout.position).toBe("absolute");
    expect(widgetKernel(s.wa).state.layout.left).toEqual({ unit: "px", value: 30 });
    expect(widgetKernel(s.wa).state.layout.grow).toBe(0);
    s.mounted.dispose();
  });

  test("a create drawn in the row carries its place", () => {
    const s = flowSetup();
    s.tool.set({ kind: "create", token: "control" });
    s.pointer("down", 180, 50);
    s.pointer("up", 180, 50);
    expect(s.changes.at(-1)).toMatchObject({ type: "create", parent: "row", index: 2 });
    s.mounted.dispose();
  });
});

test("an item keeps its widget by id while its contentKey stays; a new key rebuilds it", () => {
  const items = signal<readonly DesignItem[]>([
    { id: "a", x: 0, y: 0, width: 40, height: 20, contentKey: "1" },
  ]);
  const built: string[] = [];
  const surface = makeDesignSurface();
  surface
    .onItemNeeded((item) => {
      built.push(`${item.id}@${String(item.contentKey)}`);
      surface.itemContent(item.id, new Button(item.id));
    })
    .bindDesignItems(items);
  const mounted = widgetKernel(surface).mount(new RecordingRenderer(), "test");
  // A new record for the same id and key (a move) keeps the widget.
  items.set([{ id: "a", x: 30, y: 10, width: 40, height: 20, contentKey: "1" }]);
  expect(built).toEqual(["a@1"]);
  items.set([{ id: "a", x: 30, y: 10, width: 40, height: 20, contentKey: "2" }]);
  expect(built).toEqual(["a@1", "a@2"]);
  mounted.dispose();
});

test("items shown before onItemNeeded is given are asked after the turn", async () => {
  const asked: string[] = [];
  const surface = makeDesignSurface()
    .designItems([{ id: "a", x: 0, y: 0, width: 40, height: 20 }])
    .onItemNeeded((item) => {
      asked.push(item.id);
      surface.itemContent(item.id, new Button(item.id));
    });
  expect(asked).toEqual([]);
  await Promise.resolve();
  expect(asked).toEqual(["a"]);
  expect(surface.childNodes[1].childNodes[0].childNodes.length).toBe(1);
});

describe("slots", () => {
  class LayoutRenderer extends RecordingRenderer {
    readonly rects = new Map<
      number,
      { left: number; top: number; width: number; height: number }
    >();
    override command(
      tree: Parameters<RecordingRenderer["command"]>[0],
      command: Parameters<RecordingRenderer["command"]>[1],
    ) {
      if (command.type === "measure" && this.rects.has(command.id)) {
        const r = requiredFixtureValue(
          this.rects.get(command.id),
          "sdk/gui/internal/widgets/design-surface.test.ts requires this.rects.get(command.id)",
        );
        return {
          type: "rect" as const,
          rect: { ...r, right: r.left + r.width, bottom: r.top + r.height },
        };
      }
      return super.command(tree, command);
    }
  }
  // A split at 10,10 200×100: pane a its left 80, pane b the rest.
  const split = { id: "split", x: 10, y: 10, width: 200, height: 100, container: true };
  function slotSetup(extra: readonly DesignItem[] = []) {
    const items = signal<readonly DesignItem[]>([
      { ...split },
      { id: "c1", x: 5, y: 5, width: 30, height: 20, parent: "split", slot: "a" },
      { id: "c2", x: 5, y: 5, width: 30, height: 20, parent: "split", slot: "b" },
      { id: "c3", x: 40, y: 40, width: 30, height: 20, parent: "split" },
      ...extra,
    ]);
    const selection = signal<string[]>([]);
    const tool = signal<DesignTool>({ kind: "pointer" });
    const changes: DesignChange[] = [];
    const surface = makeDesignSurface();
    const panes = { a: new Box().relative(), b: new Box().relative() };
    surface
      .bindSurfaceSize(signal({ width: 300, height: 200 }))
      .grid(1)
      .bindSelection(selection)
      .onSelectionChange((ids) => {
        selection.set([...ids]);
      })
      .bindTool(tool)
      .onItemNeeded((item) => {
        if (item.id !== "split") return surface.itemContent(item.id, new Button(item.id));
        surface.itemContent("split", new Box().children([panes.a, panes.b]));
        surface.itemSlot("split", "a", panes.a).itemSlot("split", "b", panes.b);
      })
      .bindDesignItems(items)
      .onChange((change) => changes.push(change));
    const renderer = new LayoutRenderer();
    const mounted = widgetKernel(surface).mount(renderer, "test");
    renderer.rects.set(surface.id, { left: 0, top: 0, width: 300, height: 200 });
    renderer.rects.set(surface.childNodes[1].id, { left: 0, top: 0, width: 300, height: 200 });
    const splitWrapper = surface.childNodes[1].childNodes[0];
    renderer.rects.set(splitWrapper.id, { left: 10, top: 10, width: 200, height: 100 });
    renderer.rects.set(panes.a.id, { left: 10, top: 10, width: 80, height: 100 });
    renderer.rects.set(panes.b.id, { left: 90, top: 10, width: 120, height: 100 });
    const capture = surface.childNodes[3];
    const pointer = (phase: "down" | "move" | "up", x: number, y: number) =>
      renderer.emit({
        type: "pointer",
        id: capture.id,
        phase,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button: 0,
        buttons: phase === "up" ? 0 : 1,
        clientX: x,
        clientY: y,
        pressure: 0.5,
        bounds: { left: 0, top: 0, width: 300, height: 200, right: 300, bottom: 200 },
        modifiers: { ctrl: false, meta: false, shift: false, alt: false },
      });
    return { items, selection, tool, changes, surface, panes, pointer, mounted, renderer };
  }

  // A slot has no designed size (a dock panel's body is the panel less its
  // header): a Fill axis there stretches across the slot's laid-out frame,
  // keeping its leading inset at the far edge, as the running form does.
  test("a Fill child of a slot stretches across the slot's frame", async () => {
    const fill = { width: "fill", height: "fill" } as const;
    const s = slotSetup([
      { id: "f", x: 4, y: 6, width: 300, height: 370, parent: "split", slot: "b", sizing: fill },
      { id: "top", x: 100, y: 100, width: 50, height: 40, sizing: fill },
    ]);
    await Promise.resolve();
    const wrapper = s.panes.b.childNodes[1];
    const layout = widgetKernel(wrapper).state.layout;
    expect(layout.left).toEqual({ unit: "px", value: 4 });
    expect(layout.right).toEqual({ unit: "px", value: 4 });
    expect(layout.top).toEqual({ unit: "px", value: 6 });
    expect(layout.bottom).toEqual({ unit: "px", value: 6 });
    expect(layout.height).toEqual({ unit: "auto" });
    // A Fixed child of the same slot keeps its rectangle.
    const fixed = widgetKernel(s.panes.b.childNodes[0]).state.layout;
    expect(fixed.height).toEqual({ unit: "px", value: 20 });
    expect(fixed.bottom).toEqual({ unit: "auto" });
    // A Fill item placed on the surface keeps the rectangle it was given.
    const onSurface = s.surface.childNodes[1].childNodes[1];
    expect(widgetKernel(onSurface).state.layout.height).toEqual({ unit: "px", value: 40 });
    // Its chrome and hit area follow where it was laid out (pane b at 90,10).
    s.renderer.rects.set(wrapper.id, { left: 94, top: 16, width: 112, height: 88 });
    expect(s.surface.placed().find((i) => i.id === "f")).toMatchObject({
      x: 4,
      y: 6,
      width: 112,
      height: 88,
    });
    // A resize starts from the measured size, not the stored one: dragging
    // the bottom handle (surface y 16 + 88 = 104) up by 10.
    s.selection.set(["f"]);
    s.pointer("down", 150, 104);
    s.pointer("move", 150, 94);
    s.pointer("up", 150, 94);
    expect(s.changes.at(-1)).toMatchObject({ type: "resize", id: "f", width: 112, height: 78 });
    // Made Fixed again, it lets go of the far edge.
    s.items.set(s.items.get().map((i) => (i.id === "f" ? { ...i, sizing: undefined } : i)));
    await Promise.resolve();
    expect(widgetKernel(wrapper).state.layout.bottom).toEqual({ unit: "auto" });
    expect(widgetKernel(wrapper).state.layout.height).toEqual({ unit: "px", value: 370 });
    s.mounted.dispose();
  });

  test("children sit in their slot's widget; an unknown slot is the first", async () => {
    const s = slotSetup();
    await Promise.resolve();
    expect(s.panes.a.childNodes.length).toBe(2);
    expect(s.panes.b.childNodes.length).toBe(1);
    expect(widgetKernel(s.panes.a.childNodes[0]).state.layout.left).toEqual({
      unit: "px",
      value: 5,
    });
    expect(s.surface.placed().find((i) => i.id === "c2")).toMatchObject({
      parent: "split",
      slot: "b",
    });
    expect(s.surface.placed().some((i) => i.id.includes("slot:"))).toBe(false);
    s.mounted.dispose();
  });

  test("a click in a pane selects its child, or the split between children", async () => {
    const s = slotSetup();
    await Promise.resolve();
    // c2 sits at 5,5 in pane b (90,10): surface 95..125, 15..35.
    s.pointer("down", 100, 20);
    s.pointer("up", 100, 20);
    expect(s.selection.get()).toEqual(["c2"]);
    s.pointer("down", 150, 80);
    s.pointer("up", 150, 80);
    expect(s.selection.get()).toEqual(["split"]);
    s.mounted.dispose();
  });

  test("a create drawn in a pane lands in that slot, in its frame", async () => {
    const s = slotSetup();
    await Promise.resolve();
    s.tool.set({ kind: "create", token: "control" });
    s.pointer("down", 150, 60);
    s.pointer("move", 190, 90);
    s.pointer("up", 190, 90);
    expect(s.changes.at(-1)).toMatchObject({
      type: "create",
      parent: "split",
      slot: "b",
      x: 60,
      y: 50,
    });
    s.mounted.dispose();
  });

  test("a move from one pane to the other carries the slot", async () => {
    const s = slotSetup();
    await Promise.resolve();
    // c1 at 5,5 in pane a: surface 15..45, 15..35.
    s.pointer("down", 20, 20);
    s.pointer("move", 150, 60);
    s.pointer("up", 150, 60);
    expect(s.changes.at(-1)).toMatchObject({
      type: "move",
      ids: ["c1"],
      parent: "split",
      slot: "b",
    });
    s.mounted.dispose();
  });

  test("new content keeps the children alive until its slots are given", async () => {
    const s = slotSetup();
    await Promise.resolve();
    const child = s.panes.a.childNodes[0];
    const next = new Box().relative();
    s.surface.itemContent("split", new Box().child(next));
    expect(child.lifecycle).not.toBe("disposed");
    s.surface.itemSlot("split", "a", next);
    expect(next.childNodes).toContain(child);
    s.mounted.dispose();
  });
});

describe("a slot that lays out its own children", () => {
  test("children flow in the widget; a create there carries its place", async () => {
    const items = signal<readonly DesignItem[]>([
      { id: "bar", x: 0, y: 0, width: 200, height: 30, container: true },
      { id: "t1", x: 0, y: 0, width: 24, height: 22, parent: "bar" },
    ]);
    const tool = signal<DesignTool>({ kind: "pointer" });
    const changes: DesignChange[] = [];
    const surface = makeDesignSurface();
    const bar = new Box().flexRow();
    surface
      .bindSurfaceSize(signal({ width: 300, height: 200 }))
      .grid(1)
      .bindTool(tool)
      .onItemNeeded((item) => {
        if (item.id !== "bar") return surface.itemContent(item.id, new Button(item.id));
        surface.itemContent("bar", bar);
        surface.itemSlot("bar", "", bar, {
          direction: "row",
          gap: 0,
          padding: 0,
          justify: "start",
          align: "center",
        });
      })
      .bindDesignItems(items)
      .onChange((change) => changes.push(change));
    // Laid out: the bar across the top, its one button first in it.
    const rects = new Map<number, { left: number; top: number; width: number; height: number }>();
    class LayoutRenderer extends RecordingRenderer {
      override command(
        tree: Parameters<RecordingRenderer["command"]>[0],
        command: Parameters<RecordingRenderer["command"]>[1],
      ) {
        if (command.type !== "measure") return super.command(tree, command);
        const r = rects.get(command.id) ?? { left: 0, top: 0, width: 300, height: 200 };
        return {
          type: "rect" as const,
          rect: { ...r, right: r.left + r.width, bottom: r.top + r.height },
        };
      }
    }
    const renderer = new LayoutRenderer();
    const mounted = widgetKernel(surface).mount(renderer, "test");
    await Promise.resolve();
    rects.set(surface.childNodes[1].childNodes[0].id, {
      left: 0,
      top: 0,
      width: 200,
      height: 30,
    });
    rects.set(bar.id, { left: 0, top: 0, width: 200, height: 30 });
    rects.set(
      requiredFixtureValue(
        bar.childNodes.at(-1),
        "children flow in the widget; a create there carries its place requires bar.childNodes.at(-1)",
      ).id,
      { left: 4, top: 4, width: 24, height: 22 },
    );
    // The item's wrapper is in the bar itself, in its flow.
    const wrapper = requiredFixtureValue(
      bar.childNodes.at(-1),
      "children flow in the widget; a create there carries its place requires bar.childNodes.at(-1)",
    );
    expect(widgetKernel(wrapper).state.layout.position).toBe("relative");
    tool.set({ kind: "create", token: "control" });
    const capture = surface.childNodes[3];
    const bounds = { left: 0, top: 0, width: 300, height: 200, right: 300, bottom: 200 };
    for (const phase of ["down", "up"] as const) {
      renderer.emit({
        type: "pointer",
        id: capture.id,
        phase,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button: 0,
        buttons: phase === "up" ? 0 : 1,
        clientX: 150,
        clientY: 15,
        pressure: 0.5,
        bounds,
        modifiers: { ctrl: false, meta: false, shift: false, alt: false },
      });
    }
    expect(changes.at(-1)).toMatchObject({ type: "create", parent: "bar", slot: "", index: 1 });
    mounted.dispose();
  });
});

// ── The connect gesture (F16 § 8.4) ──────────────────────────────────────
function connectSetup() {
  const s = setup();
  const capture = s.surface.childNodes[3];
  const bounds = { left: 0, top: 0, width: 200, height: 150, right: 200, bottom: 150 };
  const samples: DesignConnect[] = [];
  const menus: string[] = [];
  s.surface.onConnect((sample) => samples.push(sample));
  s.surface.onContextMenu((sample) => menus.push(String(sample.itemId)));
  const press = (
    phase: "down" | "move" | "up" | "cancel",
    x: number,
    y: number,
    button: number,
    ctrl = false,
  ) => {
    if (phase === "down") s.renderer.commandResults.push({ type: "rect", rect: bounds });
    s.renderer.emit({
      type: "pointer",
      id: capture.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button,
      buttons: phase === "up" ? 0 : button === 2 ? 2 : 1,
      clientX: x,
      clientY: y,
      pressure: 0.5,
      bounds,
      modifiers: { ctrl, meta: false, shift: false, alt: false },
    });
  };
  const contextPress = (x: number, y: number) => {
    // onRightClick measures the capture, then the surface hit-tests.
    s.renderer.commandResults.push({ type: "rect", rect: bounds });
    s.renderer.commandResults.push({ type: "rect", rect: bounds });
    s.renderer.emit({
      type: "context-press",
      id: capture.id,
      clientX: x,
      clientY: y,
      modifiers: { ctrl: false, meta: false, shift: false, alt: false },
    });
  };
  return { ...s, press, contextPress, samples, menus };
}

test("a right-button drag past the threshold is a connect drag: begin, moves, end over the item under the pointer", () => {
  const s = connectSetup();
  s.press("down", 35, 35, 2);
  // macOS sends the context menu on the press: held while the drag may begin.
  s.contextPress(35, 35);
  expect(s.menus).toEqual([]);
  s.press("move", 36, 35, 2);
  expect(s.samples).toEqual([]);
  s.press("move", 60, 90, 2);
  expect(s.samples.map((c) => [c.phase, c.over])).toEqual([
    ["begin", null],
    ["move", null],
  ]);
  s.press("move", 115, 35, 2);
  s.press("up", 115, 35, 2);
  expect(s.samples.map((c) => [c.from, c.phase, c.x, c.y, c.over])).toEqual([
    ["a", "begin", 60, 90, null],
    ["a", "move", 60, 90, null],
    ["a", "move", 115, 35, "b"],
    ["a", "end", 115, 35, "b"],
  ]);
  // The held menu was dropped with the drag; no selection change, no gesture.
  expect(s.menus).toEqual([]);
  expect(s.selection.get()).toEqual([]);
  expect(s.changes).toEqual([]);
  s.mounted.dispose();
});

test("a right-click that does not drag opens the context menu on release; a Ctrl-click selects", () => {
  const s = connectSetup();
  s.press("down", 35, 35, 2);
  s.contextPress(35, 35);
  expect(s.menus).toEqual([]);
  s.press("up", 35, 35, 2);
  expect(s.menus).toEqual(["a"]);
  expect(s.samples).toEqual([]);
  // Ctrl + primary, released in place: the click it looked like.
  s.press("down", 115, 35, 0, true);
  s.press("up", 115, 35, 0, true);
  expect(s.selection.get()).toEqual(["b"]);
  expect(s.samples).toEqual([]);
  // A press on the empty surface is never a connect: the usual marquee.
  s.press("down", 150, 120, 2);
  s.press("move", 170, 140, 2);
  s.press("up", 170, 140, 2);
  expect(s.samples).toEqual([]);
  s.mounted.dispose();
});
