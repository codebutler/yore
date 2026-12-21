import { widgetKernel } from "../widget-kernel-access.ts";
import { afterEach, expect, test } from "bun:test";
import type { Rect, WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { memoryWidgetState } from "../host-services.ts";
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

const hosts: Array<ReturnType<typeof recordingEnvironment>> = [];

/** An environment whose widget state is `values` (shared between hosts when
 *  passed), and a mount into it. */
function store(values = new Map<string, string>()) {
  const host = recordingEnvironment(320, true, {
    host: { widgetState: memoryWidgetState(values) },
  });
  hosts.push(host);
  const renderer = host.renderer;
  const mount = (widget: SplitView) =>
    widgetKernel(widget).mount(renderer, "root", host.environment);
  return { values, renderer, mount, environment: host.environment };
}

afterEach(() => {
  for (const host of hosts.splice(0)) host.environment.dispose();
});

test("the divider is a focusable vertical separator between two panes", () => {
  const split = new SplitView(new Box(), new Box(), { defaultPx: 200, min: 150, max: 420 });
  expect(split.childNodes).toEqual([split.paneA, split.divider, split.paneB]);
  expect(widgetKernel(split.divider).state.semantics).toMatchObject({
    role: "separator",
    label: "Resize panes",
    focusable: true,
    tabIndex: 0,
    orientation: "vertical",
    valueNow: 200,
    valueMin: 150,
    valueMax: 420,
  });
  expect(widgetKernel(split.divider).state.paint.cursor).toBe("col-resize");
  expect(widgetKernel(split.paneA).state.layout.width).toEqual({ unit: "px", value: 200 });
});

test("orientation stacks the panes, the fixed pane keeping its size along the new direction", () => {
  const split = new SplitView(new Box(), new Box(), { defaultPx: 200 });
  const before = split.divider;
  split.orientation("vertical");
  expect(split.getOrientation()).toBe("vertical");
  expect(split.childNodes).toEqual([split.paneA, split.divider, split.paneB]);
  expect(split.divider).not.toBe(before);
  expect(before.lifecycle).toBe("disposed");
  expect(widgetKernel(split.divider).state.semantics.orientation).toBe("horizontal");
  expect(widgetKernel(split.divider).state.paint.cursor).toBe("row-resize");
  expect(widgetKernel(split.paneA).state.layout.width).toBeUndefined();
  expect(widgetKernel(split.paneA).state.layout.height).toEqual({ unit: "px", value: 200 });
  // A hidden pane hides the new divider too.
  split.showB(false);
  expect(split.divider.isHidden()).toBe(true);
  split.orientation("horizontal");
  expect(widgetKernel(split.paneA).state.layout.width).toEqual({ unit: "px", value: 200 });
});

test("a split self-grows and resets both automatic minimums", () => {
  const split = new SplitView(new Box(), new Box());
  expect(widgetKernel(split).state.layout).toMatchObject({
    grow: 1,
    shrink: 1,
    basis: { unit: "px", value: 0 },
    minWidth: { unit: "px", value: 0 },
    minHeight: { unit: "px", value: 0 },
  });
  // The default is a default, not a lock: a caller still overrides it.
  expect(widgetKernel(split.growAuto()).state.layout.basis).toEqual({ unit: "auto" });
});

test("slotPx sizes the fixed pane to the slot minus this split's own divider", () => {
  expect(
    widgetKernel(new SplitView(new Box(), new Box(), { slotPx: 210 }).paneA).state.layout.width,
  ).toEqual({
    unit: "px",
    value: 209,
  });
  expect(
    widgetKernel(new SplitView(new Box(), new Box(), { slotPx: 210, dividerPx: 5 }).paneA).state
      .layout.width,
  ).toEqual({ unit: "px", value: 205 });
  // defaultPx is the pane's own size and wins outright.
  expect(
    widgetKernel(new SplitView(new Box(), new Box(), { slotPx: 210, defaultPx: 168 }).paneA).state
      .layout.width,
  ).toEqual({ unit: "px", value: 168 });
  // A stored width still wins over either default, once the split is
  // mounted where it was stored.
  const { values, mount } = store();
  values.set("yore-splitter.t.slot", "300");
  const stored = new SplitView(new Box(), new Box(), { slotPx: 210, persistKey: "t.slot" });
  expect(widgetKernel(stored.paneA).state.layout.width).toEqual({ unit: "px", value: 209 });
  mount(stored);
  expect(widgetKernel(stored.paneA).state.layout.width).toEqual({ unit: "px", value: 300 });
});

test("dragging a fixedPane:b divider resizes pane B, clamps, and persists on release", () => {
  const { values, renderer, mount } = store();
  const split = new SplitView(new Box(), new Box(), {
    fixedPane: "b",
    defaultPx: 200,
    min: 150,
    max: 420,
    persistKey: "t.rail",
  });
  mount(split);

  renderer.commandResults.push(rect(200));
  expect(renderer.emit(drag(split.divider.id, "start", 0))).toEqual({ type: "prevent-default" });
  expect(renderer.emit(drag(split.divider.id, "move", -30))).toEqual({ type: "prevent-default" });
  expect(widgetKernel(split.paneB).state.layout.width).toEqual({ unit: "px", value: 230 });
  expect(values.size).toBe(0);

  expect(renderer.emit(drag(split.divider.id, "end", -900))).toEqual({ type: "consume" });
  expect(widgetKernel(split.paneB).state.layout.width).toEqual({ unit: "px", value: 420 });
  expect(values.get("yore-splitter.t.rail")).toBe("420");
});

test("a cancelled drag restores the size captured at press and does not persist", () => {
  const { values, renderer, mount } = store();
  const split = new SplitView(new Box(), new Box(), { defaultPx: 200, persistKey: "t.c" });
  mount(split);
  renderer.commandResults.push(rect(200));
  renderer.emit(drag(split.divider.id, "start", 0));
  renderer.commandResults.push(rect(200));
  expect(renderer.emit(drag(split.divider.id, "move", 80))).toEqual({ type: "prevent-default" });
  expect(widgetKernel(split.paneA).state.layout.width).toEqual({ unit: "px", value: 280 });
  expect(renderer.emit(drag(split.divider.id, "cancel", 80))).toEqual({ type: "consume" });
  expect(widgetKernel(split.paneA).state.layout.width).toEqual({ unit: "px", value: 200 });
  expect(values.size).toBe(0);
});

test("arrow, shift-arrow, Home and End step a px split and persist", () => {
  const { values, renderer, mount } = store();
  const split = new SplitView(new Box(), new Box(), {
    defaultPx: 200,
    min: 150,
    max: 420,
    persistKey: "t.k",
  });
  mount(split);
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
  const values = new Map<string, string>();
  const split = () =>
    new SplitView(new Box(), new Box(), {
      defaultPx: 200,
      persistKey: "t.rail",
      persistShown: true,
    });

  // Nothing stored: the app keeps its own default, which is written through.
  const first = store(values);
  const fresh = split();
  expect(fresh.storedShown("a")).toBeNull();
  first.mount(fresh);
  expect(fresh.storedShown("a")).toBeNull();
  fresh.bindShowA(signal(false));
  expect(widgetKernel(fresh.paneA).state.layout.hidden).toBe(true);
  expect(values.get("yore-splitter.t.rail.showA")).toBe("0");

  // Mounted where a state is stored, the split shows it from its first frame.
  values.set("yore-splitter.t.rail.showA", "1");
  const second = store(values);
  const restored = split();
  restored.showA(false);
  second.mount(restored);
  expect(restored.storedShown("a")).toBe(true);
  expect(restored.isShowA()).toBe(true);
  expect(widgetKernel(restored.paneA).state.layout.hidden).toBe(false);
  expect(widgetKernel(restored.divider).state.layout.hidden).toBe(false);
  expect(second.renderer.mounts[0].root.children[0].state.layout.hidden).toBe(false);

  // A later toggle writes through.
  restored.showA(false);
  expect(values.get("yore-splitter.t.rail.showA")).toBe("0");
  expect(widgetKernel(restored.divider).state.layout.hidden).toBe(true);
});

test("a pre-widget storage key is read when the widget's own key is empty", () => {
  const { values, mount } = store();
  values.set("yore.spin.treeShown", "0");
  const split = new SplitView(new Box(), new Box(), { persistKey: "t.legacy", persistShown: true });
  mount(split);
  expect(split.storedShown("a", "yore.spin.treeShown")).toBe(false);
  split.showA(false);
  expect(values.get("yore-splitter.t.legacy.showA")).toBe("0");

  // Once the widget owns a value, the legacy key no longer speaks.
  values.set("yore.spin.treeShown", "1");
  const second = new SplitView(new Box(), new Box(), { persistKey: "t.legacy" });
  store(values).mount(second);
  expect(second.storedShown("a", "yore.spin.treeShown")).toBe(false);
});

test("visibility is not persisted without persistShown and a persistKey", () => {
  const { values, mount } = store();
  const plain = new SplitView(new Box(), new Box());
  const quiet = new SplitView(new Box(), new Box(), { persistKey: "t.quiet" });
  mount(plain);
  store(values).mount(quiet);
  plain.showA(false);
  quiet.showA(false);
  expect(values.size).toBe(0);
});

test("a split keeps its state in the environment it is shown in", () => {
  const values = new Map<string, string>();
  const options = { defaultPx: 200, persistKey: "t.env", persistShown: true } as const;
  // Written in one environment…
  const first = store(values);
  const a = new SplitView(new Box(), new Box(), options);
  first.mount(a);
  first.renderer.commandResults.push(rect(200));
  first.renderer.emit(key(a.divider.id, "ArrowRight"));
  a.showB(false);
  expect([...values]).toEqual([
    ["yore-splitter.t.env", "208"],
    ["yore-splitter.t.env.showB", "0"],
  ]);
  // …read back by a new split in another environment over the same store.
  const b = new SplitView(new Box(), new Box(), options);
  expect(widgetKernel(b.paneA).state.layout.width).toEqual({ unit: "px", value: 200 });
  store(values).mount(b);
  expect(widgetKernel(b.paneA).state.layout.width).toEqual({ unit: "px", value: 208 });
  expect(b.isShowB()).toBe(false);
});

test("a split detached, or in an environment with no store, keeps nothing and does not throw", () => {
  const detached = new SplitView(new Box(), new Box(), {
    defaultPx: 200,
    persistKey: "t.none",
    persistShown: true,
  });
  detached.showA(false);
  expect(detached.storedShown("a")).toBeNull();
  const bare = recordingEnvironment(320, true, { host: null });
  hosts.push(bare);
  const split = new SplitView(new Box(), new Box(), {
    defaultPx: 200,
    persistKey: "t.none",
    persistShown: true,
  });
  widgetKernel(split).mount(bare.renderer, "root", bare.environment);
  bare.renderer.commandResults.push(rect(200));
  expect(() => bare.renderer.emit(key(split.divider.id, "ArrowRight"))).not.toThrow();
  split.showA(false);
  expect(widgetKernel(split.paneA).state.layout.width).toEqual({ unit: "px", value: 208 });
  expect(split.storedShown("a")).toBeNull();
});

test("a split moved to another tree writes to the store it is in now", () => {
  const firstValues = new Map<string, string>();
  const secondValues = new Map<string, string>();
  const first = store(firstValues);
  const second = store(secondValues);
  const a = new Box();
  const b = new Box();
  widgetKernel(a).mount(first.renderer, "a", first.environment);
  widgetKernel(b).mount(second.renderer, "b", second.environment);
  const split = new SplitView(new Box(), new Box(), { persistKey: "t.move", persistShown: true });
  a.child(split);
  b.child(split);
  split.showA(false);
  expect(firstValues.size).toBe(0);
  expect(secondValues.get("yore-splitter.t.move.showA")).toBe("0");
});

test("an explicit position before mount wins over the stored width", () => {
  const { values, mount } = store();
  values.set("yore-splitter.t.pos", "300");
  const split = new SplitView(new Box(), new Box(), { defaultPx: 200, persistKey: "t.pos" });
  split.position(250);
  mount(split);
  expect(widgetKernel(split.paneA).state.layout.width).toEqual({ unit: "px", value: 250 });
});

test("a y-axis ratio split drags by height and keeps its raw persistence key", () => {
  const { values, renderer, mount } = store();
  const split = new SplitView(new Box(), new Box(), {
    mode: "ratio",
    axis: "y",
    defaultRatio: 0.5,
    min: 0.2,
    max: 0.8,
    persistKey: "t.ratio",
  });
  expect(widgetKernel(split.divider).state.semantics.orientation).toBe("horizontal");
  expect(widgetKernel(split.divider).state.paint.cursor).toBe("row-resize");
  mount(split);

  renderer.commandResults.push(rect(400, 150));
  renderer.emit(drag(split.divider.id, "start", 0));
  renderer.commandResults.push(rect(400, 300));
  renderer.emit(drag(split.divider.id, "end", 500, 30));
  expect(widgetKernel(split.paneA).state.layout.basis).toEqual({ unit: "percent", value: 60 });
  expect(values.get("t.ratio")).toBe("0.6000");
});

test("a ratio split restores its stored share when mounted, and when pane B comes back", () => {
  const { values, mount } = store();
  values.set("t.share", "0.3000");
  const split = new SplitView(new Box(), new Box(), {
    mode: "ratio",
    defaultRatio: 0.5,
    persistKey: "t.share",
  });
  expect(widgetKernel(split.paneA).state.layout.basis).toEqual({ unit: "percent", value: 50 });
  mount(split);
  expect(widgetKernel(split.paneA).state.layout.basis).toEqual({ unit: "percent", value: 30 });
  split.showB(false);
  values.set("t.share", "0.4000");
  split.showB(true);
  expect(widgetKernel(split.paneA).state.layout.basis).toEqual({ unit: "percent", value: 40 });
});

test("a ratio split's restored panes take the stored share, mounted as a root or inserted", () => {
  const values = new Map<string, string>([
    ["t.both", "0.3000"],
    ["yore-splitter.t.both.showB", "1"],
  ]);
  const make = () => {
    const split = new SplitView(new Box(), new Box(), {
      mode: "ratio",
      defaultRatio: 0.5,
      persistKey: "t.both",
      persistShown: true,
    });
    split.showB(false);
    return split;
  };
  const asRoot = make();
  store(values).mount(asRoot);
  expect(asRoot.isShowB()).toBe(true);
  expect(widgetKernel(asRoot.paneA).state.layout.basis).toEqual({ unit: "percent", value: 30 });

  const host = store(values);
  const parent = new Box();
  widgetKernel(parent).mount(host.renderer, "parent", host.environment);
  const inserted = make();
  parent.child(inserted);
  expect(inserted.isShowB()).toBe(true);
  expect(widgetKernel(inserted.paneA).state.layout.basis).toEqual({ unit: "percent", value: 30 });
});

test("horizontal SplitView enters compact drawer mode below compactBelowPx without mutating persisted state", () => {
  const { values, renderer, mount } = store();
  const split = new SplitView(new Box().ariaLabel("Locations"), new Box(), {
    defaultPx: 180,
    persistKey: "t.mobile",
    persistShown: true,
  });
  mount(split);

  // Desktop width (> 520): unchanged side-by-side.
  renderer.emit({ type: "resize", id: split.id, width: 640, height: 480 });
  expect(split._isCompact()).toBe(false);
  expect(split.paneA.isHidden()).toBe(false);
  expect(split.paneB.isHidden()).toBe(false);
  expect(split.divider.isHidden()).toBe(false);

  // Narrow width (< 520): primary paneB fills width, secondary paneA hidden until toggled.
  renderer.emit({ type: "resize", id: split.id, width: 390, height: 700 });
  expect(split._isCompact()).toBe(true);
  expect(split.paneA.isHidden()).toBe(true);
  expect(split.paneB.isHidden()).toBe(false);
  expect(split.divider.isHidden()).toBe(true);
  expect(split.isShowA()).toBe(true);
  // The shown pane positions what is placed in it (not the split, whose top
  // is the compact bar).
  expect(widgetKernel(split.paneB).state.layout.position).toBe("relative");
  expect(values.size).toBe(0);

  // Opening the drawer overlays paneA without mutating storage.
  split._setCompactDrawerOpen(true);
  expect(split._isCompactDrawerOpen()).toBe(true);
  expect(split.paneA.isHidden()).toBe(false);
  expect(widgetKernel(split.paneA).state.layout.position).toBe("absolute");
  expect(values.size).toBe(0);

  // Widening back restores desktop side-by-side layout and original width.
  renderer.emit({ type: "resize", id: split.id, width: 640, height: 480 });
  expect(split._isCompact()).toBe(false);
  expect(split._isCompactDrawerOpen()).toBe(false);
  expect(split.paneA.isHidden()).toBe(false);
  expect(split.divider.isHidden()).toBe(false);
  expect(widgetKernel(split.paneA).state.layout.position).toBeUndefined();
  expect(widgetKernel(split.paneA).state.layout.width).toEqual({ unit: "px", value: 180 });
  expect(values.size).toBe(0);
});

test("SplitView respects mobileBehavior: none and stack, and coarse pointer enlarges divider hit target", () => {
  const host = recordingEnvironment(390, true);
  hosts.push(host);
  Object.assign(host.environment.services, {
    pointer: { read: () => null, coarse: () => true },
  });
  const fixed = new SplitView(new Box(), new Box(), {
    defaultPx: 160,
    mobileBehavior: "none",
  });
  widgetKernel(fixed).mount(host.renderer, "fixed", host.environment);
  host.renderer.emit({ type: "resize", id: fixed.id, width: 390, height: 500 });
  expect(fixed._isCompact()).toBe(false);
  // Coarse pointer enlarges the 1px divider hit target to 25px (1 + 24).
  expect(widgetKernel(fixed.divider).state.layout.width).toEqual({ unit: "px", value: 25 });

  const stacked = new SplitView(new Box(), new Box(), {
    defaultPx: 160,
    mobileBehavior: "stack",
  });
  widgetKernel(stacked).mount(host.renderer, "stacked", host.environment);
  host.renderer.emit({ type: "resize", id: stacked.id, width: 390, height: 500 });
  expect(stacked._isCompact()).toBe(true);
  expect(widgetKernel(stacked).state.layout.mode).toBe("column");
  expect(stacked.paneA.isHidden()).toBe(false);
  expect(stacked.paneB.isHidden()).toBe(false);
});
