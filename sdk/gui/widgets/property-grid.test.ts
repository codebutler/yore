import { expect, test } from "bun:test";
import { signal } from "../reactive.ts";
import { RecordingRenderer, type WidgetNode } from "../widget-kernel.ts";
import { recordingEnvironment } from "../test-environment.ts";
import { Box } from "./box.ts";
import { ColorPicker } from "./color-picker.ts";
import { Input } from "./input.ts";
import { Select } from "./select.ts";
import { PropertyGrid, type PropertyEdit, type PropertySection } from "./property-grid.ts";

function labels(node: WidgetNode): string[] {
  const out: string[] = [];
  const walk = (widget: WidgetNode) => {
    const text = widget.state.content.text;
    if (typeof text === "string" && text) out.push(text);
    for (const child of widget.childNodes) walk(child);
  };
  walk(node);
  return out;
}

function editors(grid: PropertyGrid): WidgetNode[] {
  const out: WidgetNode[] = [];
  const walk = (widget: WidgetNode) => {
    if (widget instanceof Input || widget instanceof Select || widget instanceof ColorPicker) {
      out.push(widget);
    }
    for (const child of widget.childNodes) walk(child);
  };
  walk(grid);
  return out;
}

const fillSection = (): PropertySection => ({
  id: "fill",
  label: "Fill",
  specs: [
    {
      key: "fill.type",
      label: "Type",
      kind: "enum",
      options: [
        { value: "solid", label: "Solid" },
        { value: "linear", label: "Linear" },
      ],
    },
    { key: "fill.color", label: "Color", kind: "color" },
    { key: "fill.angle", label: "Angle", kind: "number", min: 0, step: 15 },
  ],
});

test("PropertyGrid renders a caption band, its rows, and the section's own content", () => {
  const content = new Box().text("align bar");
  const grid = new PropertyGrid()
    .sections([fillSection(), { id: "arrange", label: "Align", content: [content] }])
    .values({ "fill.type": "linear", "fill.color": "#ff0000", "fill.angle": 90 });

  expect(labels(grid)).toEqual(["Fill", "Type", "Linear", "Color", "Angle", "Align", "align bar"]);

  const [type, color, angle] = editors(grid);
  expect((type as Select).getValue()).toBe("linear");
  expect((color as ColorPicker).getValue()).toBe("#ff0000");
  expect((angle as Input).getValue()).toBe("90");
  expect((angle as Input).state.control).toMatchObject({ inputType: "number", min: 0, step: 15 });
  expect(grid.childNodes[grid.childNodes.length - 1]).toBe(content);
});

test("PropertyGrid distinguishes the band and item header variants", () => {
  const grid = new PropertyGrid().sections([
    { id: "fx", label: "Effects" },
    { id: "fx.0", label: "Drop Shadow", header: "item" },
  ]);

  const [band, item] = grid.childNodes;
  expect(band.state.paint.typography).toMatchObject({ uppercase: true });
  expect(band.state.paint.opacity).toBe(0.6);
  expect(item.state.paint.typography).toMatchObject({ weight: 700 });
  expect(item.state.paint.opacity).toBeUndefined();
  expect(labels(item)).toEqual(["Drop Shadow"]);
});

test("PropertyGrid header tools ride in the caption band", () => {
  const tools = new Box().text("+ Add");
  const grid = new PropertyGrid().sections([{ id: "fx", label: "Effects", tools: [tools] }]);

  expect(grid.childNodes[0].childNodes[1]).toBe(tools);
});

test("PropertyGrid previews every keystroke and commits the gesture once", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid().sections([fillSection()]).onEdit((edit) => edits.push(edit));
  const mounted = grid.mount(renderer, "root");
  const [type, , angle] = editors(grid);

  renderer.emit({ type: "input", id: angle.id, value: "45" });
  renderer.emit({ type: "change", id: angle.id, value: "45", checked: null });
  renderer.emit({ type: "change", id: type.id, value: "linear", checked: null });

  expect(edits).toEqual([
    { key: "fill.angle", value: 45, phase: "preview" },
    { key: "fill.angle", value: 45, phase: "commit" },
    { key: "fill.type", value: "linear", phase: "commit" },
  ]);
  mounted.dispose();
});

test("PropertyGrid forwards the color row's preview, commit and cancel phases", async () => {
  const { environment, renderer } = recordingEnvironment();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .sections([fillSection()])
    .values({ "fill.color": "#ff0000" })
    .onEdit((edit) => edits.push(edit));
  environment.mount(grid);
  const color = editors(grid)[1] as ColorPicker;
  expect(color.getValue()).toBe("#ff0000");

  renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 160, bottom: 180, width: 160, height: 180 },
  });
  await color.open({ left: 0, top: 0, right: 44, bottom: 22 });
  environment.services.keyboard.dispatch(keyDown("ArrowRight"));
  environment.services.keyboard.dispatch(keyDown("Escape"));

  expect(edits).toEqual([
    { key: "fill.color", value: "#000000", phase: "preview" },
    { key: "fill.color", value: "#ff0000", phase: "cancel" },
  ]);
  expect(color.getValue()).toBe("#ff0000");
});

function keyDown(key: string) {
  return {
    kind: "down" as const,
    key,
    code: key,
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
  };
}

test("PropertyGrid updates a values-only push in place, without rebuilding rows", () => {
  const values = signal<Record<string, string | number>>({ "fill.angle": 10 });
  const grid = new PropertyGrid().sections([fillSection()]).bindValues(values);
  const before = editors(grid);

  values.set({ "fill.angle": 25, "fill.color": "#0000ff" });

  expect(editors(grid)).toEqual(before);
  expect((before[2] as Input).getValue()).toBe("25");
  expect((before[1] as ColorPicker).getValue()).toBe("#0000ff");
});

test("PropertyGrid disposes the widgets a replaced section handed it", () => {
  const content = new Box().text("chips");
  const grid = new PropertyGrid().sections([{ id: "styles", label: "Styles", content: [content] }]);

  grid.sections([{ id: "styles", label: "Styles" }]);

  expect(content.lifecycle).toBe("disposed");
  expect(labels(grid)).toEqual(["Styles"]);
});

test("PropertyGrid rebuilds rows when the sections signal changes", () => {
  const sections = signal<readonly PropertySection[]>([fillSection()]);
  const grid = new PropertyGrid().bindSections(sections).values({ "stroke.width": 2 });

  sections.set([
    {
      id: "stroke",
      label: "Stroke",
      specs: [{ key: "stroke.width", label: "Width", kind: "number" }],
    },
  ]);

  expect(labels(grid)).toEqual(["Stroke", "Width"]);
  expect((editors(grid)[0] as Input).getValue()).toBe("2");
});
