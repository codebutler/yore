import { afterEach, expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import type { Rect, WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import { setPersistentValueStore } from "../../../platform/renderer/persistent-storage.ts";
import { signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { SplitView } from "./split-view.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const bounds = { left: 0, top: 0, right: 9, bottom: 300, width: 9, height: 300 };

function drag(
  id: WidgetId,
  phase: "start" | "move" | "end" | "cancel",
  deltaX: number,
  deltaY = 0,
): Extract<WidgetEvent, { type: "drag" }> {
  return {
    type: "drag",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    startX: 100,
    startY: 100,
    clientX: 100 + deltaX,
    clientY: 100 + deltaY,
    deltaX,
    deltaY,
    stepX: deltaX,
    stepY: deltaY,
    bounds,
    modifiers,
  };
}

function key(id: WidgetId, name: string, shift = false): Extract<WidgetEvent, { type: "key" }> {
  return {
    type: "key",
    id,
    kind: "down",
    key: name,
    code: name,
    repeat: false,
    composing: false,
    modifiers: { ...modifiers, shift },
  } as Extract<WidgetEvent, { type: "key" }>;
}

function rect(width: number, height = 300): { type: "rect"; rect: Rect } {
  return { type: "rect", rect: { left: 0, top: 0, right: width, bottom: height, width, height } };
}

function store() {
  const values = new Map<string, string>();
  setPersistentValueStore({
    read: (name) => values.get(name) ?? null,
    write: (name, value) => {
      values.set(name, value);
      return true;
    },
  });
  return values;
}

afterEach(() => setPersistentValueStore({ read: () => null, write: () => false }));

test("the divider is a focusable vertical separator between two panes", () => {
  const split = new SplitView(new Box(), new Box(), { defaultPx: 200, min: 150, max: 420 });
  expect(split.childNodes).toEqual([split.paneA, split.divider, split.paneB]);
  expect(split.divider.state.semantics).toMatchObject({
    role: "separator",
    label: "Resize panes",
    focusable: true,
    tabIndex: 0,
    orientation: "vertical",
    valueNow: 200,
    valueMin: 150,
    valueMax: 420,
  });
  expect(split.divider.state.paint.cursor).toBe("col-resize");
  expect(split.paneA.state.layout.width).toEqual({ unit: "px", value: 200 });
});

test("a split self-grows and resets both automatic minimums", () => {
  const split = new SplitView(new Box(), new Box());
  expect(split.state.layout).toMatchObject({
    grow: 1,
    shrink: 1,
    basis: { unit: "px", value: 0 },
    minWidth: { unit: "px", value: 0 },
    minHeight: { unit: "px", value: 0 },
  });
  // The default is a default, not a lock: a caller still overrides it.
  expect(split.growAuto().state.layout.basis).toEqual({ unit: "auto" });
});

test("slotPx sizes the fixed pane to the slot minus this split's own divider", () => {
  expect(new SplitView(new Box(), new Box(), { slotPx: 210 }).paneA.state.layout.width).toEqual({
    unit: "px",
    value: 209,
  });
  expect(
    new SplitView(new Box(), new Box(), { slotPx: 210, dividerPx: 5 }).paneA.state.layout.width,
  ).toEqual({ unit: "px", value: 205 });
  // defaultPx is the pane's own size and wins outright.
  expect(
    new SplitView(new Box(), new Box(), { slotPx: 210, defaultPx: 168 }).paneA.state.layout.width,
  ).toEqual({ unit: "px", value: 168 });
  // A stored width still wins over either default.
  const values = store();
  values.set("yore-splitter.t.slot", "300");
  expect(
    new SplitView(new Box(), new Box(), { slotPx: 210, persistKey: "t.slot" }).paneA.state.layout
      .width,
  ).toEqual({ unit: "px", value: 300 });
});

test("dragging a fixedPane:b divider resizes pane B, clamps, and persists on release", () => {
  const values = store();
  const split = new SplitView(new Box(), new Box(), {
    fixedPane: "b",
    defaultPx: 200,
    min: 150,
    max: 420,
    persistKey: "t.rail",
  });
  const renderer = new RecordingRenderer();
  split.mount(renderer, "root");

  renderer.commandResults.push(rect(200));
  expect(renderer.emit(drag(split.divider.id, "start", 0))).toEqual({ type: "prevent-default" });
  expect(renderer.emit(drag(split.divider.id, "move", -30))).toEqual({ type: "prevent-default" });
  expect(split.paneB.state.layout.width).toEqual({ unit: "px", value: 230 });
  expect(values.size).toBe(0);

  expect(renderer.emit(drag(split.divider.id, "end", -900))).toEqual({ type: "consume" });
  expect(split.paneB.state.layout.width).toEqual({ unit: "px", value: 420 });
  expect(values.get("yore-splitter.t.rail")).toBe("420");
});

test("a cancelled drag restores the size captured at press and does not persist", () => {
  const values = store();
  const split = new SplitView(new Box(), new Box(), { defaultPx: 200, persistKey: "t.c" });
  const renderer = new RecordingRenderer();
  split.mount(renderer, "root");
  renderer.commandResults.push(rect(200));
  renderer.emit(drag(split.divider.id, "start", 0));
  renderer.commandResults.push(rect(200));
  expect(renderer.emit(drag(split.divider.id, "move", 80))).toEqual({ type: "prevent-default" });
  expect(split.paneA.state.layout.width).toEqual({ unit: "px", value: 280 });
  expect(renderer.emit(drag(split.divider.id, "cancel", 80))).toEqual({ type: "consume" });
  expect(split.paneA.state.layout.width).toEqual({ unit: "px", value: 200 });
  expect(values.size).toBe(0);
});

test("arrow, shift-arrow, Home and End step a px split and persist", () => {
  const values = store();
  const split = new SplitView(new Box(), new Box(), {
    defaultPx: 200,
    min: 150,
    max: 420,
    persistKey: "t.k",
  });
  const renderer = new RecordingRenderer();
  split.mount(renderer, "root");
  const press = (name: string, shift = false, measured = 200) => {
    renderer.commandResults.push(rect(measured));
    return renderer.emit(key(split.divider.id, name, shift));
  };

  expect(press("ArrowRight")).toEqual({ type: "prevent-default" });
  expect(values.get("yore-splitter.t.k")).toBe("208");
  press("ArrowLeft", true, 208);
  expect(values.get("yore-splitter.t.k")).toBe("150");
  press("End", false, 150);
  expect(values.get("yore-splitter.t.k")).toBe("420");
  press("Home", false, 420);
  expect(values.get("yore-splitter.t.k")).toBe("150");
  expect(renderer.emit(key(split.divider.id, "a"))).not.toEqual({ type: "prevent-default" });
});

test("a collapsible pane's visibility persists alongside its width", () => {
  const values = store();
  const split = () =>
    new SplitView(new Box(), new Box(), {
      defaultPx: 200,
      persistKey: "t.rail",
      persistShown: true,
    });

  // Nothing stored: the app keeps its own default, which is written through.
  const fresh = split();
  expect(fresh.storedShown("a")).toBeNull();
  fresh.bindShowA(signal(false));
  expect(fresh.paneA.state.layout.hidden).toBe(true);
  expect(values.get("yore-splitter.t.rail.showA")).toBe("0");

  // A stored state is what the app starts its own signal from.
  values.set("yore-splitter.t.rail.showA", "1");
  const restored = split();
  const source = signal(restored.storedShown("a") ?? false);
  restored.bindShowA(source);
  expect(source.get()).toBe(true);
  expect(restored.isShowA()).toBe(true);
  expect(restored.paneA.state.layout.hidden).toBe(false);
  expect(restored.divider.state.layout.hidden).toBe(false);

  // A later toggle writes through.
  source.set(false);
  expect(values.get("yore-splitter.t.rail.showA")).toBe("0");
  expect(restored.divider.state.layout.hidden).toBe(true);
});

test("a pre-widget storage key is read when the widget's own key is empty", () => {
  const values = store();
  values.set("yore.spin.treeShown", "0");
  const split = new SplitView(new Box(), new Box(), { persistKey: "t.legacy", persistShown: true });
  expect(split.storedShown("a", "yore.spin.treeShown")).toBe(false);
  split.showA(false);
  expect(values.get("yore-splitter.t.legacy.showA")).toBe("0");

  // Once the widget owns a value, the legacy key no longer speaks.
  values.set("yore.spin.treeShown", "1");
  const second = new SplitView(new Box(), new Box(), { persistKey: "t.legacy" });
  expect(second.storedShown("a", "yore.spin.treeShown")).toBe(false);
});

test("visibility is not persisted without persistShown and a persistKey", () => {
  const values = store();
  new SplitView(new Box(), new Box()).showA(false);
  new SplitView(new Box(), new Box(), { persistKey: "t.quiet" }).showA(false);
  expect(values.size).toBe(0);
});

test("a y-axis ratio split drags by height and keeps its raw persistence key", () => {
  const values = store();
  const split = new SplitView(new Box(), new Box(), {
    mode: "ratio",
    axis: "y",
    defaultRatio: 0.5,
    min: 0.2,
    max: 0.8,
    persistKey: "t.ratio",
  });
  expect(split.divider.state.semantics.orientation).toBe("horizontal");
  expect(split.divider.state.paint.cursor).toBe("row-resize");
  const renderer = new RecordingRenderer();
  split.mount(renderer, "root");

  renderer.commandResults.push(rect(400, 150));
  renderer.emit(drag(split.divider.id, "start", 0));
  renderer.commandResults.push(rect(400, 300));
  renderer.emit(drag(split.divider.id, "end", 500, 30));
  expect(split.paneA.state.layout.basis).toEqual({ unit: "percent", value: 60 });
  expect(values.get("t.ratio")).toBe("0.6000");
});
