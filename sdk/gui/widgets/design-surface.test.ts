import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { signal } from "../reactive.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Slider } from "./slider.ts";
import {
  DesignSurface,
  type DesignChange,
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
  const surface = new DesignSurface()
    .bindSize(signal({ width: 200, height: 150 }))
    .grid(10)
    .bindSelection(selection)
    .bindTool(tool)
    .bindItems(items, (item) => {
      mounts++;
      return new Button(item.id);
    })
    .onChange((change) => changes.push(change))
    .onGesture((phase) => phases.push(phase));
  const renderer = new RecordingRenderer();
  const mounted = surface.mount(renderer, "test");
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
  expect(s.surface.childNodes[3].state.paint.touchAction).toBe("none");
  s.selection.set(["a"]);
  const handles = s.surface.childNodes[2].childNodes.slice(1);
  expect(handles.map((handle) => handle.state.paint.cursor)).toEqual([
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
  expect(wrappers.map((node) => node.state.semantics.inert)).toEqual([true, true]);
  s.tool.set({ kind: "interact", id: "b" });
  expect(wrappers.map((node) => node.state.semantics.inert)).toEqual([true, false]);
  expect(s.surface.childNodes[3].state.paint.pointerEvents).toBe("none");
  expect(s.surface.childNodes[1].state.paint.pointerEvents).toBe("auto");
  s.tool.set({ kind: "pointer" });
  expect(wrappers.map((node) => node.state.semantics.inert)).toEqual([true, true]);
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
  expect(s.surface.childNodes[1].childNodes[0].state.layout.left).toEqual({
    unit: "px",
    value: 30,
  });
  s.pointer("up", 48, 59);
  expect(s.changes).toEqual([{ type: "move", ids: ["a", "b"], dx: 10, dy: 20 }]);
  expect(Object.isFrozen(s.changes[0])).toBe(true);
  expect(s.surface.childNodes[1].childNodes[0].state.layout.left).toEqual({
    unit: "px",
    value: 20,
  });
  expect(s.phases).toEqual(["begin", "end"]);
  s.mounted.dispose();
});

test("all eight handles propose bounded geometry without document mutation", () => {
  for (const [x, y, dx, dy] of [
    [20, 20, -10, -10],
    [40, 20, 0, -10],
    [60, 20, 10, -10],
    [60, 40, 10, 0],
    [60, 60, 10, 10],
    [40, 60, 0, 10],
    [20, 60, -10, 10],
    [20, 40, -10, 0],
  ]) {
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
  const surface = new DesignSurface().bindItems(items, () => child.bindText(label));
  const renderer = new RecordingRenderer();
  const mounted = surface.mount(renderer, "test");
  items.set([item]);
  label.set("after");
  expect(child.state.content.text).toBe("after");
  mounted.dispose();
  label.set("disposed");
  expect(child.state.content.text).toBe("after");
});

test("topmost selectable content wins regardless of inertness or lock; only nonselectable content falls through", () => {
  const underneath = { id: "under", x: 20, y: 20, width: 80, height: 60 };
  const top = { ...underneath, id: "top", locked: true };
  const decoration = { ...underneath, id: "paint", selectable: false };
  const s = setup([underneath, top, decoration]);
  // Pointer mode makes every content subtree inert; inert does not mean
  // unselectable. A locked item must still occlude selection beneath it.
  expect(s.surface.childNodes[1].childNodes.every((node) => node.state.semantics.inert)).toBe(true);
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
  expect(s.surface.state.layout.overflowX).toBe("hidden");
  s.tool.set({ kind: "interact", id: "a" });
  expect(s.surface.state.layout.overflowX).toBe("visible");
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
  expect(s.surface.state.layout.overflowX).toBe("hidden");
  s.mounted.dispose();
});

test("a 50-item switch is one renderer batch even with a Slider in the window", () => {
  // The S3a regression: slider admission flushed once per child mutation,
  // so replacing 50 children ran 154 flushes. Guard the count, not the clock.
  const make = (prefix: string) =>
    Array.from({ length: 50 }, (_, i) => ({
      id: `${prefix}${i}`,
      x: (i % 10) * 20,
      y: Math.floor(i / 10) * 20,
      width: 18,
      height: 18,
    }));
  const items = signal<readonly DesignItem[]>(make("a"));
  const surface = new DesignSurface()
    .bindSize(signal({ width: 200, height: 150 }))
    .bindSelection(signal<string[]>([]))
    .bindTool(signal<DesignTool>({ kind: "pointer" }))
    .bindItems(items, (item) => new Button(item.id));
  const root = new Box().children([new Slider(1, 1, 40), surface]);
  const renderer = new RecordingRenderer();
  const mounted = root.mount(renderer, "test");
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
  expect(first.state.layout.zIndex).toBe(3);
  expect(first.state.layout.position).toBe("absolute");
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
  expect(wrappers.map((node) => node.state.layout.hidden === true)).toEqual([false, true]);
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
