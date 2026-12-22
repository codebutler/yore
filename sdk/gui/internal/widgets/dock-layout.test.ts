import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import type {
  Rect,
  RenderResult,
  WidgetEvent,
  WidgetId,
} from "../../../platform/renderer/types.ts";
import type { RenderSnapshot } from "../../../platform/renderer/types.ts";
import { recordingEnvironment, recordingWindowHost } from "../../test-environment.ts";
import { memoryWidgetState } from "../host-services.ts";
import {
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  floatPanel,
  pinPanel,
  type DockLayoutValue,
  type DockTree,
} from "../dock-layout-model.ts";
import { computed, signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import {
  DOCK_DEFAULT_MODE,
  DockLayout,
  dockPanelMenuRows,
  type DockPanelAdoptRequest,
} from "./dock-layout.ts";
import { installWindowStack } from "../../../platform/window-stack.ts";
import { Window } from "./window.ts";
import type { DockFloatHost, DockFloatRequest } from "../dock-float-host.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { environmentOf } from "../../environment.ts";

/** What a test floats through: the float host's windows, without its say on
 *  whether it can float (the environment's slot answers that). */
type TestFloat = Pick<DockFloatHost, "open" | "close">;

/** Each test environment's float host, set by `useFloatHost` (none: it
 *  cannot float). */
const floatSlots = new WeakMap<UiEnvironment, { host: TestFloat | null }>();

/** Floats through `host` in the environment `dock` is mounted in, as the
 *  desktop's float host would. */
function useFloatHost(dock: DockLayout, host: TestFloat): void {
  const environment = environmentOf(dock);
  const slot = floatSlots.get(environment);
  if (!slot) throw new Error("useFloatHost: mount the dock in a hostEnvironment() first");
  slot.host = host;
  dock.floating();
}
import { DockPanelFrame } from "./dock-panel-frame.ts";
import { Sidebar } from "./sidebar.ts";
import { Tree } from "./tree.ts";
import { ToolPalette } from "./tool-palette.ts";
import { Text } from "./text.ts";
import { toolButtonMenuRow, Button } from "./button.ts";
import { Menu, menuOpening, sourceRows } from "../menu-tree.ts";
import { shellViewport } from "../../../platform/viewport.ts";
import { windowSystem } from "./window.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { makeDesignSurface } from "./design-surface.ts";
import { setWidgetDesignMode, Widget } from "./widget.ts";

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

/** The widget state the environments a test makes share (`store()` starts
 *  a fresh one), so a second layout reads what the first wrote. */
let values = new Map<string, string>();

function store() {
  values = new Map<string, string>();
  return values;
}

/** A recording environment whose widget state is the current `values`. */
function hostEnvironment(width = 320, reducedMotion = true) {
  const slot: { host: TestFloat | null } = { host: null };
  const dockFloat: DockFloatHost = {
    available: () => slot.host !== null,
    open: (request) =>
      requiredFixtureValue(
        slot.host,
        "sdk/gui/internal/widgets/dock-layout.test.ts requires slot.host",
      ).open(request),
    close: (win) => slot.host?.close(win),
  };
  const env = recordingEnvironment(width, reducedMotion, {
    host: {
      windows: recordingWindowHost().host,
      widgetState: memoryWidgetState(values),
      dockFloat,
    },
  });
  floatSlots.set(env.environment, slot);
  return env;
}

afterEach(() => {
  values = new Map<string, string>();
});

function storedDock(text: string) {
  const raw: unknown = JSON.parse(text);
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    !("autoHide" in raw) ||
    !raw.autoHide ||
    typeof raw.autoHide !== "object" ||
    Array.isArray(raw.autoHide) ||
    !("floating" in raw) ||
    !Array.isArray(raw.floating)
  )
    throw new Error("Persisted DockLayout fixture is malformed");
  const autoHide: Record<string, unknown> = Object.fromEntries(Object.entries(raw.autoHide));
  const floating: readonly unknown[] = raw.floating;
  return {
    hidden: "hidden" in raw ? raw.hidden : undefined,
    autoHideSize: "autoHideSize" in raw ? raw.autoHideSize : undefined,
    autoHide,
    floating,
  };
}

function fixture(options: { persistKey?: string; minWidth?: number; minHeight?: number } = {}) {
  const built = { props: 0, layers: 0 };
  const props = new Box();
  const layers = new Box();
  const tool = new Box();
  const center = new Box();
  // Content built on first showing: the layout asks, the handler answers.
  const dock = new DockLayout({ persistKey: options.persistKey, defaultLayout: burstDefault() });
  dock
    .onPanelNeeded((id) => {
      if (id === "props") built.props++;
      if (id === "layers") built.layers++;
      dock.panelContent(id, id === "props" ? props : layers);
    })
    .panel({ id: "props", title: "Properties" })
    .panel({
      id: "layers",
      title: "Layers",
      minWidth: options.minWidth,
      minHeight: options.minHeight,
      headerTools: [tool],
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
  return frame.childNodes[0];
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
  expect(within(props, propsFrame.body)).toBe(true);
  expect(within(layers, layersFrame.body)).toBe(true);
  expect(within(tool, band(layersFrame))).toBe(true);
  expect(within(center, dock)).toBe(true);
  expect(built).toEqual({ props: 1, layers: 1 });
});

test("a re-dock moves the retained content — it is never rebuilt", () => {
  const { dock, props, layers, tool, center, built } = fixture();
  const propsHost = props.parent;
  const layersHost = layers.parent;
  const untouched = frames(dock)[0];

  dock.onLayoutChange(() => {});
  const renderer = new RecordingRenderer();
  widgetKernel(dock).mount(renderer, "root");
  const layersBand = band(frames(dock)[1]);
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
  expect(built).toEqual({ props: 1, layers: 1 });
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
    widgetKernel(dock).mount(renderer, "root");
    const grip = band(frames(dock)[1]);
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
  widgetKernel(dock).mount(renderer, "root");
  const grip = band(frames(dock)[1]);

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
  widgetKernel(dock).mount(renderer, "root");
  renderer.emit(pointer(tool.id, "down", 780, 310));
  pushDragRects(renderer);
  renderer.emit(pointer(tool.id, "move", 20, 300));
  renderer.emit(pointer(tool.id, "up", 20, 300));
  expect(dock.value()).toBe(before);
});

test("activating a tab that was inactive when the frame was built shows its tools", () => {
  const tool = new Box();
  const dock = new DockLayout({
    defaultLayout: dockLayout(
      dockSplit("x", [dockCenter(), dockTabs(["props", "layers"], "props")], [1, 200]),
    ),
  })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .panel({
      id: "layers",
      title: "Layers",
      content: new Box(),
      headerTools: [tool],
    })
    .center(new Box());
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(dock).mount(renderer, "root");
  const frame = frames(dock)[0];
  expect(frame.activePanel()).toBe("props");
  expect(within(tool, frame)).toBe(false);

  dock.activatePanel("layers");
  expect(frames(dock)[0]).toBe(frame);
  expect(within(tool, frame)).toBe(true);
  mounted.dispose();
});

test("grouped panels keep an active titlebar above the body and tabs below it", () => {
  const tool = new Box();
  const frame = new DockPanelFrame(
    [
      { id: "props", title: "Properties", icon: "settings" },
      { id: "layers", title: "Layers", tools: [tool] },
    ],
    "props",
  );
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(frame).mount(renderer, "root");
  const header = band(frame);
  const strip = frame.childNodes[2];
  const tabs = strip.childNodes[0];
  expect(frame.childNodes[1]).toBe(frame.body);
  expect(widgetKernel(header).state.semantics.role).toBe("heading");
  expect(widgetKernel(header).state.semantics.label).toBe("Properties");
  expect(widgetKernel(tabs).state.semantics.role).toBe("tablist");

  renderer.emit(key(tabs.childNodes[1].id, "Enter"));
  expect(frame.activePanel()).toBe("layers");
  expect(widgetKernel(header).state.semantics.label).toBe("Layers");
  expect(within(tool, header)).toBe(true);

  const grips: { panel: string; fromTab: boolean }[] = [];
  frame.onGrip(({ panel, fromTab }) => grips.push({ panel, fromTab }));
  renderer.emit(pointer(header.id, "down", 10, 10));
  renderer.emit(pointer(header.id, "up", 10, 10));
  renderer.emit(pointer(tabs.childNodes[0].id, "down", 10, 290));
  renderer.emit(pointer(tabs.childNodes[0].id, "up", 10, 290));
  expect(grips).toEqual([
    { panel: "layers", fromTab: false },
    { panel: "layers", fromTab: false },
    { panel: "props", fromTab: true },
    { panel: "props", fromTab: true },
  ]);
  mounted.dispose();
});

test("tabbing two panels shows a tab strip; the inactive pane stays laid out", () => {
  const { dock, props, layers, tool } = fixture();
  const renderer = new RecordingRenderer();
  widgetKernel(dock).mount(renderer, "root");
  const grip = band(frames(dock)[1]);
  renderer.emit(pointer(grip.id, "down", 700, 310));
  pushDragRects(renderer);
  renderer.emit(pointer(grip.id, "move", 700, 150));
  renderer.emit(pointer(grip.id, "up", 700, 150));

  const [frame] = frames(dock);
  expect(frames(dock)).toHaveLength(1);
  expect(frame.activePanel()).toBe("layers");
  expect(within(props, frame.body) && within(layers, frame.body)).toBe(true);
  expect(
    widgetKernel(
      requiredFixtureValue(
        props.parent,
        "tabbing two panels shows a tab strip; the inactive pane stays laid out requires props.parent",
      ),
    ).state.paint.visibility,
  ).toBe("hidden");
  expect(
    widgetKernel(
      requiredFixtureValue(
        layers.parent,
        "tabbing two panels shows a tab strip; the inactive pane stays laid out requires layers.parent",
      ),
    ).state.paint.visibility,
  ).toBe("visible");
  expect(within(tool, frame)).toBe(true);

  dock.activatePanel("props");
  expect(frames(dock)[0]).toBe(frame); // adopted in place, not rebuilt
  expect(
    widgetKernel(
      requiredFixtureValue(
        props.parent,
        "tabbing two panels shows a tab strip; the inactive pane stays laid out requires props.parent",
      ),
    ).state.paint.visibility,
  ).toBe("visible");
  expect(
    widgetKernel(
      requiredFixtureValue(
        layers.parent,
        "tabbing two panels shows a tab strip; the inactive pane stays laid out requires layers.parent",
      ),
    ).state.paint.visibility,
  ).toBe("hidden");
  expect(within(tool, frame)).toBe(false);
  expect(tool.lifecycle).not.toBe("disposed");
});

test("activating an inactive tab shows the tools built with its content", () => {
  const tool = new Box();
  const dock = new DockLayout({
    defaultLayout: dockLayout(
      dockSplit("x", [dockCenter(), dockTabs(["props", "layers"])], [1, 200]),
    ),
  })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .panel({
      id: "layers",
      title: "Layers",
      content: new Box(),
      headerTools: [tool],
    })
    .center(new Box());
  const renderer = new RecordingRenderer();
  widgetKernel(dock).mount(renderer, "root");
  const frame = frames(dock)[0];
  expect(frame.activePanel()).toBe("props");
  expect(within(tool, frame)).toBe(false);
  const layersTab = findAll(
    dock,
    (node) =>
      widgetKernel(node).state.semantics.role === "tab" &&
      widgetKernel(node).state.semantics.label === "Layers",
  )[0];
  press(renderer, layersTab.id);
  expect(frames(dock)[0]).toBe(frame);
  expect(frame.activePanel()).toBe("layers");
  expect(within(tool, frame)).toBe(true);
  dock.activatePanel("props");
  expect(within(tool, frame)).toBe(false);
  dock.activatePanel("layers");
  expect(frames(dock)[0]).toBe(frame);
  expect(within(tool, frame)).toBe(true);
});

test("a center-first separator reports the fixed child's pixel size", () => {
  const { dock } = fixture();
  const values: number[] = [];
  const walk = (node: WidgetNode) => {
    if (
      widgetKernel(node).state.semantics.role === "separator" &&
      widgetKernel(node).state.semantics.valueNow != null
    ) {
      values.push(widgetKernel(node).state.semantics.valueNow);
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
      widgetKernel(node).state.semantics.role === "separator" &&
      widgetKernel(node).state.semantics.orientation === orientation
    ) {
      value = widgetKernel(node).state.semantics.valueNow ?? null;
    }
    node.childNodes.forEach(walk);
  };
  const readValue = (): number | null => value;
  walk(root);
  const found = readValue();
  if (found === null) throw new Error(`no ${orientation} separator`);
  return found;
}

function separatorId(root: WidgetNode, orientation: "vertical" | "horizontal"): WidgetId {
  let id: WidgetId | null = null;
  const walk = (node: WidgetNode) => {
    if (
      widgetKernel(node).state.semantics.role === "separator" &&
      widgetKernel(node).state.semantics.orientation === orientation
    ) {
      id = node.id;
    }
    node.childNodes.forEach(walk);
  };
  const readId = (): WidgetId | null => id;
  walk(root);
  const found = readId();
  if (!found) throw new Error(`no ${orientation} separator`);
  return found;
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
  widgetKernel(dock).mount(renderer, "root");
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
    .panel({ id: "props", title: "Properties", content: new Box() })
    .center(new Box());
  const renderer = new RecordingRenderer();
  widgetKernel(dock).mount(renderer, "root");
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
  // Reactive when read in a computed.
  const visible = computed(() => dock.isPanelVisible("layers"));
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
  expect(built).toEqual({ props: 1, layers: 1 });
});

test("a closed panel's content is not built until it is first shown", () => {
  const built = { output: 0 };
  const fallback = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["props"])], [1, 200]), [
    "output",
  ]);
  const dock = new DockLayout({ defaultLayout: fallback });
  dock
    .onPanelNeeded((id) => {
      built.output++;
      dock.panelContent(id, new Box());
    })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .panel({ id: "output", title: "Output" })
    .center(new Box());
  expect(built.output).toBe(0);
  dock.show("output");
  expect(built.output).toBe(1);
});

test("viewMenuItems lists panels with checkmarks, Layouts, then Reset Layout", () => {
  const { dock } = fixture();
  dock.close("layers");
  const items = dock.viewMenuItems();
  expect(items.map((item) => (item.isSeparator() ? "-" : item.getText()))).toEqual([
    "Properties",
    "Layers",
    "-",
    "Layouts",
    "Reset Layout",
  ]);
  expect(items.map((item) => item.isChecked())).toEqual([true, false, false, false, false]);
  items[1].click();
  expect(dock.isPanelVisible("layers")).toBe(true);
  dock.close("props");
  items[4].click();
  expect(dock.isPanelVisible("props")).toBe(true);
});

test("a dock panel is a View command that toggles it", () => {
  const env = recordingEnvironment();
  const parts = fixture();
  const { dock } = parts;
  dock.panel({ id: "history", title: "History", icon: "clock" });
  dock.panel({ id: "pinned", title: "Pinned", closable: false });
  const win = new Window({ frame: { name: "owner" } }).child(dock);
  env.environment.mount(win);
  const history = requiredFixtureValue(
    win.command("view.panel.history"),
    'a dock panel is a View command that toggles it requires win.command("view.panel.history")',
  );
  expect(history.getGroup()).toBe("View");
  expect(history.getLabel()).toBe("History");
  expect(history.getIcon()).toBe("clock");
  expect(history.isChecked()).toBe(dock.isPanelVisible("history"));
  dock.close("history");
  expect(history.isChecked()).toBe(false);
  dock.show("history");
  expect(history.isChecked()).toBe(true);
  history.run();
  expect(dock.isPanelVisible("history")).toBe(false);
  expect(history.isChecked()).toBe(false);
  history.run();
  expect(dock.isPanelVisible("history")).toBe(true);
  expect(win.command("view.panel.props")?.isChecked()).toBe(true);
  // A panel without a close button is no command.
  expect(win.command("view.panel.pinned")).toBeNull();
  const reset = requiredFixtureValue(
    win.command("view.reset-layout"),
    'a dock panel is a View command that toggles it requires win.command("view.reset-layout")',
  );
  expect(reset.getLabel()).toBe("Reset Layout");
  expect(reset.getGroup()).toBe("View");
  dock.close("props");
  reset.run();
  expect(dock.isPanelVisible("props")).toBe(true);
  // The View menu is the commands' rows.
  expect(dock.viewMenuItems().map((item) => (item.isSeparator() ? "-" : item.getText()))).toEqual([
    "Properties",
    "Layers",
    "History",
    "-",
    "Layouts",
    "Reset Layout",
  ]);
  expect(win.command("view.layouts")?.getLabel()).toBe("Layouts");
  expect(win.command("view.save-layout")?.getLabel()).toBe("Save Layout…");
  // A panel declared once the layout is in its window is a command too, and
  // a title change follows.
  dock.panel({ id: "output", title: "Output" });
  expect(win.command("view.panel.output")?.getLabel()).toBe("Output");
  dock.configurePanel({ id: "output", title: "Console", icon: "terminal" });
  expect(win.command("view.panel.output")?.getLabel()).toBe("Console");
  expect(win.command("view.panel.output")?.getIcon()).toBe("terminal");
  // A second layout in the same window skips the ids already there.
  const second = new DockLayout().panel({ id: "history", title: "Other History" });
  second.panel({ id: "notes", title: "Notes" });
  win.child(second);
  expect(win.command("view.panel.history")).toBe(history);
  expect(win.command("view.panel.notes")?.getLabel()).toBe("Notes");
  expect(win.command("view.reset-layout")).toBe(reset);
  expect(second.viewMenuItems().map((item) => item.getText())).toContain("Other History");
  // A layout that goes takes its commands with it.
  second.dispose();
  expect(win.command("view.panel.notes")).toBeNull();
  expect(win.command("view.panel.history")).toBe(history);
  dock.dispose();
  expect(win.command("view.panel.history")).toBeNull();
  expect(win.command("view.layouts")).toBeNull();
  expect(win.command("view.save-layout")).toBeNull();
  expect(win.command("view.reset-layout")).toBeNull();
});

test("a hot rebuild's new layout puts its own panel commands back", () => {
  const env = recordingEnvironment();
  const win = new Window({ frame: { name: "owner" } });
  env.environment.mount(win);
  // The dev loop's rebuild: the old generation goes, then the new view is built.
  const first = widgetKernel(win).beginContentGeneration();
  const a = fixture().dock;
  win.child(a);
  const old = requiredFixtureValue(
    win.command("view.panel.props"),
    'a hot rebuild\'s new layout puts its own panel commands back requires win.command("view.panel.props")',
  );
  first();
  expect(a.lifecycle).toBe("disposed");
  expect(win.command("view.panel.props")).toBeNull();
  widgetKernel(win).beginContentGeneration();
  const b = fixture().dock;
  win.child(b);
  const props = requiredFixtureValue(
    win.command("view.panel.props"),
    'a hot rebuild\'s new layout puts its own panel commands back requires win.command("view.panel.props")',
  );
  expect(props).not.toBe(old);
  expect(props.isChecked()).toBe(true);
  b.close("props");
  expect(props.isChecked()).toBe(false);
  expect(win.command("view.reset-layout")).not.toBeNull();
});

test("a layout a designer presents adds no commands to the designer's window", () => {
  const env = recordingEnvironment();
  const win = new Window({ frame: { name: "ide" } });
  env.environment.mount(win);
  // Hosted by a DesignSurface item (Wrench's form designer).
  const hosted = fixture().dock;
  const surface = makeDesignSurface();
  surface
    .bindSurfaceSize(signal({ width: 400, height: 300 }))
    .onItemNeeded((item) => surface.itemContent(item.id, hosted))
    .bindDesignItems(signal([{ id: "dock", x: 0, y: 0, width: 300, height: 200 }]));
  win.child(surface);
  expect(hosted.lifecycle).toBe("mounted");
  expect(hosted.viewMenuItems().length).toBeGreaterThan(0);
  expect(win.command("view.panel.props")).toBeNull();
  expect(win.command("view.reset-layout")).toBeNull();
  // Presented in design mode, then running: only the running one is the window's.
  const designed = fixture().dock;
  setWidgetDesignMode(designed, true);
  win.child(designed);
  expect(win.command("view.panel.props")).toBeNull();
  setWidgetDesignMode(designed, false);
  expect(win.command("view.panel.props")).not.toBeNull();
  setWidgetDesignMode(designed, true);
  expect(win.command("view.panel.props")).toBeNull();
  expect(win.command("view.reset-layout")).toBeNull();
});

test("a Panels▾ row is a check mark only while its panel is open", () => {
  const { dock } = fixture();
  const row = requiredFixtureValue(
    dock.viewMenuItems().find((item) => item.getText() === "Layers"),
    'a Panels▾ row is a check mark only while its panel is open requires dock.viewMenuItems().find((item) => item.getText() === "Layers")',
  );
  // A command row: no checkbox indicator, a check mark while open.
  expect(row.getIndicator()).toBeNull();
  expect(row.isChecked()).toBe(true);
  dock.close("layers");
  expect(row.isChecked()).toBe(false);
  dock.show("layers");
  expect(row.isChecked()).toBe(true);
  // Reset Layout is no toggle.
  const reset = requiredFixtureValue(
    dock.viewMenuItems().at(-1),
    "a Panels▾ row is a check mark only while its panel is open requires dock.viewMenuItems().at(-1)",
  );
  expect(reset.getText()).toBe("Reset Layout");
  expect(reset.getIndicator()).toBeNull();
  expect(reset.isChecked()).toBe(false);
});

test("the arrangement persists under yore-dock.<key> and survives a remount", () => {
  const values = store();
  const first = mounted({ persistKey: "t.dock" });
  expect(values.size).toBe(0); // nothing is written until the user changes something
  first.dock.close("props");
  expect(values.has("yore-dock.t.dock")).toBe(true);

  const second = mounted({ persistKey: "t.dock" });
  expect(shape(second.dock.value().root)).toEqual({ x: ["C", "layers"] });
  expect(second.dock.value().hidden).toEqual(["props"]);
  expect(second.built.props).toBe(0);
  second.dock.show("props");
  expect(shape(second.dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
});

test("changes made before the layout is shown apply on top of what it remembers", () => {
  const values = store();
  const first = mounted({ persistKey: "t.early" });
  first.dock.close("props");
  const second = fixture({ persistKey: "t.early" });
  second.dock.pin("layers"); // the app's own setup, before the layout is shown
  expect(second.built).toEqual({ props: 0, layers: 0 });
  hostEnvironment().environment.mount(second.dock);
  expect(second.dock.value().hidden).toEqual(["props"]);
  expect(second.dock.value().autoHide.right).toEqual(["layers"]);
  expect(second.built.props).toBe(0);
  expect(
    storedDock(
      requiredFixtureValue(
        values.get("yore-dock.t.early"),
        'changes made before the layout is shown apply on top of what it remembers requires values.get("yore-dock.t.early")',
      ),
    ).hidden,
  ).toEqual(["props"]);
  expect([...values.keys()]).toEqual(["yore-dock.t.early"]);
});

test("a layout with no store to remember in keeps its default and does not throw", async () => {
  const values = store();
  const bare = recordingEnvironment(320, true, { host: null });
  const { dock } = fixture({ persistKey: "t.none" });
  bare.environment.mount(dock);
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
  expect(() => dock.close("props")).not.toThrow();
  expect(dock.isPanelVisible("props")).toBe(false);
  expect(values.size).toBe(0);
  // Mounted on a bare renderer (no host at all) it renders the default too,
  // once mounted.
  const plain = fixture({ persistKey: "t.none" });
  widgetKernel(plain.dock).mount(new RecordingRenderer(), "root");
  await Promise.resolve();
  expect(plain.built.props).toBe(1);
});

test("a layout moved to another window writes where it is now", () => {
  store();
  const firstValues = values;
  const first = hostEnvironment();
  const secondValues = store();
  const second = hostEnvironment();
  const a = new Box();
  const b = new Box();
  first.environment.mount(a);
  second.environment.mount(b);
  const { dock } = fixture({ persistKey: "t.moved" });
  a.child(dock);
  b.child(dock);
  dock.close("props");
  expect(firstValues.size).toBe(0);
  expect(
    storedDock(
      requiredFixtureValue(
        secondValues.get("yore-dock.t.moved"),
        'a layout moved to another window writes where it is now requires secondValues.get("yore-dock.t.moved")',
      ),
    ).hidden,
  ).toEqual(["props"]);
});

test("a corrupt persisted blob falls back to the default at mount", () => {
  const values = store();
  values.set("yore-dock.t.bad", "{not json");
  const { dock } = mounted({ persistKey: "t.bad" });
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
  const { dock } = mounted({ persistKey: "t.old" });
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
});

test("fifty re-docks leave exactly the live shell mounted", () => {
  const { dock, props, layers } = fixture();
  const renderer = new RecordingRenderer();
  widgetKernel(dock).mount(renderer, "root");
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
    const frame = requiredFixtureValue(
      frames(dock).find((candidate) => within(layers, candidate)),
      "fifty re-docks leave exactly the live shell mounted requires frames(dock).find((candidate) => within(layers, candidate))",
    );
    // Dragging out of a tab strip measures the strip first.
    const header = frame.childNodes[0];
    const tabbed = frame.activePanel() === "layers" && within(props, frame);
    const grip = tabbed ? header.childNodes[0].childNodes[1] : header;
    if (tabbed) renderer.commandResults.push({ type: "none" }, rect(600, 0, 200, 24));
    renderer.emit(pointer(grip.id, "down", 700, 10));
    if (!tabbed) renderer.commandResults.length = 0;
    pushDragRects(renderer);
    const [x, y] = requiredFixtureValue(spots[i % spots.length], "drag fixture point");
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

const labelled = (label: string) => (node: WidgetNode) =>
  widgetKernel(node).state.semantics.label === label;

/** The auto-hide strip tab for a panel title. */
function stripTab(dock: DockLayout, title: string): WidgetNode {
  const tab = findAll(
    dock,
    (node) =>
      widgetKernel(node).state.semantics.role === "button" &&
      widgetKernel(node).state.semantics.label === title,
  ).at(0);
  if (!tab) throw new Error(`no strip tab ${title}`);
  return tab;
}

/** The slide-out container of an auto-hidden panel (a labelled group). */
function slideOut(dock: DockLayout, title: string): WidgetNode {
  const box = findAll(
    dock,
    (node) =>
      widgetKernel(node).state.semantics.role === "group" &&
      widgetKernel(node).state.semantics.label === title,
  ).at(0);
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
  const env = hostEnvironment(320, options.reducedMotion ?? true);
  const parts = fixture(options);
  env.environment.mount(parts.dock);
  return { ...env, ...parts };
}

test("the header pushpin auto-hides a panel; its content moves into a slide-out", () => {
  const { dock, renderer, layers, tool, built } = mounted();
  const layersHost = requiredFixtureValue(
    layers.parent,
    "the header pushpin auto-hides a panel; its content moves into a slide-out requires layers.parent",
  );
  const [pin] = findAll(frames(dock)[1], labelled("Auto Hide"));
  press(renderer, pin.id);

  expect(shape(dock.value().root)).toEqual({ x: ["C", "props"] });
  expect(dock.value().autoHide.right).toEqual(["layers"]);
  expect(dock.isPanelVisible("layers")).toBe(true); // auto-hidden is still open
  const box = slideOut(dock, "Layers");
  expect(within(layers, box)).toBe(true);
  expect(layers.parent).toBe(layersHost); // the same host moved, never rebuilt
  expect(within(tool, box)).toBe(true);
  expect(built).toEqual({ props: 1, layers: 1 });
  // Closed: laid out but invisible and inert — never display-less, so scroll
  // offsets and half-typed fields survive.
  expect(widgetKernel(box).state.paint.visibility).toBe("hidden");
  expect(widgetKernel(box).state.layout.hidden).not.toBe(true);
  expect(stripTab(dock, "Layers")).toBeDefined();
});

test("a strip tab slides the panel out; outside press and Escape slide it back", () => {
  const { dock, renderer, keyboard } = mounted();
  dock.pin("layers");
  const tab = stripTab(dock, "Layers");
  const box = slideOut(dock, "Layers");

  press(renderer, tab.id);
  expect(dock.slidOut()).toBe("layers");
  expect(widgetKernel(box).state.paint.visibility).toBe("visible");
  expect(widgetKernel(tab).state.semantics.selected).toBe(true);

  // A press on its own tab is not an outside press.
  renderer.emit({
    type: "outside-press",
    id: box.id,
    clientX: 0,
    clientY: 0,
    targetWidgets: [tab.id],
  });
  expect(dock.slidOut()).toBe("layers");
  renderer.emit({ type: "outside-press", id: box.id, clientX: 0, clientY: 0, targetWidgets: [] });
  expect(dock.slidOut()).toBeNull();
  expect(widgetKernel(box).state.paint.visibility).toBe("hidden");

  // Keyboard: Enter opens and focuses it; Escape closes and returns focus.
  pressKey(renderer, tab.id, "Enter");
  expect(dock.slidOut()).toBe("layers");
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
  expect(dock.slidOut()).toBeNull();
  expect(renderer.commands.some((c) => c.type === "focus" && c.id === tab.id)).toBe(true);

  // Clicking the tab of an open, pinned-open slide-out toggles it shut.
  press(renderer, tab.id);
  press(renderer, tab.id);
  expect(dock.slidOut()).toBeNull();
});

test("hover shows a slide-out after a pause and hides it when the pointer leaves", () => {
  const { dock, renderer, scheduler } = mounted();
  dock.pin("layers");
  const tab = stripTab(dock, "Layers");
  const box = slideOut(dock, "Layers");
  renderer.emit(pointer(tab.id, "enter", 0, 0));
  expect(dock.slidOut()).toBeNull();
  scheduler.advance(300);
  expect(dock.slidOut()).toBe("layers");
  renderer.emit(pointer(tab.id, "leave", 0, 0));
  renderer.emit(pointer(box.id, "enter", 0, 0)); // crossing into the slide-out keeps it
  scheduler.advance(1000);
  expect(dock.slidOut()).toBe("layers");
  renderer.emit(pointer(box.id, "leave", 0, 0));
  scheduler.advance(400);
  expect(dock.slidOut()).toBeNull();

  // A press inside a hover-shown slide-out makes it stay.
  renderer.emit(pointer(tab.id, "enter", 0, 0));
  scheduler.advance(300);
  renderer.emit(pointer(box.id, "down", 0, 0));
  renderer.emit(pointer(box.id, "leave", 0, 0));
  scheduler.advance(1000);
  expect(dock.slidOut()).toBe("layers");
});

test("Enter on a hover-opened slide-out keeps it open and focuses it", () => {
  const { dock, renderer, scheduler } = mounted();
  dock.pin("layers");
  const tab = stripTab(dock, "Layers");
  const box = slideOut(dock, "Layers");
  renderer.emit(pointer(tab.id, "enter", 0, 0));
  scheduler.advance(300);
  expect(dock.slidOut()).toBe("layers");

  pressKey(renderer, tab.id, "Enter");
  expect(dock.slidOut()).toBe("layers");
  expect(renderer.commands.some((c) => c.type === "focus" && c.id === box.id)).toBe(true);

  // Pinned open: the pointer leaving no longer dismisses it.
  renderer.emit(pointer(tab.id, "leave", 0, 0));
  scheduler.advance(1000);
  expect(dock.slidOut()).toBe("layers");

  // A second Enter toggles the pinned-open slide-out shut.
  pressKey(renderer, tab.id, "Enter");
  expect(dock.slidOut()).toBeNull();
});

test("reopening a slide-out during its close animation brings it back on screen", () => {
  const { environment, dock, renderer, scheduler } = mounted({ reducedMotion: false });
  dock.pin("layers");
  const tab = stripTab(dock, "Layers");
  press(renderer, tab.id);
  scheduler.advance(16);
  const box = slideOut(dock, "Layers");
  expect(widgetKernel(box).state.paint.transform?.translateX ?? 0).toBe(0);

  press(renderer, tab.id);
  expect(dock.slidOut()).toBeNull();
  expect(widgetKernel(box).state.paint.transform?.translateX).toBeGreaterThan(0);

  press(renderer, tab.id);
  scheduler.advance(16);
  expect(dock.slidOut()).toBe("layers");
  expect(widgetKernel(box).state.paint.visibility).toBe("visible");
  expect(widgetKernel(box).state.paint.transform?.translateX ?? 0).toBe(0);
  expect(widgetKernel(box).state.paint.transform?.translateY ?? 0).toBe(0);
  environment.dispose();
});

test("the slide-out's pushpin docks the panel where it was, content intact", () => {
  const { dock, renderer, layers, built } = mounted();
  const layersHost = requiredFixtureValue(
    layers.parent,
    "the slide-out's pushpin docks the panel where it was, content intact requires layers.parent",
  );
  dock.pin("layers");
  press(renderer, stripTab(dock, "Layers").id);
  const [dockPin] = findAll(slideOut(dock, "Layers"), labelled("Dock"));
  press(renderer, dockPin.id);
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
  expect(dock.slidOut()).toBeNull();
  expect(findAll(dock, (n) => widgetKernel(n).state.semantics.role === "group")).toHaveLength(0);
  expect(layers.parent).toBe(layersHost);
  expect(layers.lifecycle).toBe("mounted");
  expect(widgetKernel(layersHost).state.paint.visibility).toBe("visible");
  expect(built.layers).toBe(1);
  // Strips are hidden again once empty.
  expect(
    findAll(dock, (n) => widgetKernel(n).state.semantics.role === "toolbar").every(
      (n) => widgetKernel(n).state.layout.hidden,
    ),
  ).toBe(true);
});

test("pinning to each edge anchors the slide-out there with its divider inside", () => {
  for (const side of ["left", "right", "top", "bottom"] as const) {
    const { dock } = mounted();
    dock.pin("props", side);
    const box = slideOut(dock, "Properties");
    const layout = widgetKernel(box).state.layout;
    const px = (n: number) => ({ value: n, unit: "px" });
    expect(layout[side]).toEqual(px(0));
    const vertical = side === "left" || side === "right";
    expect(vertical ? layout.width : layout.height).toEqual(px(200));
    const [divider] = findAll(box, (n) => widgetKernel(n).state.semantics.role === "separator");
    expect(widgetKernel(divider).state.semantics.orientation).toBe(
      vertical ? "vertical" : "horizontal",
    );
    const dividerFirst = box.childNodes[0] === divider;
    expect(dividerFirst).toBe(side === "right" || side === "bottom");
    const strip = findAll(
      dock,
      (n) => widgetKernel(n).state.semantics.label === `Auto-hidden panels, ${side} edge`,
    )[0];
    expect(widgetKernel(strip).state.layout.hidden).not.toBe(true);
  }
});

test("a slide-out resizes from the keyboard and its size persists", () => {
  const values = store();
  const { dock, renderer } = mounted({ persistKey: "t.fly" });
  dock.pin("layers");
  press(renderer, stripTab(dock, "Layers").id);
  const box = slideOut(dock, "Layers");
  const [divider] = findAll(box, (n) => widgetKernel(n).state.semantics.role === "separator");
  renderer.commandResults.push(rect(0, 0, 800, 600)); // the stage, measured for the clamp
  pressKey(renderer, divider.id, "ArrowLeft"); // right-edge slide-out: left grows it
  expect(dock.value().autoHideSize.layers).toBe(208);
  expect(widgetKernel(box).state.layout.width).toEqual({ value: 208, unit: "px" });
  const saved = storedDock(
    requiredFixtureValue(
      values.get("yore-dock.t.fly"),
      'a slide-out resizes from the keyboard and its size persists requires values.get("yore-dock.t.fly")',
    ),
  );
  expect(saved.autoHideSize).toEqual({ layers: 208 });
  expect(saved.autoHide.right).toEqual(["layers"]);

  const again = mounted({ persistKey: "t.fly" });
  expect(again.dock.value().autoHide.right).toEqual(["layers"]);
  expect(again.built.layers).toBe(0); // built on first slide-out, not at mount
  again.dock.show("layers");
  expect(again.built.layers).toBe(1);
  expect(again.dock.slidOut()).toBe("layers");
  expect(widgetKernel(slideOut(again.dock, "Layers")).state.layout.width).toEqual({
    value: 208,
    unit: "px",
  });
});

test("pinning places the slide-out at least as large as the panel minimum", () => {
  const right = mounted({ minWidth: 240, minHeight: 220 });
  right.dock.pin("layers");
  expect(widgetKernel(slideOut(right.dock, "Layers")).state.layout.width).toEqual({
    value: 240,
    unit: "px",
  });
  expect(right.dock.value().autoHideSize.layers).toBe(240);

  const top = mounted({ minWidth: 240, minHeight: 220 });
  top.dock.pin("layers", "top");
  expect(widgetKernel(slideOut(top.dock, "Layers")).state.layout.height).toEqual({
    value: 220,
    unit: "px",
  });
  expect(top.dock.value().autoHideSize.layers).toBe(220);
});

test("an auto-hide resize honors the panel minimum on that edge", () => {
  const right = mounted({ minWidth: 150, minHeight: 120 });
  right.dock.pin("layers");
  press(right.renderer, stripTab(right.dock, "Layers").id);
  const rightBox = slideOut(right.dock, "Layers");
  const [rightDivider] = findAll(
    rightBox,
    (n) => widgetKernel(n).state.semantics.role === "separator",
  );
  expect(widgetKernel(rightDivider).state.semantics.valueMin).toBe(150);
  right.renderer.commandResults.push(rect(0, 0, 800, 600));
  pressKey(right.renderer, rightDivider.id, "End");
  expect(right.dock.value().autoHideSize.layers).toBe(150);

  const top = mounted({ minWidth: 150, minHeight: 120 });
  top.dock.pin("layers", "top");
  press(top.renderer, stripTab(top.dock, "Layers").id);
  const topBox = slideOut(top.dock, "Layers");
  const [topDivider] = findAll(topBox, (n) => widgetKernel(n).state.semantics.role === "separator");
  expect(widgetKernel(topDivider).state.semantics.valueMin).toBe(120);
  top.renderer.commandResults.push(rect(0, 0, 800, 600));
  pressKey(top.renderer, topDivider.id, "Home");
  expect(top.dock.value().autoHideSize.layers).toBe(120);
});

test("closing an auto-hidden panel parks it; show docks it where it was", () => {
  const { dock, layers } = mounted();
  dock.pin("layers");
  dock.close("layers");
  expect(dock.isPanelVisible("layers")).toBe(false);
  expect(findAll(dock, (n) => widgetKernel(n).state.semantics.role === "group")).toHaveLength(0);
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
  const env = hostEnvironment();
  const props = new Box();
  const layers = new Box();
  const built = { props: 0, layers: 0 };
  const dock = new DockLayout({
    persistKey,
    defaultLayout: burstDefault(),
    modes: { run: runLayout() },
  });
  dock
    .onPanelNeeded((id) => {
      if (id === "props") built.props++;
      if (id === "layers") built.layers++;
      dock.panelContent(id, id === "props" ? props : layers);
    })
    .panel({ id: "props", title: "Properties" })
    .panel({ id: "layers", title: "Layers" })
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
  const propsHost = requiredFixtureValue(
    props.parent,
    "setMode swaps arrangements and moves content without rebuilding it requires props.parent",
  );
  const layersHost = requiredFixtureValue(
    layers.parent,
    "setMode swaps arrangements and moves content without rebuilding it requires layers.parent",
  );
  expect(dock.getMode()).toBe(DOCK_DEFAULT_MODE);

  dock.flush();
  const retained = new Set(findAll(dock, () => true).map((node) => node.id));
  const before = renderer.batches.length;
  dock.mode("run");
  dock.flush();
  expect(dock.getMode()).toBe("run");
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
  dock.mode(DOCK_DEFAULT_MODE);
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
  expect(props.parent).toBe(propsHost);
  expect(layers.parent).toBe(layersHost);
  expect(built).toEqual({ props: 1, layers: 1 });
  expect(() => dock.mode("nope")).toThrow();
});

test("each mode keeps and persists its own arrangement; reset is per mode", () => {
  const values = store();
  const { dock } = modal("t.modes");
  dock.close("props"); // default mode
  dock.mode("run");
  expect(dock.isPanelVisible("props")).toBe(true);
  dock.unpin("layers"); // run mode
  expect(
    storedDock(
      requiredFixtureValue(
        values.get("yore-dock.t.modes"),
        'each mode keeps and persists its own arrangement; reset is per mode requires values.get("yore-dock.t.modes")',
      ),
    ).hidden,
  ).toEqual(["props"]);
  expect(
    storedDock(
      requiredFixtureValue(
        values.get("yore-dock.t.modes#run"),
        'each mode keeps and persists its own arrangement; reset is per mode requires values.get("yore-dock.t.modes#run")',
      ),
    ).autoHide.right,
  ).toEqual([]);

  const again = modal("t.modes");
  expect(again.dock.value().hidden).toEqual(["props"]);
  again.dock.mode("run");
  expect(shape(again.dock.value().root)).toEqual({ x: ["props", "C", "layers"] });
  again.dock.reset();
  expect(again.dock.value().autoHide.right).toEqual(["layers"]);
  again.dock.mode(DOCK_DEFAULT_MODE);
  expect(again.dock.value().hidden).toEqual(["props"]); // untouched by run's reset
});

test("switching modes slides an open panel away first", () => {
  const { dock, renderer } = modal();
  dock.mode("run");
  press(renderer, stripTab(dock, "Layers").id);
  expect(dock.slidOut()).toBe("layers");
  dock.mode(DOCK_DEFAULT_MODE);
  expect(dock.slidOut()).toBeNull();
  expect(findAll(dock, (n) => widgetKernel(n).state.semantics.role === "group")).toHaveLength(0);
});

// ── Floating tool windows (D2) ──────────────────────────────────────────────

/** A float host over the recording environment: mounts real Windows, records
 *  every request and close. */
function floatHost(env: ReturnType<typeof recordingEnvironment>) {
  const requests: DockFloatRequest[] = [];
  const windows: Window[] = [];
  const closed: Window[] = [];
  const host: TestFloat = {
    open(request) {
      requests.push(request);
      const win = new Window({ frame: { name: `float-${String(requests.length)}` } });
      env.environment.mount(win);
      windows.push(win);
      return Promise.resolve(win);
    },
    close(win) {
      closed.push(win);
    },
  };
  return { host, requests, windows, closed };
}

function floating(options: { persistKey?: string } = {}) {
  const env = hostEnvironment();
  const parts = fixture(options);
  const owner = new Window({ frame: { name: "owner" } }).child(parts.dock);
  env.environment.mount(owner);
  const floats = floatHost(env);
  useFloatHost(parts.dock, floats.host);
  return { ...env, ...parts, owner, ...floats };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const floatRect = { x: 900, y: 120, width: 220, height: 320 };

test("float moves the live content into a tool window owned by the layout's window", async () => {
  const { dock, owner, requests, windows, layers, tool, built } = floating();
  const layersHost = requiredFixtureValue(
    layers.parent,
    "float moves the live content into a tool window owned by the layout's window requires layers.parent",
  );
  dock.float("layers", floatRect);
  // The window opens first; the panel leaves the tree only once it is up.
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
  await settle();

  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    owner,
    panel: "layers",
    title: "Layers",
    rect: floatRect,
    focus: true,
  });
  expect(dock.value().floating).toEqual([{ panel: "layers", ...floatRect }]);
  expect(shape(dock.value().root)).toEqual({ x: ["C", "props"] });
  const [win] = windows;
  expect(within(layers, win)).toBe(true);
  expect(layers.parent).toBe(layersHost); // moved, never rebuilt
  expect(within(tool, win)).toBe(true);
  expect(layers.lifecycle).toBe("mounted");
  expect(built).toEqual({ props: 1, layers: 1 });
  expect(dock.isPanelVisible("layers")).toBe(true);
  expect(dock.isFloating("layers")).toBe(true);
  expect(dock.viewMenuItems()[1].getText()).toBe("Layers");
  expect(dock.viewMenuItems()[1].isChecked()).toBe(true);
});

test("a second float is not cancelled by the first panel leaving the tree", async () => {
  const { dock, closed } = floating();
  const propsRect = { x: 40, y: 40, width: 200, height: 180 };
  dock.float("layers", floatRect);
  dock.float("props", propsRect);
  await settle();
  expect(dock.value().floating).toEqual([
    { panel: "layers", ...floatRect },
    { panel: "props", ...propsRect },
  ]);
  expect(closed).toEqual([]);
});

test("the tool window's close button docks the panel where it floated from", async () => {
  const { dock, requests, windows, closed, layers, tool } = floating();
  dock.float("layers", floatRect);
  await settle();
  requests[0].onClose();

  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
  expect(dock.value().floating).toEqual([]);
  expect(closed).toEqual([windows[0]]);
  expect(within(layers, dock) && within(tool, dock)).toBe(true);
  expect(within(layers, windows[0])).toBe(false);
});

test("moving or resizing the tool window is recorded in the layout value", async () => {
  const { dock, renderer, windows } = floating();
  dock.float("props", floatRect);
  await settle();
  const frame = { left: 40, top: 60, width: 300, height: 200 };
  renderer.emit({
    type: "window-frame",
    id: windowSystem(windows[0]).frameId(),
    event: { type: "geometry-settled", frame },
  });
  expect(dock.value().floating).toEqual([
    { panel: "props", x: 40, y: 60, width: 300, height: 200 },
  ]);
});

test("dragging a tool window's titlebar onto a guide docks it there; Escape cancels", async () => {
  for (const cancel of [false, true]) {
    const { dock, renderer, windows, closed, keyboard } = floating();
    dock.float("layers", floatRect);
    await settle();
    const id = windowSystem(windows[0]).frameId();
    // The float's tree: the guide surface mounts after it once the drag starts.
    const tree = requiredFixtureValue(
      renderer.mounts.at(-1),
      "dragging a tool window's titlebar onto a guide docks it there; Escape cancels requires renderer.mounts.at(-1)",
    );
    const frame = { left: 900, top: 120, width: 220, height: 320 };
    renderer.commandResults.push(
      rect(0, 0, 800, 600), // the DockLayout
      rect(0, 0, 600, 600), // the center well
      rect(600, 0, 200, 600), // props
    );
    renderer.emit(
      {
        type: "window-frame",
        id,
        event: { type: "drag-start", gesture: { pointer: { x: 910, y: 130 }, frame } },
      },
      tree,
    );
    renderer.emit(
      {
        type: "window-frame",
        id,
        event: { type: "drag-move", gesture: { frame, delta: { x: -890, y: 170 }, scale: 1 } }, // (20, 300)
      },
      tree,
    );
    if (cancel)
      keyboard.dispatch({
        kind: "down",
        key: "Escape",
        code: "Escape",
        keyCode: 27,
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
    renderer.emit(
      { type: "window-frame", id, event: { type: "drag-end", gesture: { frame } } },
      tree,
    );
    if (cancel) {
      expect(dock.value().floating.map((entry) => entry.panel)).toEqual(["layers"]);
      expect(closed).toEqual([]);
    } else {
      expect(shape(dock.value().root)).toEqual({ x: ["layers", "C", "props"] });
      expect(dock.value().floating).toEqual([]);
      expect(closed).toEqual([windows[0]]);
    }
  }
});

test("a dock drag released outside the layout floats the panel at the pointer", async () => {
  const { dock, renderer, requests } = floating();
  const grip = band(frames(dock)[1]);
  // The drag opens the guide surface; keep addressing the owner's tree.
  const tree = renderer.mounts[0];
  renderer.emit(pointer(grip.id, "down", 700, 310), tree);
  pushDragRects(renderer);
  renderer.emit(pointer(grip.id, "move", 900, 310), tree);
  renderer.emit(pointer(grip.id, "up", 1000, 200), tree);
  await settle();
  expect(requests).toHaveLength(1);
  // The group's size, placed so the pointer sits on the new titlebar.
  expect(requests[0].rect).toEqual({ x: 970, y: 192, width: 200, height: 316 });
  expect(dock.value().floating.map((entry) => entry.panel)).toEqual(["layers"]);
});

test("floats persist and reopen after a remount; Reset docks them again", async () => {
  const values = store();
  const first = floating({ persistKey: "float-test" });
  first.dock.float("layers", floatRect);
  await settle();
  expect(values.get("yore-dock.float-test")).toContain('"floating":[{"panel":"layers"');

  const second = floating({ persistKey: "float-test" });
  await settle();
  expect(second.requests.map((request) => request.rect)).toEqual([floatRect]);
  expect(second.requests[0].focus).toBe(false);
  expect(within(second.layers, second.windows[0])).toBe(true);
  second.dock.reset();
  expect(second.dock.value().floating).toEqual([]);
  expect(second.closed).toEqual([second.windows[0]]);
  expect(within(second.layers, second.dock)).toBe(true);
});

test("closing the owner's layout closes its tool windows", async () => {
  const { dock, windows, closed } = floating();
  dock.float("props", floatRect);
  await settle();
  dock.dispose();
  expect(closed).toEqual([windows[0]]);
});

test("switching to a floating arrangement does not park live content", () => {
  const env = hostEnvironment();
  const layers = new Box();
  const dock = new DockLayout({
    defaultLayout: burstDefault(),
    modes: { run: floatPanel(burstDefault(), "layers", floatRect) },
  })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .panel({ id: "layers", title: "Layers", content: layers })
    .center(new Box());
  env.environment.mount(new Window({ frame: { name: "hold-owner" } }).child(dock));
  const host = requiredFixtureValue(
    layers.parent,
    "switching to a floating arrangement does not park live content requires layers.parent",
  );
  dock.mode("run");
  expect(dock.value().floating.map((entry) => entry.panel)).toEqual(["layers"]);
  expect(host.parent).not.toBeNull();
  const parent = requiredFixtureValue(
    host.parent,
    "switching to a floating arrangement does not park live content requires host.parent",
  );
  if (!(parent instanceof Widget)) throw new Error("floating arrangement requires a Widget parent");
  expect(parent.isHidden()).toBe(false);
  expect(
    widgetKernel(
      requiredFixtureValue(
        host.parent,
        "switching to a floating arrangement does not park live content requires host.parent",
      ),
    ).state.paint.visibility,
  ).toBe("hidden");
});

test("floating a closed panel opens it in a tool window", async () => {
  const { dock, closed } = floating();
  dock.close("layers");
  expect(dock.value().hidden).toEqual(["layers"]);
  dock.float("layers", floatRect);
  await settle();
  expect(dock.value().floating).toEqual([{ panel: "layers", ...floatRect }]);
  expect(dock.value().hidden).toEqual([]);
  expect(closed).toEqual([]);
});

test("reset while a float window is still opening does not float the panel", async () => {
  const { dock } = floating();
  let resolveOpen: (win: Window) => void = () => {};
  const closed: Window[] = [];
  useFloatHost(dock, {
    open: () =>
      new Promise((resolve) => {
        resolveOpen = resolve;
      }),
    close(win) {
      closed.push(win);
    },
  });
  dock.float("layers", floatRect);
  dock.reset();
  const win = new Window({ frame: { name: "late-reset" } });
  resolveOpen(win);
  await settle();
  expect(dock.value().floating).toEqual([]);
  expect(shape(dock.value().root)).toEqual({ x: ["C", { y: ["props", "layers"] }] });
  expect(closed).toEqual([win]);
});

test("a mode switch while a float window is still opening does not float into the new mode", async () => {
  const env = hostEnvironment();
  const dock = new DockLayout({
    defaultLayout: burstDefault(),
    modes: { run: runLayout() },
  })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .panel({ id: "layers", title: "Layers", content: new Box() })
    .center(new Box());
  const owner = new Window({ frame: { name: "mode-owner" } }).child(dock);
  env.environment.mount(owner);
  let resolveOpen: (win: Window) => void = () => {};
  const closed: Window[] = [];
  useFloatHost(dock, {
    open: () =>
      new Promise((resolve) => {
        resolveOpen = resolve;
      }),
    close(win) {
      closed.push(win);
    },
  });
  dock.float("props", floatRect);
  dock.mode("run");
  const win = new Window({ frame: { name: "late-mode" } });
  resolveOpen(win);
  await settle();
  expect(dock.getMode()).toBe("run");
  expect(dock.value().floating).toEqual([]);
  expect(dock.value().autoHide.right).toEqual(["layers"]);
  expect(closed).toEqual([win]);
});

test("a pin while a float window is still opening is not undone", async () => {
  const { dock, layers } = floating();
  let resolveOpen: (win: Window) => void = () => {};
  const closed: Window[] = [];
  useFloatHost(dock, {
    open: () =>
      new Promise((resolve) => {
        resolveOpen = resolve;
      }),
    close(win) {
      closed.push(win);
    },
  });
  dock.float("layers", floatRect);
  dock.pin("layers");
  expect(dock.value().autoHide.right).toEqual(["layers"]);
  const win = new Window({ frame: { name: "late-pin" } });
  resolveOpen(win);
  await settle();
  expect(dock.value().floating).toEqual([]);
  expect(dock.value().autoHide.right).toEqual(["layers"]);
  expect(closed).toEqual([win]);
  expect(within(layers, dock)).toBe(true);
  expect(within(layers, win)).toBe(false);
});

test("a close while a float window is still opening is not undone", async () => {
  const { dock, layers } = floating();
  let resolveOpen: (win: Window) => void = () => {};
  const closed: Window[] = [];
  useFloatHost(dock, {
    open: () =>
      new Promise((resolve) => {
        resolveOpen = resolve;
      }),
    close(win) {
      closed.push(win);
    },
  });
  dock.float("layers", floatRect);
  expect(dock.value().floating).toEqual([]);
  dock.close("layers");
  const win = new Window({ frame: { name: "late-float" } });
  resolveOpen(win);
  await settle();
  expect(dock.value().floating).toEqual([]);
  expect(dock.value().hidden).toEqual(["layers"]);
  expect(closed).toEqual([win]);
  expect(within(layers, dock)).toBe(true);
  expect(within(layers, win)).toBe(false);
});

test("owner close drops the tool window without docking the panel", async () => {
  const values = store();
  const { dock, requests, windows, closed } = floating({ persistKey: "owner-close" });
  dock.float("layers", floatRect);
  await settle();
  const floatingValue = dock.value();
  requests[0].onOwnerClose?.();
  expect(dock.value()).toBe(floatingValue);
  expect(dock.value().floating).toEqual([{ panel: "layers", ...floatRect }]);
  expect(closed).toEqual([windows[0]]);
  requests[0].onClose();
  expect(dock.value()).toBe(floatingValue);
  expect(
    storedDock(
      requiredFixtureValue(
        values.get("yore-dock.owner-close"),
        'owner close drops the tool window without docking the panel requires values.get("yore-dock.owner-close")',
      ),
    ).floating,
  ).toEqual([{ panel: "layers", ...floatRect }]);
});

test("a restored float outside the viewport is clamped and the correction is saved", async () => {
  const values = store();
  const offscreen = { x: 4000, y: 3000, width: 220, height: 320 };
  const first = floating({ persistKey: "clamp-float" });
  first.dock.float("layers", offscreen);
  await settle();
  const stop = shellViewport.install({
    read: () => ({ width: 800, height: 600 }),
    scrollY: () => 0,
    subscribe: () => () => {},
  });
  try {
    const second = floating({ persistKey: "clamp-float" });
    await settle();
    expect(second.requests[0].rect).toEqual({ x: 768, y: 568, width: 220, height: 320 });
    expect(
      storedDock(
        requiredFixtureValue(
          values.get("yore-dock.clamp-float"),
          'a restored float outside the viewport is clamped and the correction is saved requires values.get("yore-dock.clamp-float")',
        ),
      ).floating[0],
    ).toMatchObject({
      x: 768,
      y: 568,
      width: 220,
      height: 320,
    });
  } finally {
    stop();
  }
});

test("the header menu offers Float only while its environment's float host can float", () => {
  const env = hostEnvironment();
  const { dock } = fixture();
  env.environment.mount(new Window({ frame: { name: "menu-owner" } }).child(dock));
  dock.floating();
  // The float host says it cannot float yet.
  expect(dockPanelMenuRows(dock, "props").map((item) => item.label)).toEqual([
    "Auto Hide",
    "Close",
  ]);
  useFloatHost(dock, { open: () => new Promise(() => {}), close: () => {} });
  expect(dockPanelMenuRows(dock, "props").map((item) => item.label)).toEqual([
    "Float",
    "Auto Hide",
    "Close",
  ]);
});

test("a layout in an environment with no float host, or detached, never floats", () => {
  const detached = fixture().dock.floating();
  expect(dockPanelMenuRows(detached, "props").map((item) => item.label)).toEqual([
    "Auto Hide",
    "Close",
  ]);
  const env = recordingEnvironment();
  const { dock } = fixture();
  env.environment.mount(new Window({ frame: { name: "no-float" } }).child(dock));
  dock.floating().float("layers", floatRect);
  expect(dock.value().floating).toEqual([]);
  expect(dockPanelMenuRows(dock, "props").map((item) => item.label)).toEqual([
    "Auto Hide",
    "Close",
  ]);
});

test("a panel's own menu rows lead its header menu, above the standard ones", () => {
  const view = signal("icons");
  const dock = new DockLayout({ defaultLayout: burstDefault() })
    .panel({
      id: "props",
      title: "Properties",
      content: new Box(),
      menu: new Menu().replaceItems([
        new Menu("Icons").indicator("radio").bindChecked(computed(() => view.get() === "icons")),
        new Menu("List").indicator("radio").bindChecked(computed(() => view.get() === "list")),
      ]),
    })
    .panel({ id: "layers", title: "Layers", content: new Box() })
    .center(new Box());
  const rows = (panel: string) =>
    dockPanelMenuRows(dock, panel).map((item) => (item.separator ? "—" : item.label));
  expect(rows("props")).toEqual(["Icons", "List", "—", "Auto Hide", "Close"]);
  expect(rows("layers")).toEqual(["Auto Hide", "Close"]);
  // The marks follow the panel's state.
  view.set("list");
  expect(dockPanelMenuRows(dock, "props").map((item) => item.current)).toEqual([
    undefined,
    true,
    undefined,
    undefined,
    undefined,
  ]);
});

test("only a panel with its own rows gets a ⋯, and it holds only those rows", async () => {
  const dock = new DockLayout({ defaultLayout: burstDefault() })
    .panel({
      id: "props",
      title: "Properties",
      content: new Box(),
      menu: new Menu().add(new Menu("Icons").indicator("radio").checked(true)),
    })
    .panel({ id: "layers", title: "Layers", content: new Box() })
    .center(new Box());
  widgetKernel(dock).mount(new RecordingRenderer(), "root");
  const buttons = findAll(dock, labelled("Panel Menu"));
  const shown = buttons.filter((button) => widgetKernel(button).state.layout.hidden !== true);
  expect(shown).toHaveLength(1);
  const more = shown[0] as Button;
  expect(
    within(
      more,
      requiredFixtureValue(
        frames(dock).find((f) => f.activePanel() === "props"),
        'only a panel with its own rows gets a ⋯, and it holds only those rows requires frames(dock).find((f) => f.activePanel() === "props")',
      ),
    ),
  ).toBe(true);
  expect(widgetKernel(more).state.semantics.hasPopup).toBe("menu");
  // The ellipsis says "menu": no corner caret.
  expect(widgetKernel(more).state.paint.menuCaret).toBe("none");
  const rows = await sourceRows(
    requiredFixtureValue(
      toolButtonMenuRow(more).items,
      "only a panel with its own rows gets a ⋯, and it holds only those rows requires toolButtonMenuRow(more).items",
    ),
  );
  expect(rows.map((row) => row.label)).toEqual(["Icons"]);
});

test("a tab strip shows the ⋯ only while a panel with rows is active", () => {
  const dock = new DockLayout({
    defaultLayout: dockLayout(
      dockSplit("x", [dockCenter(), dockTabs(["props", "layers"])], [1, 200]),
    ),
  })
    .panel({
      id: "props",
      title: "Properties",
      content: new Box(),
      menu: new Menu().add(new Menu("Icons")),
    })
    .panel({ id: "layers", title: "Layers", content: new Box() })
    .center(new Box());
  widgetKernel(dock).mount(new RecordingRenderer(), "root");
  const more = () => findAll(dock, labelled("Panel Menu"))[0];
  expect(widgetKernel(more()).state.layout.hidden).not.toBe(true);
  dock.activatePanel("layers");
  expect(widgetKernel(more()).state.layout.hidden).toBe(true);
  dock.activatePanel("props");
  expect(widgetKernel(more()).state.layout.hidden).not.toBe(true);
});

test("panel content sits in a thin-scrollbar scope that travels with it", async () => {
  const { dock, layers, windows } = floating();
  const host = requiredFixtureValue(
    layers.parent,
    "panel content sits in a thin-scrollbar scope that travels with it requires layers.parent",
  );
  expect(widgetKernel(host).state.paint.scrollbars).toBe("thin");
  dock.float("layers", floatRect);
  await settle();
  expect(within(layers, windows[0])).toBe(true);
  expect(layers.parent).toBe(host);
  expect(widgetKernel(host).state.paint.scrollbars).toBe("thin");
});

test("a kept tab strip keeps following its active tab across renders", () => {
  const dock = new DockLayout({
    defaultLayout: dockLayout(
      dockSplit("x", [dockCenter(), dockTabs(["props", "layers"])], [1, 200]),
    ),
  })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .panel({ id: "layers", title: "Layers", content: new Box() })
    .center(new Box());
  widgetKernel(dock).mount(new RecordingRenderer(), "root");
  const tab = (label: string) =>
    findAll(
      dock,
      (node) =>
        widgetKernel(node).state.semantics.role === "tab" &&
        widgetKernel(node).state.semantics.label === label,
    )[0];
  const frame = frames(dock)[0];
  // Each command is a render; the frame is kept (adopted), never rebuilt.
  for (const [active, other] of [
    ["layers", "props"],
    ["props", "layers"],
    ["layers", "props"],
  ] as const) {
    dock.activatePanel(active);
    expect(frames(dock)[0]).toBe(frame);
    expect(
      widgetKernel(tab(active === "props" ? "Properties" : "Layers")).state.semantics.selected,
    ).toBe(true);
    expect(
      widgetKernel(tab(other === "props" ? "Properties" : "Layers")).state.semantics.selected,
    ).toBe(false);
  }
});

test("lazily built content keeps reacting after a float and a re-dock", async () => {
  // The content's own reactive state is created inside the onPanelNeeded handler,
  // which the layout calls during a render. It must outlive that render.
  const count = signal(0);
  let label: Box | null = null;
  const env = hostEnvironment();
  const dock = new DockLayout({ defaultLayout: burstDefault() });
  dock
    .onPanelNeeded((id) => {
      label = new Box();
      label.bindText(computed(() => `steps ${String(count.get())}`));
      dock.panelContent(id, label);
    })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .panel({ id: "layers", title: "Layers" })
    .center(new Box());
  const owner = new Window({ frame: { name: "owner" } }).child(dock);
  env.environment.mount(owner);
  useFloatHost(dock, floatHost(env).host);
  count.set(1);
  expect(
    widgetKernel(
      requiredFixtureValue(
        label,
        "lazily built content keeps reacting after a float and a re-dock requires label",
      ),
    ).state.content.text,
  ).toBe("steps 1");
  dock.float("layers", floatRect);
  await settle();
  count.set(2);
  expect(
    widgetKernel(
      requiredFixtureValue(
        label,
        "lazily built content keeps reacting after a float and a re-dock requires label",
      ),
    ).state.content.text,
  ).toBe("steps 2");
  dock.dock("layers");
  await settle();
  count.set(3);
  expect(
    widgetKernel(
      requiredFixtureValue(
        label,
        "lazily built content keeps reacting after a float and a re-dock requires label",
      ),
    ).state.content.text,
  ).toBe("steps 3");
  dock.reset();
  dock.show("layers");
  count.set(4);
  expect(
    widgetKernel(
      requiredFixtureValue(
        label,
        "lazily built content keeps reacting after a float and a re-dock requires label",
      ),
    ).state.content.text,
  ).toBe("steps 4");
});

test("a panel showing before onPanelNeeded is given is asked after the turn", async () => {
  const layers = new Box();
  const asked: string[] = [];
  const dock = new DockLayout({ defaultLayout: burstDefault() })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .panel({ id: "layers", title: "Layers" })
    .onPanelNeeded((id) => {
      asked.push(id);
      dock.panelContent(id, layers);
    })
    .center(new Box());
  expect(asked).toEqual([]);
  await Promise.resolve();
  expect(asked).toEqual(["layers"]);
  expect(within(layers, dock)).toBe(true);
});

test("a float closes through the host that opened it, even once floating is off", async () => {
  const { dock, windows, closed } = floating();
  dock.float("layers", floatRect);
  await settle();
  expect(windows).toHaveLength(1);
  // Floating is turned off (no float host now), then the layout goes.
  dock.floating(false);
  dock.dispose();
  expect(closed).toEqual([windows[0]]);
});

test("D5 named layouts: save, switch (retaining live content), delete, and persist", () => {
  const values = store();
  const first = mounted({ persistKey: "d5.dock" });
  expect(first.dock.savedLayouts()).toEqual([]);
  expect(first.dock.activeLayout()).toBeNull();

  // Save default as "Full", then close Layers and save as "Compact".
  first.dock.saveLayout("Full");
  expect(first.dock.activeLayout()).toBe("Full");
  first.dock.close("layers");
  expect(first.dock.activeLayout()).toBeNull(); // modified clears active mark
  first.dock.saveLayout("  Compact  ");
  expect(first.dock.savedLayouts()).toEqual(["Full", "Compact"]);
  expect(first.dock.activeLayout()).toBe("Compact");
  expect(values.has("yore-dock.d5.dock:layouts")).toBe(true);

  // Blank names are ignored.
  first.dock.saveLayout("   ");
  expect(first.dock.savedLayouts()).toEqual(["Full", "Compact"]);

  // Switch back to "Full": Layers reopens with the exact same live widget.
  first.dock.applyLayout("Full");
  expect(first.dock.isPanelVisible("layers")).toBe(true);
  expect(first.dock.activeLayout()).toBe("Full");
  expect(within(first.layers, first.dock)).toBe(true);

  // Unknown layout name is a safe no-op.
  first.dock.applyLayout("Nonexistent");
  expect(first.dock.activeLayout()).toBe("Full");

  // A second mount sharing storage sees the saved layouts and applies them.
  const second = mounted({ persistKey: "d5.dock" });
  expect(second.dock.savedLayouts()).toEqual(["Full", "Compact"]);
  second.dock.applyLayout("Compact");
  expect(second.dock.isPanelVisible("layers")).toBe(false);
  expect(second.dock.activeLayout()).toBe("Compact");

  // Deleting in one layout removes it from storage so the other sees it gone.
  second.dock.deleteLayout("Compact");
  expect(second.dock.savedLayouts()).toEqual(["Full"]);
  expect(second.dock.activeLayout()).toBeNull();
  expect(first.dock.savedLayouts()).toEqual(["Full"]);

  // Deleting the last layout cleans up the storage key.
  second.dock.deleteLayout("Full");
  expect(values.has("yore-dock.d5.dock:layouts")).toBe(false);
});

test("D5 Layouts submenu lists saved layouts, Save Layout… prompt, and Delete Layout", async () => {
  const values = store();
  const prompted: { message: string; title?: string; defaultValue?: string }[] = [];
  let nextAnswer: string | null = "Minimal";
  const env = recordingEnvironment(320, true, {
    host: {
      windows: {
        ...recordingWindowHost().host,
        prompt: (_win, request) => {
          prompted.push(request);
          return Promise.resolve(nextAnswer);
        },
      },
      widgetState: memoryWidgetState(values),
    },
  });
  const { dock } = fixture({ persistKey: "d5-menu.dock" });
  const win = new Window({ frame: { name: "owner" } }).child(dock);
  env.environment.mount(win);

  const openLayouts = () => {
    const menu = dock.layoutsMenu();
    menuOpening(menu);
    return menu.items();
  };

  // Initially only "Save Layout…" (no Delete Layout when empty).
  expect(openLayouts().map((item) => (item.isSeparator() ? "-" : item.getText()))).toEqual([
    "Save Layout…",
  ]);

  // Clicking "Save Layout…" prompts and saves the current arrangement.
  dock.close("layers");
  const saveItem = openLayouts()[0];
  saveItem.click();
  await settle();
  expect(prompted).toEqual([
    { message: "Layout name:", title: "Save Layout", okLabel: "Save", defaultValue: "" },
  ]);
  expect(dock.savedLayouts()).toEqual(["Minimal"]);
  expect(dock.activeLayout()).toBe("Minimal");

  // Opening Layouts now lists "Minimal" (checked radio), separator, Save Layout…, Delete Layout ▸.
  const rows = openLayouts();
  expect(rows.map((item) => (item.isSeparator() ? "-" : item.getText()))).toEqual([
    "Minimal",
    "-",
    "Save Layout…",
    "Delete Layout",
  ]);
  expect(rows[0].getIndicator()).toBe("radio");
  expect(rows[0].isChecked()).toBe(true);

  // Reset Layout restores Layers and clears the radio mark; clicking "Minimal" switches back.
  dock.reset();
  expect(dock.isPanelVisible("layers")).toBe(true);
  const afterReset = openLayouts();
  expect(afterReset[0].isChecked()).toBe(false);
  afterReset[0].click();
  expect(dock.isPanelVisible("layers")).toBe(false);
  expect(dock.activeLayout()).toBe("Minimal");

  // Delete Layout ▸ removes "Minimal".
  const deleteMenu = openLayouts()[3];
  expect(deleteMenu.items().map((item) => item.getText())).toEqual(["Minimal"]);
  deleteMenu.items()[0].click();
  expect(dock.savedLayouts()).toEqual([]);
  expect(openLayouts().map((item) => item.getText())).toEqual(["Save Layout…"]);

  // Cancelling the prompt saves nothing.
  nextAnswer = null;
  openLayouts()[0].click();
  await settle();
  expect(dock.savedLayouts()).toEqual([]);
});

/** Map-backed measure responder for multi-window drag tests (by WidgetId). */
function bindMeasureRects(renderer: RecordingRenderer, rects: Map<WidgetId, Rect>): void {
  const base = renderer.command.bind(renderer);
  const zero: Rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  renderer.command = (tree, command) => {
    if (command.type === "measure") {
      return { type: "rect", rect: rects.get(command.id) ?? zero };
    }
    return base(tree, command);
  };
}

test("D6 cross-window header drag transfers a unique panel live between two same-key windows", () => {
  const env = hostEnvironment();
  const count = signal(1);
  let liveInspector: Box | null = null;
  const inspectorTool = new Box();

  const dockA = new DockLayout({
    key: "app.dock",
    defaultLayout: dockLayout(dockSplit("x", [dockCenter(), dockTabs(["inspector"])], [1, 200])),
  });
  dockA
    .onPanelNeeded((id) => {
      if (id !== "inspector") return;
      liveInspector = new Box().bindText(computed(() => `count:${String(count.get())}`));
      dockA.panelContent(id, liveInspector);
    })
    .panel({ id: "inspector", title: "Inspector", headerTools: [inspectorTool] })
    .center(new Box());

  const dockB = new DockLayout({
    key: "app.dock",
    defaultLayout: dockLayout(dockSplit("x", [dockCenter(), dockTabs(["props"])], [1, 200])),
  })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .center(new Box());

  const adopted: DockPanelAdoptRequest[] = [];
  dockB.onPanelAdopt((req) => adopted.push(req));

  const winA = new Window({ frame: { name: "win-a" } }).child(dockA);
  const winB = new Window({ frame: { name: "win-b" } }).child(dockB);
  env.environment.mount(winA);
  env.environment.mount(winB);

  const frameA = String(windowSystem(winA).frameId());
  const frameB = String(windowSystem(winB).frameId());
  const uninstall = installWindowStack((x) =>
    x < 450 ? frameA : x >= 500 && x < 900 ? frameB : null,
  );

  try {
    const rects = new Map<WidgetId, Rect>([
      [dockA.id, { left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400 }],
      [dockB.id, { left: 500, top: 0, right: 900, bottom: 400, width: 400, height: 400 }],
      [
        frames(dockA)[0].id,
        { left: 200, top: 0, right: 400, bottom: 400, width: 200, height: 400 },
      ],
      [
        frames(dockB)[0].id,
        { left: 700, top: 0, right: 900, bottom: 400, width: 200, height: 400 },
      ],
    ]);
    bindMeasureRects(env.renderer, rects);

    const grip = band(frames(dockA)[0]);
    const treeA = env.renderer.mounts[0];
    // Lift from Window A, drag to Window B's left outer-edge guide (520, 200), drop.
    env.renderer.emit(pointer(grip.id, "down", 300, 12), treeA);
    env.renderer.emit(pointer(grip.id, "move", 520, 200), treeA);
    env.renderer.emit(pointer(grip.id, "up", 520, 200), treeA);

    expect(shape(dockA.value().root)).toBe("C");
    expect(dockA.getPanelNames()).toEqual([]);
    expect(winA.command("view.panel.inspector")).toBeNull();

    expect(shape(dockB.value().root)).toEqual({ x: ["inspector", "C", "props"] });
    expect(dockB.getPanelNames()).toEqual(["props", "inspector"]);
    expect(winB.command("view.panel.inspector")?.getLabel()).toBe("Inspector");
    expect(adopted).toEqual([{ panel: "inspector", from: winA, transferred: true }]);

    // The exact same live widget + tool moved into Window B.
    const moved = requiredFixtureValue(liveInspector, "expected liveInspector");
    expect(within(moved, dockB)).toBe(true);
    expect(within(inspectorTool, dockB)).toBe(true);

    // Disposing Window A leaves the transferred panel and its reactive scope alive in B.
    winA.dispose();
    expect(moved.lifecycle).toBe("mounted");
    count.set(42);
    expect(widgetKernel(moved).state.content.text).toBe("count:42");
  } finally {
    uninstall();
    if (winA.lifecycle !== "disposed") winA.dispose();
    winB.dispose();
  }
});

test("D6 cross-window header drag between two same-app windows closes source copy and docks target's own copy", () => {
  const env = hostEnvironment();
  const layersA = new Box();
  const layersB = new Box();

  const dockA = new DockLayout({ persistKey: "burst.dock", defaultLayout: burstDefault() })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .panel({ id: "layers", title: "Layers", content: layersA })
    .center(new Box());

  const dockB = new DockLayout({ persistKey: "burst.dock", defaultLayout: burstDefault() })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .panel({ id: "layers", title: "Layers", content: layersB })
    .center(new Box());

  const adopted: DockPanelAdoptRequest[] = [];
  dockB.onPanelAdopt((req) => adopted.push(req));

  const winA = new Window({ frame: { name: "burst-a" } }).child(dockA);
  const winB = new Window({ frame: { name: "burst-b" } }).child(dockB);
  env.environment.mount(winA);
  env.environment.mount(winB);
  dockB.close("layers");
  expect(dockB.isPanelVisible("layers")).toBe(false);

  const frameA = String(windowSystem(winA).frameId());
  const frameB = String(windowSystem(winB).frameId());
  const uninstall = installWindowStack((x) =>
    x < 450 ? frameA : x >= 500 && x < 900 ? frameB : null,
  );

  try {
    const rects = new Map<WidgetId, Rect>([
      [dockA.id, { left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400 }],
      [dockB.id, { left: 500, top: 0, right: 900, bottom: 400, width: 400, height: 400 }],
      [
        frames(dockA)[0].id,
        { left: 200, top: 0, right: 400, bottom: 200, width: 200, height: 200 },
      ],
      [
        frames(dockA)[1].id,
        { left: 200, top: 200, right: 400, bottom: 400, width: 200, height: 200 },
      ],
      [
        frames(dockB)[0].id,
        { left: 700, top: 0, right: 900, bottom: 400, width: 200, height: 400 },
      ],
    ]);
    bindMeasureRects(env.renderer, rects);

    const grip = band(frames(dockA)[1]); // layers in A
    const treeA = env.renderer.mounts[0];
    env.renderer.emit(pointer(grip.id, "down", 300, 210), treeA);
    env.renderer.emit(pointer(grip.id, "move", 520, 200), treeA); // B's left outer-edge guide
    env.renderer.emit(pointer(grip.id, "up", 520, 200), treeA);

    // Source closed its copy (keeping its own layersA parked for reopen); target docked its own layersB.
    expect(dockA.isPanelVisible("layers")).toBe(false);
    expect(within(layersA, dockA)).toBe(true);
    expect(shape(dockB.value().root)).toEqual({ x: ["layers", "C", "props"] });
    expect(within(layersB, dockB)).toBe(true);
    expect(adopted).toEqual([{ panel: "layers", from: winA, transferred: false }]);
  } finally {
    uninstall();
    winA.dispose();
    winB.dispose();
  }
});

test("D6 dragging a floating tool window over a same-key peer docks into that peer", async () => {
  const env = hostEnvironment();
  const { host, windows, closed } = floatHost(env);
  const inspector = new Box();

  const dockA = new DockLayout({
    key: "ide.dock",
    defaultLayout: dockLayout(dockSplit("x", [dockCenter(), dockTabs(["inspector"])], [1, 200])),
  })
    .panel({ id: "inspector", title: "Inspector", content: inspector })
    .center(new Box())
    .floating();

  const dockB = new DockLayout({
    key: "ide.dock",
    defaultLayout: dockLayout(dockSplit("x", [dockCenter(), dockTabs(["props"])], [1, 200])),
  })
    .panel({ id: "props", title: "Properties", content: new Box() })
    .center(new Box())
    .floating();

  const winA = new Window({ frame: { name: "ide-a" } }).child(dockA);
  const winB = new Window({ frame: { name: "ide-b" } }).child(dockB);
  env.environment.mount(winA);
  env.environment.mount(winB);
  useFloatHost(dockA, host);

  dockA.float("inspector", floatRect);
  await settle();
  expect(windows).toHaveLength(1);
  const floatWin = windows[0];
  const floatFrameId = String(windowSystem(floatWin).frameId());
  const frameA = String(windowSystem(winA).frameId());
  const frameB = String(windowSystem(winB).frameId());

  // The floating tool window sits on top of everything; excluding it reveals winB underneath.
  const uninstall = installWindowStack((x, _y, exclude) => {
    if (exclude !== floatFrameId) return floatFrameId;
    return x < 450 ? frameA : x >= 500 && x < 900 ? frameB : null;
  });

  try {
    const rects = new Map<WidgetId, Rect>([
      [dockA.id, { left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400 }],
      [dockB.id, { left: 500, top: 0, right: 900, bottom: 400, width: 400, height: 400 }],
      [
        frames(dockB)[0].id,
        { left: 700, top: 0, right: 900, bottom: 400, width: 200, height: 400 },
      ],
    ]);
    bindMeasureRects(env.renderer, rects);

    const floatTree = requiredFixtureValue(env.renderer.mounts.at(-1), "float window mount");
    const frame = { left: 100, top: 100, width: 220, height: 320 };
    env.renderer.emit(
      {
        type: "window-frame",
        id: windowSystem(floatWin).frameId(),
        event: { type: "drag-start", gesture: { pointer: { x: 110, y: 110 }, frame } },
      },
      floatTree,
    );
    env.renderer.emit(
      {
        type: "window-frame",
        id: windowSystem(floatWin).frameId(),
        event: {
          type: "drag-move",
          gesture: { frame, delta: { x: 410, y: 90 }, scale: 1 }, // (520, 200) -> B's left guide
        },
      },
      floatTree,
    );
    env.renderer.emit(
      {
        type: "window-frame",
        id: windowSystem(floatWin).frameId(),
        event: { type: "drag-end", gesture: { frame } },
      },
      floatTree,
    );

    expect(closed).toEqual([floatWin]);
    expect(dockA.value().floating).toEqual([]);
    expect(dockA.getPanelNames()).toEqual([]);
    expect(shape(dockB.value().root)).toEqual({ x: ["inspector", "C", "props"] });
    expect(within(inspector, dockB)).toBe(true);
  } finally {
    uninstall();
    winA.dispose();
    winB.dispose();
  }
});

test("D6 ignores peers with a different key and Escape cancels a cross-window drag", () => {
  const env = hostEnvironment();
  const dockA = new DockLayout({
    key: "burst.dock",
    defaultLayout: dockLayout(dockSplit("x", [dockCenter(), dockTabs(["layers"])], [1, 200])),
  })
    .panel({ id: "layers", title: "Layers", content: new Box() })
    .center(new Box());

  const dockOther = new DockLayout({
    key: "wrench.dock",
    defaultLayout: dockLayout(dockCenter()),
  }).center(new Box());

  const dockSame = new DockLayout({
    key: "burst.dock",
    defaultLayout: dockLayout(dockCenter()),
  }).center(new Box());

  const winA = new Window({ frame: { name: "a" } }).child(dockA);
  const winOther = new Window({ frame: { name: "other" } }).child(dockOther);
  const winSame = new Window({ frame: { name: "same" } }).child(dockSame);
  env.environment.mount(winA);
  env.environment.mount(winOther);
  env.environment.mount(winSame);

  const frameA = String(windowSystem(winA).frameId());
  const frameOther = String(windowSystem(winOther).frameId());
  const frameSame = String(windowSystem(winSame).frameId());
  const uninstall = installWindowStack((x) =>
    x < 400 ? frameA : x < 800 ? frameOther : x < 1200 ? frameSame : null,
  );

  try {
    const rects = new Map<WidgetId, Rect>([
      [dockA.id, { left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400 }],
      [dockOther.id, { left: 400, top: 0, right: 800, bottom: 400, width: 400, height: 400 }],
      [dockSame.id, { left: 800, top: 0, right: 1200, bottom: 400, width: 400, height: 400 }],
      [
        frames(dockA)[0].id,
        { left: 200, top: 0, right: 400, bottom: 400, width: 200, height: 400 },
      ],
    ]);
    bindMeasureRects(env.renderer, rects);

    const grip = band(frames(dockA)[0]);
    const treeA = env.renderer.mounts[0];

    // Drop on different-key window: refused (no transfer).
    env.renderer.emit(pointer(grip.id, "down", 300, 12), treeA);
    env.renderer.emit(pointer(grip.id, "move", 420, 200), treeA);
    env.renderer.emit(pointer(grip.id, "up", 420, 200), treeA);
    expect(dockA.getPanelNames()).toEqual(["layers"]);
    expect(dockOther.getPanelNames()).toEqual([]);

    // Drag over same-key window, then press Escape: cancelled.
    env.renderer.emit(pointer(grip.id, "down", 300, 12), treeA);
    env.renderer.emit(pointer(grip.id, "move", 820, 200), treeA);
    env.keyboard.dispatch({
      kind: "down",
      key: "Escape",
      code: "Escape",
      keyCode: 27,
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
    env.renderer.emit(pointer(grip.id, "up", 820, 200), treeA);
    expect(dockA.getPanelNames()).toEqual(["layers"]);
    expect(dockSame.getPanelNames()).toEqual([]);
  } finally {
    uninstall();
    winA.dispose();
    winOther.dispose();
    winSame.dispose();
  }
});

test("a phone shows the open panels as one screen, then the center, without changing the arrangement", () => {
  const saved = store();
  const env = hostEnvironment(800);
  const { dock, props, layers, center } = fixture({ persistKey: "compact.test" });
  const mounted = widgetKernel(dock).mount(env.renderer, "root", env.environment);
  try {
    expect(dock._isCompact()).toBe(false);
    expect(frames(dock).length).toBe(2);
    expect(dock._phoneSplit()).toBeNull();

    // Narrower than a phone: one frame of every open panel, the center beside
    // it as the next screen of a drill. Nothing is persisted.
    env.renderer.emit({ type: "resize", id: dock.id, width: 390, height: 844 });
    expect(dock._isCompact()).toBe(true);
    const split = requiredFixtureValue(dock._phoneSplit(), "phone split");
    expect(frames(dock).length).toBe(1);
    expect(within(props, dock)).toBe(true);
    expect(within(center, split.paneB)).toBe(true);
    expect(dock.getPhonePane()).toBe("panels");
    expect(split.paneA.isHidden()).toBe(false);
    expect(split.paneB.isHidden()).toBe(true);
    expect(dock.value().root.kind).toBe("split");
    expect(saved.size).toBe(0);

    // The forward bar goes to the center; its back bar names the panel.
    const bar = split.childNodes[0] as Box;
    const toggle = bar.childNodes[0] as Button;
    expect(bar.isHidden()).toBe(false);
    expect(toggle.getAriaLabel()).toBe("Next");
    toggle.activate();
    expect(dock.getPhonePane()).toBe("center");
    expect(split.paneA.isHidden()).toBe(true);
    expect(split.paneB.isHidden()).toBe(false);
    expect(toggle.getAriaLabel()).toBe("Properties");
    dock.backLabel("Tools");
    expect(toggle.getAriaLabel()).toBe("Tools");
    toggle.activate();
    expect(dock.getPhonePane()).toBe("panels");
    dock.centerLabel("Canvas");
    expect(toggle.getAriaLabel()).toBe("Canvas");

    // show() brings a panel to the front of the panels screen.
    dock.phonePane("center");
    dock.show("layers");
    expect(dock.getPhonePane()).toBe("panels");
    expect(requiredFixtureValue(frames(dock)[0], "phone frame").activePanel()).toBe("layers");
    expect(within(layers, dock)).toBe(true);

    // A panel configured after the phone screen was built shows its new header.
    dock.configurePanel({ id: "layers", title: "Stack" });
    const phoneFrame = requiredFixtureValue(frames(dock)[0], "phone frame");
    expect(phoneFrame.activePanel()).toBe("layers");
    expect(
      findAll(phoneFrame, (node) => node instanceof Text && node.getText() === "Stack").length,
    ).toBeGreaterThan(0);
    expect(within(layers, dock)).toBe(true);

    // Wide again: the desktop arrangement, content intact.
    env.renderer.emit({ type: "resize", id: dock.id, width: 800, height: 600 });
    expect(dock._isCompact()).toBe(false);
    expect(dock._phoneSplit()).toBeNull();
    expect(frames(dock).length).toBe(2);
    expect(within(props, dock)).toBe(true);
    expect(within(layers, dock)).toBe(true);
    expect(within(center, dock)).toBe(true);
    expect(saved.size).toBe(0);
  } finally {
    mounted.dispose();
    env.environment.dispose();
  }
});

test("on a phone, a pick in a panel's sidebar opens the center", () => {
  const env = hostEnvironment(800);
  const rail = new Sidebar([
    {
      items: [
        { id: "inbox", label: "Inbox" },
        { id: "sent", label: "Sent" },
      ],
    },
  ]).value("inbox");
  const dock = new DockLayout({
    defaultLayout: dockLayout(dockSplit("x", [dockTabs(["folders"]), dockCenter()], [160, 1])),
  })
    .panel({ id: "folders", title: "Folders", content: rail })
    .center(new Box());
  const mounted = widgetKernel(dock).mount(env.renderer, "root", env.environment);
  try {
    env.renderer.emit({ type: "resize", id: dock.id, width: 390, height: 844 });
    expect(dock.getPhonePane()).toBe("panels");
    // The row already picked counts: a phone opens what it shows.
    const inbox = findAll(rail, (node) => node instanceof Box && node.getText() === "Inbox");
    press(env.renderer, requiredFixtureValue(inbox[0], "inbox row").id);
    expect(rail.getValue()).toBe("inbox");
    expect(dock.getPhonePane()).toBe("center");
  } finally {
    mounted.dispose();
    env.environment.dispose();
  }
});

test("on a phone, a branch picked in a panel's tree opens in place; a leaf opens the center", () => {
  const env = hostEnvironment(800);
  const tree = new Tree()
    .nodes([{ id: "guide", label: "Guide", children: [{ id: "intro", label: "Intro" }] }])
    .expanded(["guide"]);
  const dock = new DockLayout({
    defaultLayout: dockLayout(dockSplit("x", [dockTabs(["contents"]), dockCenter()], [160, 1])),
  })
    .panel({ id: "contents", title: "Contents", content: tree })
    .center(new Box());
  const mounted = widgetKernel(dock).mount(env.renderer, "root", env.environment);
  try {
    env.renderer.emit({ type: "resize", id: dock.id, width: 390, height: 844 });
    const row = (label: string) =>
      requiredFixtureValue(
        tree.childNodes.find((node) => widgetKernel(node).state.semantics.label === label),
        `${label} row`,
      ).id;
    press(env.renderer, row("Guide"));
    expect(dock.getPhonePane()).toBe("panels");
    press(env.renderer, row("Intro"));
    expect(dock.getPhonePane()).toBe("center");
  } finally {
    mounted.dispose();
    env.environment.dispose();
  }
});

/** A dock with one panel holding `content` and an empty center, mounted at
 *  a phone's width, showing the panels. */
function phoneDock(content: Widget) {
  const env = hostEnvironment(800);
  const dock = new DockLayout({
    defaultLayout: dockLayout(dockSplit("x", [dockTabs(["side"]), dockCenter()], [160, 1])),
  })
    .panel({ id: "side", title: "Side", content })
    .center(new Box());
  const mounted = widgetKernel(dock).mount(env.renderer, "root", env.environment);
  env.renderer.emit({ type: "resize", id: dock.id, width: 390, height: 844 });
  expect(dock.getPhonePane()).toBe("panels");
  const labelled = (label: string) =>
    requiredFixtureValue(
      findAll(content, (node) => widgetKernel(node).state.semantics.label === label)[0],
      `${label} widget`,
    ).id;
  return {
    env,
    dock,
    labelled,
    dispose: () => {
      mounted.dispose();
      env.environment.dispose();
    },
  };
}

test("on a phone, a tool picked in a panel's palette goes to the work area; a toggle stays", () => {
  let picked = "";
  const palette = new ToolPalette()
    .groups([
      { items: [{ id: "pen", icon: "pencil", label: "Pen" }] },
      {
        items: [
          { kind: "toggle", id: "snap", icon: "grid-2x2", label: "Snap" },
          { kind: "action", id: "place", icon: "image", label: "Place image" },
        ],
      },
    ])
    .value("pen")
    .onPick((tool) => {
      picked = tool;
    });
  const { env, dock, labelled, dispose } = phoneDock(palette);
  try {
    press(env.renderer, labelled("Snap"));
    expect(dock.getPhonePane()).toBe("panels");
    // The tool already active counts too, and the app's own handler still runs.
    press(env.renderer, labelled("Pen"));
    expect(picked).toBe("pen");
    expect(dock.getPhonePane()).toBe("center");
    dock.phonePane("panels");
    press(env.renderer, labelled("Place image"));
    expect(dock.getPhonePane()).toBe("center");
  } finally {
    dispose();
  }
});

test("on a phone, a tree row whose check box is a setting stays; Space and its box too", () => {
  const checks: string[] = [];
  const tree = new Tree()
    .nodes([
      { id: "roads", label: "Roads", check: "on" },
      { id: "rivers", label: "Rivers", check: "off" },
    ])
    .onCheck((id, on) => checks.push(`${id}:${String(on)}`));
  const { env, dock, labelled, dispose } = phoneDock(tree);
  try {
    press(env.renderer, labelled("Rivers"));
    expect(tree.getValue()).toBe("rivers");
    pressKey(env.renderer, tree.id, " ");
    expect(checks).toEqual(["rivers:true"]);
    expect(dock.getPhonePane()).toBe("panels");
  } finally {
    dispose();
  }
});

test("on a phone, a tree whose rows open on activation opens on a double-click, not a click", () => {
  const opened: string[] = [];
  const tree = new Tree()
    .nodes([{ id: "form", label: "Form1" }])
    .onActivate((id) => opened.push(id));
  const { env, dock, labelled, dispose } = phoneDock(tree);
  try {
    press(env.renderer, labelled("Form1"));
    expect(dock.getPhonePane()).toBe("panels");
    pressKey(env.renderer, tree.id, "Enter");
    expect(opened).toEqual(["form"]);
    expect(dock.getPhonePane()).toBe("center");
  } finally {
    dispose();
  }
});
