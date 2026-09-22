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

test("a clamped number preview does not replace the digits being typed", () => {
  const renderer = new RecordingRenderer();
  const values = signal({ size: 14 });
  const grid = new PropertyGrid()
    .sections([
      {
        id: "font",
        specs: [{ key: "size", label: "FontSize", kind: "number", min: 6, max: 96 }],
      },
    ])
    .bindValues(values)
    .onEdit((edit) => {
      if (edit.phase !== "preview" || edit.key !== "size") return;
      const n = Number(edit.value);
      values.set({ size: Math.max(6, Math.min(96, Math.round(n))) });
    });
  const mounted = grid.mount(renderer, "root");
  const input = editors(grid)[0] as Input;
  expect(input.getValue()).toBe("14");
  renderer.emit({ type: "input", id: input.id, value: "1" });
  expect(input.getValue()).toBe("1");
  renderer.emit({ type: "input", id: input.id, value: "12" });
  expect(input.getValue()).toBe("12");
  values.set({ size: 14 });
  expect(input.getValue()).toBe("12");
  grid.abandonDraft();
  expect(input.getValue()).toBe("14");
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

// ── Wrench F2 additions: more kinds, MIXED, sticky selection, type-to-edit, folding ──

import { Checkbox } from "./checkbox.ts";
import { TextArea } from "./text-area.ts";

const controlSection = (): PropertySection => ({
  id: "control",
  label: "Control",
  collapsible: true,
  specs: [
    { key: "name", label: "(Name)", kind: "text", category: "Misc", description: "Identifier." },
    { key: "caption", label: "Caption", kind: "multiline" },
    { key: "enabled", label: "Enabled", kind: "boolean" },
    { key: "type", label: "Type", kind: "readonly" },
    { key: "width", label: "Width", kind: "number", min: 1 },
    { key: "backColor", label: "BackColor", kind: "color", unset: "Theme" },
  ],
});

function allEditors(grid: PropertyGrid): WidgetNode[] {
  const out: WidgetNode[] = [];
  const walk = (widget: WidgetNode) => {
    if (
      widget instanceof Input ||
      widget instanceof TextArea ||
      widget instanceof Checkbox ||
      widget instanceof Select ||
      widget instanceof ColorPicker
    )
      out.push(widget);
    for (const child of widget.childNodes) walk(child);
  };
  walk(grid);
  return out;
}

test("PropertyGrid renders text, multiline, boolean, readonly and unsettable color rows", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .sections([controlSection()])
    .values({
      name: "Command1",
      caption: "Go\nNow",
      enabled: true,
      type: "CommandButton",
      width: 100,
      backColor: "",
    })
    .onEdit((edit) => edits.push(edit));
  const mounted = grid.mount(renderer, "root");
  const [name, caption, enabled, width, color] = allEditors(grid);
  expect(name).toBeInstanceOf(Input);
  expect((name as Input).getValue()).toBe("Command1");
  expect(caption).toBeInstanceOf(TextArea);
  expect((caption as TextArea).getValue()).toBe("Go\nNow");
  expect((enabled as Checkbox).isChecked()).toBe(true);
  expect(labels(grid)).toContain("CommandButton");
  expect(labels(grid)).toContain("Theme");
  expect((color as ColorPicker).state.paint.opacity).toBe(0.35);

  renderer.emit({ type: "input", id: name!.id, value: "Go" });
  renderer.emit({ type: "change", id: name!.id, value: "Go", checked: null });
  renderer.emit({ type: "change", id: enabled!.id, value: "", checked: false });
  // A blank number never commits (tabbing through an empty row is not an edit).
  renderer.emit({ type: "change", id: width!.id, value: "", checked: null });
  const themeButton = grid.childNodes
    .flatMap((n) => [...n.childNodes])
    .flatMap((n) => [...n.childNodes])
    .find((n) => n.state.content.text === "Theme");
  renderer.emit({
    type: "press",
    id: themeButton!.id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(edits).toEqual([
    { key: "name", value: "Go", phase: "preview" },
    { key: "name", value: "Go", phase: "commit" },
    { key: "enabled", value: false, phase: "commit" },
    { key: "backColor", value: "", phase: "commit" },
  ]);
  mounted.dispose();
});

test("PropertyGrid blanks MIXED rows and keeps the selected key across a rebuild", () => {
  const selected = signal<string | null>(null);
  const sections = signal<readonly PropertySection[]>([controlSection()]);
  const mixed = signal<ReadonlySet<string>>(new Set(["width", "enabled"]));
  const grid = new PropertyGrid()
    .bindSections(sections)
    .values({ name: "Command1", enabled: true, width: 100 })
    .bindMixed(mixed)
    .bindSelectedKey(selected);
  const mounted = grid.mount(new RecordingRenderer(), "root");
  const [name, , enabled, width] = allEditors(grid);
  expect((width as Input).getValue()).toBe("");
  expect((enabled as Checkbox).isChecked()).toBe(false);
  expect((name as Input).getValue()).toBe("Command1");

  expect(grid.focusRow("width")).toBe(true);
  expect(selected.get()).toBe("width");
  const rows = grid.childNodes.filter((n) => n.childNodes.length > 1);
  const widthRow = rows.find((n) => n.childNodes[0]?.state.content.text === "Width")!;
  expect(widthRow.state.semantics.selected).toBe(true);
  expect(
    rows.find((n) => n.childNodes[0]?.state.content.text === "(Name)")!.state.semantics.selected,
  ).toBe(false);

  // Same key in the next object → still selected, still highlighted.
  sections.set([{ ...controlSection(), id: "control2" }]);
  expect(selected.get()).toBe("width");
  const widthRow2 = grid.childNodes.find((n) => n.childNodes[0]?.state.content.text === "Width")!;
  expect(widthRow2).not.toBe(widthRow);
  expect(widthRow2.state.semantics.selected).toBe(true);

  // The key vanishes with the object → the selection clears.
  sections.set([
    { id: "form", label: "Form", specs: [{ key: "caption", label: "Caption", kind: "text" }] },
  ]);
  expect(selected.get()).toBeNull();
  expect(grid.focusRow("nope")).toBe(false);
  mounted.dispose();
});

test("PropertyGrid focusRow with typed text seeds the editor and previews once", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .sections([controlSection()])
    .values({ name: "Command1" })
    .onEdit((edit) => edits.push(edit));
  const mounted = grid.mount(renderer, "root");
  expect(grid.focusRow("name", "G")).toBe(true);
  const [name] = allEditors(grid);
  expect((name as Input).getValue()).toBe("G");
  expect(edits).toEqual([{ key: "name", value: "G", phase: "preview" }]);
  expect(grid.selectedKey()).toBe("name");
  // A readonly row has no editor to focus.
  expect(grid.focusRow("type", "x")).toBe(false);
  mounted.dispose();
});

test("PropertyGrid folds a collapsible band and remembers it across rebuilds", () => {
  const renderer = new RecordingRenderer();
  const sections = signal<readonly PropertySection[]>([controlSection()]);
  const grid = new PropertyGrid().bindSections(sections);
  const mounted = grid.mount(renderer, "root");
  const header = grid.childNodes[0]!;
  expect(header.childNodes[0]?.state.content.icon).toBe("chevron-down");
  const rowHidden = () => grid.childNodes[1]!.state.layout.hidden;
  expect(rowHidden()).toBeFalsy();
  renderer.emit({
    type: "press",
    id: header.id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(rowHidden()).toBe(true);
  expect(header.childNodes[0]?.state.content.icon).toBe("chevron-right");
  sections.set([controlSection()]);
  expect(grid.childNodes[1]!.state.layout.hidden).toBe(true);
  // A section without `collapsible` gets no chevron (Burst's bands are unchanged).
  sections.set([{ id: "plain", label: "Fill", specs: [{ key: "w", label: "W", kind: "number" }] }]);
  expect(grid.childNodes[0]!.childNodes[0]?.state.content.icon).toBeUndefined();
  mounted.dispose();
});

test("PropertyGrid rows never take the press: a checkbox inside keeps its own click", () => {
  const selected = signal<string | null>(null);
  const grid = new PropertyGrid()
    .sections([controlSection()])
    .values({ enabled: true })
    .bindSelectedKey(selected);
  const renderer = new RecordingRenderer();
  const mounted = grid.mount(renderer, "root");
  const enabled = allEditors(grid).find((n) => n instanceof Checkbox)!;
  const walk = (n: WidgetNode): WidgetNode[] => [n, ...n.childNodes.flatMap(walk)];
  // No ancestor of the checkbox inside the grid may register a press handler.
  const ancestors = walk(grid).filter((n) => walk(n).includes(enabled) && n !== enabled);
  expect(ancestors.some((n) => n.state.interactions.press)).toBe(false);
  // A pointer-down on the row still selects its key.
  const row = ancestors[ancestors.length - 1]!;
  renderer.emit({
    type: "pointer",
    id: row.id,
    phase: "down",
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: 1,
    clientX: 0,
    clientY: 0,
    pressure: 0.5,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(selected.get()).toBe("enabled");
  mounted.dispose();
});

test("PropertyGrid without bindSelectedKey keeps rows exactly as before (Burst)", () => {
  const grid = new PropertyGrid().sections([fillSection()]);
  const rows = grid.childNodes.filter((n) => n.childNodes.length > 1);
  expect(rows.length).toBe(3);
  for (const row of rows) {
    expect(row.state.semantics.selected).toBeUndefined();
    expect(row.state.interactions.pointer).toBeFalsy();
    expect(row.childNodes[0]!.state.interactions.press).toBeFalsy();
  }
  // Binding later rebuilds the rows with selection tracking.
  grid.bindSelectedKey(signal<string | null>(null));
  const tracked = grid.childNodes.filter((n) => n.childNodes.length > 1);
  expect(tracked[0]!.state.semantics.selected).toBe(false);
  expect(tracked[0]!.childNodes[0]!.state.interactions.press).toBe(true);
});

test("PropertyGrid font/list rows summarise their scalar value; path rows add a picker", async () => {
  const picks: string[] = [];
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .pickPath(async (key, current) => {
      picks.push(`${key}:${current}`);
      return "/Home/Pictures/cat.png";
    })
    .onEdit((edit) => edits.push(edit))
    .sections([
      {
        id: "all",
        specs: [
          {
            key: "font",
            label: "Font",
            kind: "font",
            families: [{ value: "code", label: "Geist Mono" }],
          },
          { key: "list", label: "List", kind: "list" },
          { key: "picture", label: "Picture", kind: "path" },
        ],
      },
    ])
    .values({
      font: '{"family":"code","size":18,"bold":true,"italic":false,"underline":false}',
      list: "a\nb",
      picture: "/old.png",
    });
  const text = labels(grid);
  expect(text).toContain("Geist Mono, 18px, Bold");
  expect(text).toContain("(2 items)");
  const [path] = editors(grid);
  expect((path as Input).getValue()).toBe("/old.png");
  const browse = findByLabel(grid, "Choose Picture");
  expect(browse).toBeDefined();
  const renderer = new RecordingRenderer();
  const mounted = grid.mount(renderer, "root");
  renderer.emit({
    type: "press",
    id: browse!.id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(picks).toEqual(["picture:/old.png"]);
  expect(edits.at(-1)).toEqual({
    key: "picture",
    value: "/Home/Pictures/cat.png",
    phase: "commit",
  });
  mounted.dispose();
});

test("PropertyGrid path rows without a picker are a plain field", () => {
  const grid = new PropertyGrid()
    .sections([{ id: "all", specs: [{ key: "p", label: "Picture", kind: "path" }] }])
    .values({ p: "/x.png" });
  expect(findByLabel(grid, "Choose Picture")).toBeUndefined();
  expect((editors(grid)[0] as Input).getValue()).toBe("/x.png");
});

function findByLabel(node: WidgetNode, label: string): WidgetNode | undefined {
  if (node.state.semantics.label === label) return node;
  for (const child of node.childNodes) {
    const hit = findByLabel(child, label);
    if (hit) return hit;
  }
  return undefined;
}
