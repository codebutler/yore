import { afterEach, expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../widget-kernel.ts";
import type { Rect, RenderResult, WidgetEvent, WidgetId } from "../../platform/renderer/types.ts";
import { setPersistentValueStore } from "../../platform/renderer/persistent-storage.ts";
import type { RenderSnapshot } from "../../platform/renderer/types.ts";
import { recordingEnvironment } from "../test-environment.ts";
import {
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  pinPanel,
  type DockLayoutValue,
  type DockTree,
} from "../dock-layout-model.ts";
import { Box } from "./box.ts";
import { DOCK_DEFAULT_MODE, DockLayout } from "./dock-layout.ts";
import { DockPanelFrame } from "./dock-panel-frame.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function burstDefault(): DockLayoutValue {
  return dockLayout(
    dockSplit(
      "x",
      [dockCenter(), dockSplit("y", [dockTabs(["props"]), dockTabs(["layers"])], [1, 1])],
      [1, 200],
    ),
  );
}

function shape(node: DockTree): unknown {
  return node.kind === "center"
    ? "C"
    : node.kind === "tabs"
      ? node.panels.join("+")
      : { [node.axis]: node.children.map(shape) };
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

function fixture(options: { persistKey?: string; minWidth?: number; minHeight?: number } = {}) {
  const built = { props: 0, layers: 0, tools: 0 };
  const props = new Box();
  const layers = new Box();
  const tool = new Box();
  const center = new Box();
  const dock = new DockLayout({ persistKey: options.persistKey, defaultLayout: burstDefault() })
    .panel({
      id: "props",
      title: "Properties",
      content: () => (built.props++, props),
    })
    .panel({
      id: "layers",
      title: "Layers",
      minWidth: options.minWidth,
      minHeight: options.minHeight,
      content: () => (built.layers++, layers),
      headerTools: () => (built.tools++, [tool]),
    })
    .center(center);
  return { dock, props, layers, tool, center, built };
}

function frames(root: WidgetNode): DockPanelFrame[] {
  const out: DockPanelFrame[] = [];
  const walk = (node: WidgetNode) => {
    if (node instanceof DockPanelFrame) out.push(node);
    node.childNodes.forEach(walk);
  };
  walk(root);
  return out;
}

function within(node: WidgetNode, ancestor: WidgetNode): boolean {
  return ancestor.contains(node);
}

function rect(left: number, top: number, width: number, height: number): RenderResult {
  const value: Rect = { left, top, width, height, right: left + width, bottom: top + height };
  return { type: "rect", rect: value };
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
  };
}

function pointer(
  id: WidgetId,
  phase: "down" | "move" | "up" | "cancel" | "enter" | "leave",
  x: number,
  y: number,
): Extract<WidgetEvent, { type: "pointer" }> {
  return {
    type: "pointer",
    id,
    phase,
    pointerId: 7,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: phase === "up" ? 0 : 1,
    clientX: x,
    clientY: y,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
    modifiers,
  };
}

/** The band of a lone-panel frame is its first child. */
function band(frame: DockPanelFrame): WidgetNode {
  return frame.childNodes[0]!;
}

/** Layout used by the drag tests: 800×600, a 200px rail split in half. */
function pushDragRects(renderer: RecordingRenderer) {
  renderer.commandResults.push(
    rect(0, 0, 800, 600), // the DockLayout
    rect(0, 0, 600, 600), // the center well
    rect(600, 0, 200, 300), // props
    rect(600, 300, 200, 300), // layers
  );
}

test("renders the default arrangement and builds each panel's content once", () => {
  const { dock, props, layers, tool, center, built } = fixture();
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
  const [propsFrame, layersFrame] = frames(dock);
  expect(within(props, propsFrame!.body)).toBe(true);
  expect(within(layers, layersFrame!.body)).toBe(true);
  expect(within(tool, band(layersFrame!))).toBe(true);
  expect(within(center, dock)).toBe(true);
  expect(built).toEqual({ props: 1, layers: 1, tools: 1 });
});

test("a re-dock moves the retained content — it is never rebuilt", () => {
  const { dock, props, layers, tool, center, built } = fixture();
  const propsHost = props.parent;
  const layersHost = layers.parent;
  const untouched = frames(dock)[0];

  dock.onLayoutChange(() => {});
  const renderer = new RecordingRenderer();
  dock.mount(renderer, "root");
  const layersBand = band(frames(dock)[1]!);
  renderer.emit(pointer(layersBand.id, "down", 700, 310));
  pushDragRects(renderer);
  renderer.emit(pointer(layersBand.id, "move", 300, 300));
  renderer.emit(pointer(layersBand.id, "move", 20, 300)); // the outer left edge guide
  renderer.emit(pointer(layersBand.id, "up", 20, 300));

  expect(shape(dock.value().root)).toEqual({ x: ["layers", "C", "props"] });
  expect(layers.parent).toBe(layersHost);
  expect(props.parent).toBe(propsHost);
  expect(within(layers, dock) && within(props, dock) && within(center, dock)).toBe(true);
  expect(within(tool, dock)).toBe(true);
  expect(built).toEqual({ props: 1, layers: 1, tools: 1 });
  expect(layers.lifecycle).toBe("mounted");
  // The Properties frame is rebuilt only if its node changed; its content is not.
  expect(untouched).toBeDefined();
});

test("each compass zone and outer edge docks where the model says", () => {
  const cases: [number, number, unknown][] = [
    [700, 150, { x: ["C", "props+layers"] }], // props compass: center
    [670, 150, { x: ["C", "layers", "props"] }], // left
    [730, 150, { x: ["C", "props", "layers"] }], // right
    [700, 120, { x: ["C", { y: ["layers", "props"] }] }], // top
    [700, 180, { x: ["C", { y: ["props", "layers"] }] }], // bottom (already there)
    [20, 300, { x: ["layers", "C", "props"] }], // outer left
    [780, 300, { x: ["C", "props", "layers"] }], // outer right
    [400, 20, { y: ["layers", { x: ["C", "props"] }] }], // outer top
    [400, 580, { y: [{ x: ["C", "props"] }, "layers"] }], // outer bottom
    [270, 300, { x: ["layers", "C", "props"] }], // center well: left
    [300, 330, { x: [{ y: ["C", "layers"] }, "props"] }], // center well: bottom
  ];
  for (const [x, y, expected] of cases) {
    const { dock } = fixture();
    const renderer = new RecordingRenderer();
    dock.mount(renderer, "root");
    const grip = band(frames(dock)[1]!);
    renderer.emit(pointer(grip.id, "down", 700, 310));
    pushDragRects(renderer);
    renderer.emit(pointer(grip.id, "move", x, y));
    renderer.emit(pointer(grip.id, "up", x, y));
    expect(shape(dock.value().root)).toEqual(expected);
  }
});

test("a sub-threshold press, and a release off every guide, change nothing", () => {
  const { dock } = fixture();
  const before = dock.value();
  const renderer = new RecordingRenderer();
  dock.mount(renderer, "root");
  const grip = band(frames(dock)[1]!);

  renderer.emit(pointer(grip.id, "down", 700, 310));
  renderer.emit(pointer(grip.id, "move", 702, 311));
  renderer.emit(pointer(grip.id, "up", 702, 311));
  expect(dock.value()).toBe(before);

  renderer.emit(pointer(grip.id, "down", 700, 310));
  pushDragRects(renderer);
  renderer.emit(pointer(grip.id, "move", 100, 100));
  renderer.emit(pointer(grip.id, "up", 100, 100));
  expect(dock.value()).toBe(before);

  renderer.emit(pointer(grip.id, "down", 700, 310));
  pushDragRects(renderer);
  renderer.emit(pointer(grip.id, "move", 20, 300));
  renderer.emit(pointer(grip.id, "cancel", 20, 300));
  expect(dock.value()).toBe(before);
});

test("a press on a header tool never starts a dock drag", () => {
  const { dock, tool } = fixture();
  const before = dock.value();
  const renderer = new RecordingRenderer();
  dock.mount(renderer, "root");
  renderer.emit(pointer(tool.id, "down", 780, 310));
  pushDragRects(renderer);
  renderer.emit(pointer(tool.id, "move", 20, 300));
  renderer.emit(pointer(tool.id, "up", 20, 300));
  expect(dock.value()).toBe(before);
});

test("activating a tab that was inactive when the frame was built shows its tools", () => {
  const built = { tools: 0 };
  const tool = new Box();
  const dock = new DockLayout({
    defaultLayout: dockLayout(
      dockSplit("x", [dockCenter(), dockTabs(["props", "layers"], "props")], [1, 200]),
    ),
  })
    .panel({ id: "props", title: "Properties", content: () => new Box() })
    .panel({
      id: "layers",
      title: "Layers",
      content: () => new Box(),
      headerTools: () => (built.tools++, [tool]),
    })
    .center(new Box());
  const renderer = new RecordingRenderer();
  const mounted = dock.mount(renderer, "root");
  const frame = frames(dock)[0]!;
  expect(frame.activePanel()).toBe("props");
  expect(built.tools).toBe(0);
  expect(within(tool, frame)).toBe(false);

  dock.activatePanel("layers");
  expect(frames(dock)[0]).toBe(frame);
  expect(built.tools).toBe(1);
  expect(within(tool, frame)).toBe(true);
  mounted.dispose();
});

test("tabbing two panels shows a tab strip; the inactive pane stays laid out", () => {
  const { dock, props, layers, tool } = fixture();
  const renderer = new RecordingRenderer();
  dock.mount(renderer, "root");
  const grip = band(frames(dock)[1]!);
  renderer.emit(pointer(grip.id, "down", 700, 310));
  pushDragRects(renderer);
  renderer.emit(pointer(grip.id, "move", 700, 150));
  renderer.emit(pointer(grip.id, "up", 700, 150));

  const [frame] = frames(dock);
  expect(frames(dock)).toHaveLength(1);
  expect(frame!.activePanel()).toBe("layers");
  expect(within(props, frame!.body) && within(layers, frame!.body)).toBe(true);
  expect(props.parent!.state.paint.visibility).toBe("hidden");
  expect(layers.parent!.state.paint.visibility).toBe("visible");
  expect(within(tool, frame!)).toBe(true);

  dock.activatePanel("props");
  expect(frames(dock)[0]).toBe(frame!); // adopted in place, not rebuilt
  expect(props.parent!.state.paint.visibility).toBe("visible");
  expect(layers.parent!.state.paint.visibility).toBe("hidden");
  expect(within(tool, frame!)).toBe(false);
  expect(tool.lifecycle).not.toBe("disposed");
});

test("a center-first separator reports the fixed child's pixel size", () => {
  const { dock } = fixture();
  const values: number[] = [];
  const walk = (node: WidgetNode) => {
    if (node.state.semantics.role === "separator" && node.state.semantics.valueNow != null) {
      values.push(node.state.semantics.valueNow);
    }
    node.childNodes.forEach(walk);
  };
  walk(dock);
  expect(values).toContain(200);
});

function separatorValue(root: WidgetNode, orientation: "vertical" | "horizontal"): number {
  let value: number | null = null;
  const walk = (node: WidgetNode) => {
    if (
      node.state.semantics.role === "separator" &&
      node.state.semantics.orientation === orientation
    ) {
      value = node.state.semantics.valueNow ?? null;
    }
    node.childNodes.forEach(walk);
  };
  walk(root);
  if (value === null) throw new Error(`no ${orientation} separator`);
  return value;
}

function separatorId(root: WidgetNode, orientation: "vertical" | "horizontal"): WidgetId {
  let id: WidgetId | null = null;
  const walk = (node: WidgetNode) => {
    if (
      node.state.semantics.role === "separator" &&
      node.state.semantics.orientation === orientation
    ) {
      id = node.id;
    }
    node.childNodes.forEach(walk);
  };
  walk(root);
  if (!id) throw new Error(`no ${orientation} separator`);
  return id;
}

/** Two slot measurements consumed by one divider key. */
function pressSeparator(
  renderer: RecordingRenderer,
  dock: DockLayout,
  orientation: "vertical" | "horizontal",
  name: string,
  first: number,
  second: number,
) {
  renderer.commandResults.push(rect(0, 0, first, 600), rect(first, 0, second, 600));
  return renderer.emit(key(separatorId(dock, orientation), name));
}

test("keyboard steps follow the announced fixed size when the center leads", () => {
  const { dock } = fixture();
  const renderer = new RecordingRenderer();
  dock.mount(renderer, "root");
  expect(separatorValue(dock, "vertical")).toBe(200);

  expect(pressSeparator(renderer, dock, "vertical", "ArrowRight", 600, 200)).toEqual({
    type: "prevent-default",
  });
  expect(separatorValue(dock, "vertical")).toBe(208);

  expect(pressSeparator(renderer, dock, "vertical", "ArrowLeft", 592, 208)).toEqual({
    type: "prevent-default",
  });
  expect(separatorValue(dock, "vertical")).toBe(200);

  expect(pressSeparator(renderer, dock, "vertical", "Home", 600, 200)).toEqual({
    type: "prevent-default",
  });
  expect(separatorValue(dock, "vertical")).toBe(80);

  expect(pressSeparator(renderer, dock, "vertical", "End", 720, 80)).toEqual({
    type: "prevent-default",
  });
  expect(separatorValue(dock, "vertical")).toBe(680);
});

test("keyboard steps follow a fixed pane that leads the center", () => {
  const dock = new DockLayout({
    defaultLayout: dockLayout(dockSplit("x", [dockTabs(["props"]), dockCenter()], [200, 1])),
  })
    .panel({ id: "props", title: "Properties", content: () => new Box() })
    .center(new Box());
  const renderer = new RecordingRenderer();
  dock.mount(renderer, "root");
  expect(separatorValue(dock, "vertical")).toBe(200);

  expect(pressSeparator(renderer, dock, "vertical", "ArrowRight", 200, 600)).toEqual({
    type: "prevent-default",
  });
  expect(separatorValue(dock, "vertical")).toBe(208);

  expect(pressSeparator(renderer, dock, "vertical", "ArrowLeft", 208, 592)).toEqual({
    type: "prevent-default",
  });
  expect(separatorValue(dock, "vertical")).toBe(200);
});

test("close parks the content, show restores the position, reset restores the default", () => {
  const { dock, layers, built } = fixture();
  const visible = dock.isVisible("layers");
  dock.close("layers");
  expect(visible.get()).toBe(false);
  expect(shape(dock.value().root)).toEqual({ x: ["C", "props"] });
  expect(within(layers, dock)).toBe(true);
  expect(frames(dock)).toHaveLength(1);

  dock.show("layers");
  expect(visible.get()).toBe(true);
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });

  dock.toggle("props").toggle("layers");
  expect(shape(dock.value().root)).toBe("C");
  dock.reset();
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
  expect(built).toEqual({ props: 1, layers: 1, tools: 1 });
});

test("a closed panel's content is not built until it is first shown", () => {
  const built = { output: 0 };
  const fallback = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["props"])], [1, 200]), [
    "output",
  ]);
  const dock = new DockLayout({ defaultLayout: fallback })
    .panel({ id: "props", title: "Properties", content: () => new Box() })
    .panel({ id: "output", title: "Output", content: () => (built.output++, new Box()) })
    .center(new Box());
  expect(built.output).toBe(0);
  dock.show("output");
  expect(built.output).toBe(1);
});

test("viewMenuItems lists panels with checkmarks, then Reset Layout", () => {
  const { dock } = fixture();
  dock.close("layers");
  const items = dock.viewMenuItems();
  expect(items.map((item) => item.label ?? "-")).toEqual([
    "Properties",
    "Layers",
    "-",
    "Reset Layout",
  ]);
  expect(items.map((item) => item.current)).toEqual([true, false, undefined, undefined]);
  items[1]!.action!();
  expect(dock.isVisible("layers").get()).toBe(true);
  dock.close("props");
  items[3]!.action!();
  expect(dock.isVisible("props").get()).toBe(true);
});

test("the arrangement persists under yore-dock.<key> and survives a remount", () => {
  const values = store();
  const first = fixture({ persistKey: "t.dock" });
  expect(values.size).toBe(0); // nothing is written until the user changes something
  first.dock.close("props");
  expect(values.has("yore-dock.t.dock")).toBe(true);

  const second = fixture({ persistKey: "t.dock" });
  expect(shape(second.dock.value().root)).toEqual({ x: ["C", "layers"] });
  expect(second.dock.value().hidden).toEqual(["props"]);
  expect(second.built.props).toBe(0);
  second.dock.show("props");
  expect(shape(second.dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
});

test("a corrupt persisted blob falls back to the default at mount", () => {
  const values = store();
  values.set("yore-dock.t.bad", "{not json");
  const { dock } = fixture({ persistKey: "t.bad" });
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
});

test("a panel registered after the layout was saved lands where the default has it", () => {
  const values = store();
  values.set(
    "yore-dock.t.old",
    JSON.stringify(
      dockLayout(dockSplit("x", [dockCenter(), dockTabs(["props", "gone"])], [1, 260])),
    ),
  );
  const { dock } = fixture({ persistKey: "t.old" });
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
});

test("fifty re-docks leave exactly the live shell mounted", () => {
  const { dock, props, layers } = fixture();
  const renderer = new RecordingRenderer();
  dock.mount(renderer, "root");
  const count = () => {
    let total = 0;
    const walk = (node: WidgetNode) => {
      total++;
      node.childNodes.forEach(walk);
    };
    walk(dock);
    return total;
  };
  const baseline = count();
  const spots: [number, number][] = [
    [20, 300],
    [700, 150],
    [400, 580],
    [700, 180],
  ];
  for (let i = 0; i < 50; i++) {
    const frame = frames(dock).find((candidate) => within(layers, candidate))!;
    // Dragging out of a tab strip measures the strip first.
    const header = frame.childNodes[0]!;
    const tabbed = frame.activePanel() === "layers" && within(props, frame);
    const grip = tabbed ? header.childNodes[0]!.childNodes[1]! : header;
    if (tabbed) renderer.commandResults.push({ type: "none" }, rect(600, 0, 200, 24));
    renderer.emit(pointer(grip.id, "down", 700, 10));
    if (!tabbed) renderer.commandResults.length = 0;
    pushDragRects(renderer);
    const [x, y] = spots[i % spots.length]!;
    renderer.emit(pointer(grip.id, "move", x, y));
    renderer.emit(pointer(grip.id, "up", x, y));
    renderer.commandResults.length = 0;
  }
  dock.reset();
  expect(count()).toBe(baseline);
  expect(props.lifecycle).toBe("mounted");
  expect(layers.lifecycle).toBe("mounted");
});

// ── Auto-hide (I11 D1) ─────────────────────────────────────────────────────

const bounds = { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };

function press(renderer: RecordingRenderer, id: WidgetId) {
  return renderer.emit({
    type: "press",
    id,
    button: 0,
    clientX: 5,
    clientY: 5,
    clickCount: 1,
    bounds,
    modifiers,
  });
}

function pressKey(renderer: RecordingRenderer, id: WidgetId, name: string) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    key: name,
    code: name,
    repeat: false,
    composing: false,
    modifiers,
  });
}

function findAll(root: WidgetNode, match: (node: WidgetNode) => boolean): WidgetNode[] {
  const out: WidgetNode[] = [];
  const walk = (node: WidgetNode) => {
    if (match(node)) out.push(node);
    node.childNodes.forEach(walk);
  };
  walk(root);
  return out;
}

const labelled = (label: string) => (node: WidgetNode) => node.state.semantics.label === label;

/** The auto-hide strip tab for a panel title. */
function stripTab(dock: DockLayout, title: string): WidgetNode {
  const [tab] = findAll(
    dock,
    (node) => node.state.semantics.role === "button" && node.state.semantics.label === title,
  );
  if (!tab) throw new Error(`no strip tab ${title}`);
  return tab;
}

/** The slide-out container of an auto-hidden panel (a labelled group). */
function slideOut(dock: DockLayout, title: string): WidgetNode {
  const [box] = findAll(
    dock,
    (node) => node.state.semantics.role === "group" && node.state.semantics.label === title,
  );
  if (!box) throw new Error(`no slide-out ${title}`);
  return box;
}

function mounted(
  options: {
    persistKey?: string;
    minWidth?: number;
    minHeight?: number;
    reducedMotion?: boolean;
  } = {},
) {
  const env = recordingEnvironment(320, options.reducedMotion ?? true);
  const parts = fixture(options);
  env.environment.mount(parts.dock);
  return { ...env, ...parts };
}

test("the header pushpin auto-hides a panel; its content moves into a slide-out", () => {
  const { dock, renderer, layers, tool, built } = mounted();
  const layersHost = layers.parent!;
  const [pin] = findAll(frames(dock)[1]!, labelled("Auto Hide"));
  press(renderer, pin!.id);

  expect(shape(dock.value().root)).toEqual({ x: ["C", "props"] });
  expect(dock.value().autoHide.right).toEqual(["layers"]);
  expect(dock.isVisible("layers").get()).toBe(true); // auto-hidden is still open
  const box = slideOut(dock, "Layers");
  expect(within(layers, box)).toBe(true);
  expect(layers.parent).toBe(layersHost); // the same host moved, never rebuilt
  expect(within(tool, box)).toBe(true);
  expect(built).toEqual({ props: 1, layers: 1, tools: 1 });
  // Closed: laid out but invisible and inert — never display-less, so scroll
  // offsets and half-typed fields survive.
  expect(box.state.paint.visibility).toBe("hidden");
  expect(box.state.layout.hidden).not.toBe(true);
  expect(stripTab(dock, "Layers")).toBeDefined();
});

test("a strip tab slides the panel out; outside press and Escape slide it back", () => {
  const { dock, renderer, keyboard } = mounted();
  dock.pin("layers");
  const tab = stripTab(dock, "Layers");
  const box = slideOut(dock, "Layers");

  press(renderer, tab.id);
  expect(dock.slidOut().get()).toBe("layers");
  expect(box.state.paint.visibility).toBe("visible");
  expect(tab.state.semantics.selected).toBe(true);

  // A press on its own tab is not an outside press.
  renderer.emit({
    type: "outside-press",
    id: box.id,
    clientX: 0,
    clientY: 0,
    targetWidgets: [tab.id],
  });
  expect(dock.slidOut().get()).toBe("layers");
  renderer.emit({ type: "outside-press", id: box.id, clientX: 0, clientY: 0, targetWidgets: [] });
  expect(dock.slidOut().get()).toBeNull();
  expect(box.state.paint.visibility).toBe("hidden");

  // Keyboard: Enter opens and focuses it; Escape closes and returns focus.
  pressKey(renderer, tab.id, "Enter");
  expect(dock.slidOut().get()).toBe("layers");
  expect(renderer.commands.some((c) => c.type === "focus" && c.id === box.id)).toBe(true);
  keyboard.dispatch({
    kind: "down",
    key: "Escape",
    code: "Escape",
    keyCode: 0,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault: () => {},
    consume: () => {},
  });
  expect(dock.slidOut().get()).toBeNull();
  expect(renderer.commands.some((c) => c.type === "focus" && c.id === tab.id)).toBe(true);

  // Clicking the tab of an open, pinned-open slide-out toggles it shut.
  press(renderer, tab.id);
  press(renderer, tab.id);
  expect(dock.slidOut().get()).toBeNull();
});

test("hover shows a slide-out after a pause and hides it when the pointer leaves", () => {
  const { dock, renderer, scheduler } = mounted();
  dock.pin("layers");
  const tab = stripTab(dock, "Layers");
  const box = slideOut(dock, "Layers");
  renderer.emit(pointer(tab.id, "enter", 0, 0));
  expect(dock.slidOut().get()).toBeNull();
  scheduler.advance(300);
  expect(dock.slidOut().get()).toBe("layers");
  renderer.emit(pointer(tab.id, "leave", 0, 0));
  renderer.emit(pointer(box.id, "enter", 0, 0)); // crossing into the slide-out keeps it
  scheduler.advance(1000);
  expect(dock.slidOut().get()).toBe("layers");
  renderer.emit(pointer(box.id, "leave", 0, 0));
  scheduler.advance(400);
  expect(dock.slidOut().get()).toBeNull();

  // A press inside a hover-shown slide-out makes it stay.
  renderer.emit(pointer(tab.id, "enter", 0, 0));
  scheduler.advance(300);
  renderer.emit(pointer(box.id, "down", 0, 0));
  renderer.emit(pointer(box.id, "leave", 0, 0));
  scheduler.advance(1000);
  expect(dock.slidOut().get()).toBe("layers");
});

test("Enter on a hover-opened slide-out keeps it open and focuses it", () => {
  const { dock, renderer, scheduler } = mounted();
  dock.pin("layers");
  const tab = stripTab(dock, "Layers");
  const box = slideOut(dock, "Layers");
  renderer.emit(pointer(tab.id, "enter", 0, 0));
  scheduler.advance(300);
  expect(dock.slidOut().get()).toBe("layers");

  pressKey(renderer, tab.id, "Enter");
  expect(dock.slidOut().get()).toBe("layers");
  expect(renderer.commands.some((c) => c.type === "focus" && c.id === box.id)).toBe(true);

  // Pinned open: the pointer leaving no longer dismisses it.
  renderer.emit(pointer(tab.id, "leave", 0, 0));
  scheduler.advance(1000);
  expect(dock.slidOut().get()).toBe("layers");

  // A second Enter toggles the pinned-open slide-out shut.
  pressKey(renderer, tab.id, "Enter");
  expect(dock.slidOut().get()).toBeNull();
});

test("reopening a slide-out during its close animation brings it back on screen", () => {
  const { environment, dock, renderer, scheduler } = mounted({ reducedMotion: false });
  dock.pin("layers");
  const tab = stripTab(dock, "Layers");
  press(renderer, tab.id);
  scheduler.advance(16);
  const box = slideOut(dock, "Layers");
  expect(box.state.paint.transform?.translateX ?? 0).toBe(0);

  press(renderer, tab.id);
  expect(dock.slidOut().get()).toBeNull();
  expect(box.state.paint.transform?.translateX).toBeGreaterThan(0);

  press(renderer, tab.id);
  scheduler.advance(16);
  expect(dock.slidOut().get()).toBe("layers");
  expect(box.state.paint.visibility).toBe("visible");
  expect(box.state.paint.transform?.translateX ?? 0).toBe(0);
  expect(box.state.paint.transform?.translateY ?? 0).toBe(0);
  environment.dispose();
});

test("the slide-out's pushpin docks the panel where it was, content intact", () => {
  const { dock, renderer, layers, built } = mounted();
  const layersHost = layers.parent!;
  dock.pin("layers");
  press(renderer, stripTab(dock, "Layers").id);
  const [dockPin] = findAll(slideOut(dock, "Layers"), labelled("Dock"));
  press(renderer, dockPin!.id);
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
  expect(dock.slidOut().get()).toBeNull();
  expect(findAll(dock, (n) => n.state.semantics.role === "group")).toHaveLength(0);
  expect(layers.parent).toBe(layersHost);
  expect(layers.lifecycle).toBe("mounted");
  expect(layersHost.state.paint.visibility).toBe("visible");
  expect(built.layers).toBe(1);
  // Strips are hidden again once empty.
  expect(
    findAll(dock, (n) => n.state.semantics.role === "toolbar").every((n) => n.state.layout.hidden),
  ).toBe(true);
});

test("pinning to each edge anchors the slide-out there with its divider inside", () => {
  for (const side of ["left", "right", "top", "bottom"] as const) {
    const { dock } = mounted();
    dock.pin("props", side);
    const box = slideOut(dock, "Properties");
    const layout = box.state.layout;
    const px = (n: number) => ({ value: n, unit: "px" });
    expect(layout[side]).toEqual(px(0));
    const vertical = side === "left" || side === "right";
    expect(vertical ? layout.width : layout.height).toEqual(px(200));
    const [divider] = findAll(box, (n) => n.state.semantics.role === "separator");
    expect(divider!.state.semantics.orientation).toBe(vertical ? "vertical" : "horizontal");
    const dividerFirst = box.childNodes[0] === divider;
    expect(dividerFirst).toBe(side === "right" || side === "bottom");
    const strip = findAll(
      dock,
      (n) => n.state.semantics.label === `Auto-hidden panels, ${side} edge`,
    )[0]!;
    expect(strip.state.layout.hidden).not.toBe(true);
  }
});

test("a slide-out resizes from the keyboard and its size persists", () => {
  const values = store();
  const { dock, renderer } = mounted({ persistKey: "t.fly" });
  dock.pin("layers");
  press(renderer, stripTab(dock, "Layers").id);
  const box = slideOut(dock, "Layers");
  const [divider] = findAll(box, (n) => n.state.semantics.role === "separator");
  renderer.commandResults.push(rect(0, 0, 800, 600)); // the stage, measured for the clamp
  pressKey(renderer, divider!.id, "ArrowLeft"); // right-edge slide-out: left grows it
  expect(dock.value().autoHideSize.layers).toBe(208);
  expect(box.state.layout.width).toEqual({ value: 208, unit: "px" });
  const saved = JSON.parse(values.get("yore-dock.t.fly")!);
  expect(saved.autoHideSize).toEqual({ layers: 208 });
  expect(saved.autoHide.right).toEqual(["layers"]);

  const again = mounted({ persistKey: "t.fly" });
  expect(again.dock.value().autoHide.right).toEqual(["layers"]);
  expect(again.built.layers).toBe(0); // built on first slide-out, not at mount
  again.dock.show("layers");
  expect(again.built.layers).toBe(1);
  expect(again.dock.slidOut().get()).toBe("layers");
  expect(slideOut(again.dock, "Layers").state.layout.width).toEqual({ value: 208, unit: "px" });
});

test("pinning places the slide-out at least as large as the panel minimum", () => {
  const right = mounted({ minWidth: 240, minHeight: 220 });
  right.dock.pin("layers");
  expect(slideOut(right.dock, "Layers").state.layout.width).toEqual({ value: 240, unit: "px" });
  expect(right.dock.value().autoHideSize.layers).toBe(240);

  const top = mounted({ minWidth: 240, minHeight: 220 });
  top.dock.pin("layers", "top");
  expect(slideOut(top.dock, "Layers").state.layout.height).toEqual({ value: 220, unit: "px" });
  expect(top.dock.value().autoHideSize.layers).toBe(220);
});

test("an auto-hide resize honors the panel minimum on that edge", () => {
  const right = mounted({ minWidth: 150, minHeight: 120 });
  right.dock.pin("layers");
  press(right.renderer, stripTab(right.dock, "Layers").id);
  const rightBox = slideOut(right.dock, "Layers");
  const [rightDivider] = findAll(rightBox, (n) => n.state.semantics.role === "separator");
  expect(rightDivider!.state.semantics.valueMin).toBe(150);
  right.renderer.commandResults.push(rect(0, 0, 800, 600));
  pressKey(right.renderer, rightDivider!.id, "End");
  expect(right.dock.value().autoHideSize.layers).toBe(150);

  const top = mounted({ minWidth: 150, minHeight: 120 });
  top.dock.pin("layers", "top");
  press(top.renderer, stripTab(top.dock, "Layers").id);
  const topBox = slideOut(top.dock, "Layers");
  const [topDivider] = findAll(topBox, (n) => n.state.semantics.role === "separator");
  expect(topDivider!.state.semantics.valueMin).toBe(120);
  top.renderer.commandResults.push(rect(0, 0, 800, 600));
  pressKey(top.renderer, topDivider!.id, "Home");
  expect(top.dock.value().autoHideSize.layers).toBe(120);
});

test("closing an auto-hidden panel parks it; show docks it where it was", () => {
  const { dock, layers } = mounted();
  dock.pin("layers");
  dock.close("layers");
  expect(dock.isVisible("layers").get()).toBe(false);
  expect(findAll(dock, (n) => n.state.semantics.role === "group")).toHaveLength(0);
  expect(within(layers, dock)).toBe(true);
  dock.show("layers");
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
});

// ── Named modes ────────────────────────────────────────────────────────────

function runLayout(): DockLayoutValue {
  // The "run" arrangement: Layers auto-hidden, Properties on the left.
  return pinPanel(
    dockLayout(
      dockSplit("x", [dockTabs(["props"]), dockCenter(), dockTabs(["layers"])], [180, 1, 200]),
    ),
    "layers",
  );
}

function modal(persistKey?: string) {
  const env = recordingEnvironment();
  const props = new Box();
  const layers = new Box();
  const built = { props: 0, layers: 0 };
  const dock = new DockLayout({
    persistKey,
    defaultLayout: burstDefault(),
    modes: { run: runLayout() },
  })
    .panel({ id: "props", title: "Properties", content: () => (built.props++, props) })
    .panel({ id: "layers", title: "Layers", content: () => (built.layers++, layers) })
    .center(new Box());
  env.environment.mount(dock);
  return { ...env, dock, props, layers, built };
}

/** Every widget id in a render snapshot. */
function idsIn(snapshot: RenderSnapshot, into = new Set<WidgetId>()): Set<WidgetId> {
  into.add(snapshot.id);
  for (const child of snapshot.children) idsIn(child, into);
  return into;
}

test("setMode swaps arrangements and moves content without rebuilding it", () => {
  const { dock, renderer, props, layers, built } = modal();
  const propsHost = props.parent!;
  const layersHost = layers.parent!;
  expect(dock.mode().get()).toBe(DOCK_DEFAULT_MODE);

  dock.flush();
  const retained = new Set(findAll(dock, () => true).map((node) => node.id));
  const before = renderer.batches.length;
  dock.setMode("run");
  dock.flush();
  expect(dock.mode().get()).toBe("run");
  expect(shape(dock.value().root)).toEqual({ x: ["props", "C"] });
  expect(dock.value().autoHide.right).toEqual(["layers"]);
  expect(props.parent).toBe(propsHost);
  expect(layers.parent).toBe(layersHost);
  expect(within(layers, slideOut(dock, "Layers"))).toBe(true);
  expect(built).toEqual({ props: 1, layers: 1 });

  // The scroll-loss guard: every retained widget (it existed before the
  // switch) that moves lands in a parent attached in an EARLIER batch — never
  // in the batch that creates that parent, when the renderer would have to
  // carry live state (a scroll offset) into a detached element.
  const batches = renderer.batches.slice(before);
  const moved = new Set<WidgetId>();
  batches.forEach((batch, index) => {
    for (const patch of batch) {
      if (patch.type !== "children" || retained.has(patch.id)) continue;
      for (const child of patch.children) {
        if (!retained.has(child.id)) continue;
        moved.add(child.id);
        const created = batches.findIndex((earlier) =>
          earlier.some(
            (p) => p.type === "children" && p.children.some((c) => idsIn(c).has(patch.id)),
          ),
        );
        expect(created).toBeGreaterThanOrEqual(0);
        expect(created).toBeLessThan(index);
      }
    }
  });
  expect(moved.has(layersHost.id)).toBe(true); // into the new slide-out
  expect(moved.size).toBeGreaterThan(1); // and the Properties frame into a new split
  dock.setMode(DOCK_DEFAULT_MODE);
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
  expect(props.parent).toBe(propsHost);
  expect(layers.parent).toBe(layersHost);
  expect(built).toEqual({ props: 1, layers: 1 });
  expect(() => dock.setMode("nope")).toThrow();
});

test("each mode keeps and persists its own arrangement; reset is per mode", () => {
  const values = store();
  const { dock } = modal("t.modes");
  dock.close("props"); // default mode
  dock.setMode("run");
  expect(dock.isVisible("props").get()).toBe(true);
  dock.unpin("layers"); // run mode
  expect(JSON.parse(values.get("yore-dock.t.modes")!).hidden).toEqual(["props"]);
  expect(JSON.parse(values.get("yore-dock.t.modes#run")!).autoHide.right).toEqual([]);

  const again = modal("t.modes");
  expect(again.dock.value().hidden).toEqual(["props"]);
  again.dock.setMode("run");
  expect(shape(again.dock.value().root)).toEqual({ x: ["props", "C", "layers"] });
  again.dock.reset();
  expect(again.dock.value().autoHide.right).toEqual(["layers"]);
  again.dock.setMode(DOCK_DEFAULT_MODE);
  expect(again.dock.value().hidden).toEqual(["props"]); // untouched by run's reset
});

test("switching modes slides an open panel away first", () => {
  const { dock, renderer } = modal();
  dock.setMode("run");
  press(renderer, stripTab(dock, "Layers").id);
  expect(dock.slidOut().get()).toBe("layers");
  dock.setMode(DOCK_DEFAULT_MODE);
  expect(dock.slidOut().get()).toBeNull();
  expect(findAll(dock, (n) => n.state.semantics.role === "group")).toHaveLength(0);
});
