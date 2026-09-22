import { afterEach, expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../widget-kernel.ts";
import type { Rect, RenderResult, WidgetEvent, WidgetId } from "../../platform/renderer/types.ts";
import { setPersistentValueStore } from "../../platform/renderer/persistent-storage.ts";
import {
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  type DockLayoutValue,
  type DockTree,
} from "../dock-layout-model.ts";
import { Box } from "./box.ts";
import { DockLayout } from "./dock-layout.ts";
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

function fixture(options: { persistKey?: string } = {}) {
  const built = { props: 0, layers: 0, tools: 0 };
  const props = new Box();
  const layers = new Box();
  const tool = new Box();
  const center = new Box();
  const dock = new DockLayout({ ...options, defaultLayout: burstDefault() })
    .panel({
      id: "props",
      title: "Properties",
      content: () => (built.props++, props),
    })
    .panel({
      id: "layers",
      title: "Layers",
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
  phase: "down" | "move" | "up" | "cancel",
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
