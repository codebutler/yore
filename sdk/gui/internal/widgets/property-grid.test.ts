import { requiredProperty } from "../../../std/testing/required.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import type { WidgetEvent } from "../../../platform/renderer/types.ts";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { memoryWidgetState } from "../host-services.ts";
import { Box } from "./box.ts";
import { ColorPicker } from "./color-picker.ts";
import { Input } from "./input.ts";
import { ListView } from "./list-view.ts";
import { Select } from "./select.ts";
import { TextArea } from "./text-area.ts";
import { PropertyGrid, type PropertyEdit, type PropertySection } from "./property-grid.ts";
import {
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  pinPanel,
  serialize,
} from "../dock-layout-model.ts";

// ── Helpers ─────────────────────────────────────────────────────────────

const walk = (n: WidgetNode): WidgetNode[] => [n, ...n.childNodes.flatMap(walk)];
const parentOf = (root: WidgetNode, child: WidgetNode) =>
  requiredFixtureValue(
    walk(root).find((n) => n.childNodes.includes(child)),
    "sdk/gui/internal/widgets/property-grid.test.ts requires walk(root).find((n) => n.childNodes.includes(child))",
  );

function labels(node: WidgetNode): string[] {
  return walk(node)
    .map((n) => widgetKernel(n).state.content.text)
    .filter((t): t is string => typeof t === "string" && t !== "");
}

test("large property grids realize nearby editors and reveal a distant row", () => {
  const specs = Array.from({ length: 1000 }, (_, index) => ({
    key: `p${String(index)}`,
    label: `Property ${String(index)}`,
    kind: "text" as const,
  }));
  const grid = new PropertyGrid().h(200).sections([{ id: "many", label: "Many", specs }]);
  const mounted = widgetKernel(grid).mount(new RecordingRenderer(), "large-properties");
  const list = walk(grid).find((node) => node instanceof ListView) as ListView<string>;
  expect(list.visibleRange().end).toBeLessThan(30);
  expect(grid.focusRow("p900")).toBe(true);
  expect(list.visibleRange().start).toBeGreaterThan(850);
  expect(editor(grid, "Property 900")).toBeInstanceOf(Input);
  grid.setCollapsed("many", true);
  expect(list.visibleRange().end).toBe(1);
  grid.setCollapsed("many", false);
  expect(grid.focusRow("p900")).toBe(true);
  mounted.dispose();
});

test("large property grids window section captions and retain owned content", () => {
  const sections = Array.from({ length: 1000 }, (_, index) => ({
    id: `s${String(index)}`,
    label: `Section ${String(index)}`,
  }));
  const grid = new PropertyGrid().h(200).sections(sections);
  const mounted = widgetKernel(grid).mount(new RecordingRenderer(), "many-sections");
  expect(walk(grid).find((node) => node instanceof ListView)).toBeInstanceOf(ListView);
  mounted.dispose();
  const content = Array.from({ length: 1000 }, () => new Box());
  const owned = new PropertyGrid().h(200).sections([{ id: "owned", label: "Owned", content }]);
  const ownedMount = widgetKernel(owned).mount(new RecordingRenderer(), "owned-content");
  const list = walk(owned).find((node) => node instanceof ListView) as ListView<string>;
  list.scrollToIndex(900);
  expect(content[0].lifecycle).not.toBe("disposed");
  expect(walk(owned)).toContain(content[899]);
  list.scrollToIndex(1);
  expect(walk(owned)).toContain(content[0]);
  ownedMount.dispose();
  owned.dispose();
  expect(content[0].lifecycle).toBe("disposed");

  const tools = Array.from({ length: 1000 }, () => new Box());
  const withTools = new PropertyGrid().h(200).sections(
    tools.map((tool, index) => ({
      id: `tool-${String(index)}`,
      label: `Tool ${String(index)}`,
      tools: [tool],
    })),
  );
  const toolsMount = widgetKernel(withTools).mount(new RecordingRenderer(), "owned-tools");
  const toolsList = walk(withTools).find((node) => node instanceof ListView) as ListView<string>;
  toolsList.scrollToIndex(900);
  expect(tools[0].lifecycle).not.toBe("disposed");
  toolsList.scrollToIndex(0);
  expect(walk(withTools)).toContain(tools[0]);
  toolsMount.dispose();
  withTools.dispose();
  expect(tools[0].lifecycle).toBe("disposed");
});

/** The grid row for a property label. */
function row(grid: PropertyGrid, label: string): WidgetNode | undefined {
  return walk(grid).find(
    (n) =>
      widgetKernel(n).state.semantics.role === "row" &&
      widgetKernel(n).state.semantics.label === label,
  );
}

/** The first editor inside a property's row. */
function editor(grid: PropertyGrid, label: string): WidgetNode | undefined {
  const r = row(grid, label);
  return r
    ? walk(r).find(
        (n) =>
          n instanceof Input ||
          n instanceof TextArea ||
          n instanceof Select ||
          n instanceof ColorPicker,
      )
    : undefined;
}

/** The grid's focusable body — its one Tab stop. */
function body(grid: PropertyGrid): WidgetNode {
  return requiredFixtureValue(
    walk(grid).find((n) => widgetKernel(n).state.semantics.role === "grid"),
    'sdk/gui/internal/widgets/property-grid.test.ts requires walk(grid).find((n) => widgetKernel(n).state.semantics.role === "grid")',
  );
}

const NO_MODS = { shift: false, alt: false, ctrl: false, meta: false };

function key(renderer: RecordingRenderer, id: string, name: string, extra: object = {}) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    key: name,
    code: name,
    modifiers: NO_MODS,
    repeat: false,
    composing: false,
    ...extra,
  } as Extract<WidgetEvent, { type: "key" }>);
}

function commitText(renderer: RecordingRenderer, id: string, value: string): void {
  renderer.emit({ type: "focus", id, focused: true });
  renderer.emit({ type: "input", id, value });
  key(renderer, id, "Enter", { inText: true });
  renderer.emit({ type: "focus", id, focused: false });
}

function pointerDown(renderer: RecordingRenderer, id: string) {
  renderer.emit({
    type: "pointer",
    id,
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
    modifiers: NO_MODS,
  });
}

function press(renderer: RecordingRenderer, id: string) {
  renderer.emit({
    type: "press",
    id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: NO_MODS,
  });
}

function drag(
  renderer: RecordingRenderer,
  id: string,
  phase: "start" | "move" | "end",
  deltaX: number,
) {
  renderer.emit({
    type: "drag",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    startX: 100,
    startY: 0,
    clientX: 100 + deltaX,
    clientY: 0,
    deltaX,
    deltaY: 0,
    stepX: deltaX,
    stepY: 0,
    bounds: { left: 0, top: 0, right: 9, bottom: 20, width: 9, height: 20 },
    modifiers: NO_MODS,
  });
}

function keyDown(k: string) {
  return {
    kind: "down" as const,
    key: k,
    code: k,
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

const controlSection = (): PropertySection => ({
  id: "control",
  specs: [
    { key: "name", label: "(Name)", kind: "text", description: "Identifier." },
    { key: "caption", label: "Caption", kind: "multiline", description: "Shown text." },
    { key: "enabled", label: "Enabled", kind: "boolean" },
    { key: "type", label: "Type", kind: "readonly" },
    { key: "width", label: "Width", kind: "number", min: 1 },
    { key: "backColor", label: "BackColor", kind: "color", unset: "Theme" },
  ],
});

// ── Structure ───────────────────────────────────────────────────────────

test("a labelled section is a category row over its property rows and content", () => {
  const content = new Box().text("align bar");
  const grid = new PropertyGrid()
    .sections([fillSection(), { id: "arrange", label: "Align", content: [content] }])
    .values({ "fill.type": "linear", "fill.color": "#ff0000", "fill.angle": 90 });

  expect(labels(grid)).toEqual([
    "Fill",
    "Type",
    "Linear",
    "Color",
    "#ff0000",
    "Angle",
    "Align",
    "align bar",
  ]);
  expect((editor(grid, "Type") as Select).getValue()).toBe("linear");
  expect((editor(grid, "Color") as ColorPicker).getValue().toString()).toBe("#ff0000");
  const angle = editor(grid, "Angle") as Input;
  expect(angle.getValue()).toBe("90");
  expect(widgetKernel(angle).state.control).toMatchObject({
    inputType: "number",
    min: 0,
    step: 15,
  });
  expect(walk(grid)).toContain(content);
});

test("category tools sit on the category row's right; collapse survives a push", () => {
  const tools = new Box().text("+ Add");
  const sections = signal<readonly PropertySection[]>([
    { ...fillSection(), tools: [tools] },
    { id: "stroke", label: "Stroke", specs: [{ key: "w", label: "Width", kind: "number" }] },
  ]);
  const grid = new PropertyGrid().bindSections(sections);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "root");

  const category = requiredFixtureValue(
    walk(grid).find((n) => n.childNodes.includes(tools)),
    "category tools sit on the category row's right; collapse survives a push requires walk(grid).find((n) => n.childNodes.includes(tools))",
  );
  expect(category.childNodes.at(-1)).toBe(tools);
  const toggle = requiredFixtureValue(
    walk(category).find((n) => widgetKernel(n).state.semantics.label === "Fill"),
    'category tools sit on the category row\'s right; collapse survives a push requires walk(category).find((n) => widgetKernel(n).state.semantics.label === "Fill")',
  );
  expect(widgetKernel(toggle).state.semantics.expanded).toBe(true);

  press(renderer, toggle.id);
  expect(grid.isCollapsed("fill")).toBe(true);
  expect(widgetKernel(toggle).state.semantics.expanded).toBe(false);
  expect(
    widgetKernel(
      parentOf(
        grid,
        requiredFixtureValue(
          row(grid, "Type"),
          'category tools sit on the category row\'s right; collapse survives a push requires row(grid, "Type")',
        ),
      ),
    ).state.layout.hidden,
  ).toBe(true);

  // Same category id in the next push → still collapsed.
  sections.set([{ ...fillSection() }]);
  expect(
    widgetKernel(
      parentOf(
        grid,
        requiredFixtureValue(
          row(grid, "Type"),
          'category tools sit on the category row\'s right; collapse survives a push requires row(grid, "Type")',
        ),
      ),
    ).state.layout.hidden,
  ).toBe(true);
  // The keyboard skips rows under a collapsed category.
  key(renderer, body(grid).id, "ArrowDown");
  expect(grid.getSelectedKey()).toBeNull();
  grid.setCollapsed("fill", false);
  key(renderer, body(grid).id, "ArrowDown");
  expect(grid.getSelectedKey()).toBe("fill.type");
  mounted.dispose();
});

test("a section without a label sits flush — no category row", () => {
  const grid = new PropertyGrid().sections([controlSection()]);
  expect(labels(grid)[0]).toBe("(Name)");
  expect(row(grid, "(Name)")).toBeDefined();
});

// ── Edits ───────────────────────────────────────────────────────────────

test("PropertyGrid previews every keystroke and commits the gesture once", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid().sections([fillSection()]).onEdit((edit) => edits.push(edit));
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const type = requiredFixtureValue(
    editor(grid, "Type"),
    'PropertyGrid previews every keystroke and commits the gesture once requires editor(grid, "Type")',
  );
  const angle = requiredFixtureValue(
    editor(grid, "Angle"),
    'PropertyGrid previews every keystroke and commits the gesture once requires editor(grid, "Angle")',
  );

  commitText(renderer, angle.id, "45");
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
    .sections([{ id: "font", specs: [{ key: "size", label: "FontSize", kind: "number", min: 6 }] }])
    .bindValues(values)
    .onEdit((edit) => {
      if (edit.phase !== "preview" || edit.key !== "size") return;
      values.set({ size: Math.max(6, Math.min(96, Math.round(Number(edit.value)))) });
    });
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const input = editor(grid, "FontSize") as Input;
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

test("the color row forwards the picker's preview, commit and cancel phases", async () => {
  const { keyboard, environment, renderer } = recordingEnvironment();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .sections([fillSection()])
    .values({ "fill.color": "#ff0000" })
    .onEdit((edit) => edits.push(edit));
  environment.mount(grid);
  const color = editor(grid, "Color") as ColorPicker;
  expect(color.getValue().toString()).toBe("#ff0000");

  renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 160, bottom: 180, width: 160, height: 180 },
  });
  await color.open({ left: 0, top: 0, right: 44, bottom: 22 });
  keyboard.dispatch(keyDown("ArrowRight"));
  keyboard.dispatch(keyDown("Escape"));

  expect(edits).toEqual([
    { key: "fill.color", value: "#000000", phase: "preview" },
    { key: "fill.color", value: "#ff0000", phase: "cancel" },
  ]);
  expect(color.getValue().toString()).toBe("#ff0000");
});

test("the color row carries a theme pick as its token, never a frozen hex", async () => {
  const { keyboard, environment, renderer } = recordingEnvironment();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .sections([fillSection()])
    .values({ "fill.color": "accent" })
    .onEdit((edit) => edits.push(edit));
  environment.mount(grid);
  const color = editor(grid, "Color") as ColorPicker;
  expect(color.getValue().isTheme).toBe(true);

  renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 160, bottom: 180, width: 160, height: 180 },
  });
  await color.open({ left: 0, top: 0, right: 44, bottom: 22 });
  // Seed the cursor, walk the four palette rows, step into the theme row
  // (Accent) and one right (Foreground), then commit.
  for (let i = 0; i < 6; i++) keyboard.dispatch(keyDown("ArrowDown"));
  keyboard.dispatch(keyDown("ArrowRight"));
  keyboard.dispatch(keyDown("Enter"));
  expect(edits.at(-1)).toEqual({ key: "fill.color", value: "foreground", phase: "commit" });
});

test("a values-only push updates editors in place, without rebuilding rows", () => {
  const values = signal<Record<string, string | number>>({ "fill.angle": 10 });
  const grid = new PropertyGrid().sections([fillSection()]).bindValues(values);
  const angle = editor(grid, "Angle") as Input;
  const color = editor(grid, "Color") as ColorPicker;

  values.set({ "fill.angle": 25, "fill.color": "#0000ff" });

  expect(editor(grid, "Angle")).toBe(angle);
  expect(angle.getValue()).toBe("25");
  expect(color.getValue().toString()).toBe("#0000ff");
  expect(
    labels(
      requiredFixtureValue(
        row(grid, "Color"),
        'a values-only push updates editors in place, without rebuilding rows requires row(grid, "Color")',
      ),
    ),
  ).toContain("#0000ff");
});

test("the grid disposes the widgets a replaced section handed it", () => {
  const content = new Box().text("chips");
  const tool = new Box().text("tool");
  const grid = new PropertyGrid().sections([
    { id: "styles", label: "Styles", tools: [tool], content: [content] },
  ]);

  grid.sections([{ id: "styles", label: "Styles" }]);

  expect(content.lifecycle).toBe("disposed");
  expect(tool.lifecycle).toBe("disposed");
  expect(labels(grid)).toEqual(["Styles"]);
});

test("text, multiline, boolean, readonly and unsettable color rows", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const selected = signal<string | null>(null);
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
    .bindSelectedKey(selected)
    .onSelect((key) => {
      selected.set(key);
    })
    .onEdit((edit) => edits.push(edit));
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const name = editor(grid, "(Name)") as Input;
  const caption = editor(grid, "Caption") as TextArea;
  const enabled = editor(grid, "Enabled") as Select;
  const width = editor(grid, "Width") as Input;
  expect(name.getValue()).toBe("Command1");
  expect(caption.getValue()).toBe("Go\nNow");
  expect(enabled.getValue()).toBe("true");
  expect(
    labels(
      requiredFixtureValue(
        row(grid, "Type"),
        'text, multiline, boolean, readonly and unsettable color rows requires row(grid, "Type")',
      ),
    ),
  ).toContain("CommandButton");
  // An unset colour names its unset label and dims its swatch.
  expect(
    labels(
      requiredFixtureValue(
        row(grid, "BackColor"),
        'text, multiline, boolean, readonly and unsettable color rows requires row(grid, "BackColor")',
      ),
    ),
  ).toContain("Theme");
  expect(widgetKernel(editor(grid, "BackColor") as ColorPicker).state.paint.opacity).toBe(0.35);

  commitText(renderer, name.id, "Go");
  renderer.emit({ type: "change", id: enabled.id, value: "false", checked: null });
  // Tabbing through a blank number is not an edit.
  width.value("");
  renderer.emit({ type: "focus", id: width.id, focused: true });
  renderer.emit({ type: "focus", id: width.id, focused: false });
  expect(edits).toEqual([
    { key: "name", value: "Go", phase: "preview" },
    { key: "name", value: "Go", phase: "commit" },
    { key: "enabled", value: false, phase: "commit" },
  ]);
  mounted.dispose();
});

test("text-shaped rows commit from shared editing keys and focus without native change", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .sections([
      {
        id: "fields",
        specs: [
          { key: "name", label: "Name", kind: "text" },
          { key: "count", label: "Count", kind: "number" },
          { key: "file", label: "File", kind: "path" },
          { key: "notes", label: "Notes", kind: "multiline" },
        ],
      },
    ])
    .onEdit((edit) => edits.push(edit));
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const inputs = renderer.mounts[0].inputs;

  for (const [label, value, propertyKey, parsed] of [
    ["Name", "Go", "name", "Go"],
    ["Count", "12", "count", 12],
    ["File", "/Home/Go", "file", "/Home/Go"],
  ] as const) {
    const field = requiredFixtureValue(
      editor(grid, label),
      "text-shaped rows commit from shared editing keys and focus without native change requires editor(grid, label)",
    );
    renderer.emit({ type: "focus", id: field.id, focused: true });
    requiredProperty(
      inputs,
      "editing",
      "text-shaped rows commit from shared editing keys and focus without native change requires stable method editing",
    ).editing(field.id, { input: { type: "text", text: value } });
    key(renderer, field.id, "Enter", { inText: true });
    expect(edits.at(-1)).toEqual({ key: propertyKey, value: parsed, phase: "commit" });
    const count = edits.length;
    renderer.emit({ type: "focus", id: field.id, focused: false });
    expect(edits).toHaveLength(count);
  }

  const notes = requiredFixtureValue(
    editor(grid, "Notes"),
    'text-shaped rows commit from shared editing keys and focus without native change requires editor(grid, "Notes")',
  );
  renderer.emit({ type: "focus", id: notes.id, focused: true });
  requiredProperty(
    inputs,
    "editing",
    "text-shaped rows commit from shared editing keys and focus without native change requires stable method editing",
  ).editing(notes.id, { input: { type: "text", text: "First line" } });
  key(renderer, notes.id, "Enter", { inText: true });
  expect(edits.at(-1)).toEqual({ key: "notes", value: "First line", phase: "preview" });
  renderer.emit({ type: "focus", id: notes.id, focused: false });
  expect(edits.at(-1)).toEqual({ key: "notes", value: "First line", phase: "commit" });

  const unchanged = edits.length;
  renderer.emit({ type: "focus", id: notes.id, focused: true });
  renderer.emit({ type: "focus", id: notes.id, focused: false });
  expect(edits).toHaveLength(unchanged);
  mounted.dispose();
});

test("a set colour offers its unset label on the selected row, which commits empty", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const selected = signal<string | null>(null);
  const grid = new PropertyGrid()
    .sections([controlSection()])
    .values({ backColor: "#336699" })
    .bindSelectedKey(selected)
    .onSelect((key) => {
      selected.set(key);
    })
    .onEdit((edit) => edits.push(edit));
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const clear = requiredFixtureValue(
    walk(
      requiredFixtureValue(
        row(grid, "BackColor"),
        'a set colour offers its unset label on the selected row, which commits empty requires row(grid, "BackColor")',
      ),
    ).find((n) => widgetKernel(n).state.content.text === "Theme"),
    'a set colour offers its unset label on the selected row, which commits empty requires walk(row(grid, "BackColor")!).find((n) => widgetKernel(n).state.content.text === "Theme")',
  );
  expect(widgetKernel(clear).state.layout.hidden).toBe(true);
  selected.set("backColor");
  expect(widgetKernel(clear).state.layout.hidden).toBe(false);
  press(renderer, clear.id);
  expect(edits).toEqual([{ key: "backColor", value: "", phase: "commit" }]);
  mounted.dispose();
});

test("Escape in a text editor restores its value, reports cancel and returns to the grid", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .sections([controlSection()])
    .values({ name: "Command1" })
    .onEdit((edit) => edits.push(edit));
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const name = editor(grid, "(Name)") as Input;
  renderer.emit({ type: "focus", id: name.id, focused: true });
  renderer.emit({ type: "input", id: name.id, value: "Oops" });
  key(renderer, name.id, "Escape", { inText: true });
  expect(name.getValue()).toBe("Command1");
  expect(edits).toEqual([
    { key: "name", value: "Oops", phase: "preview" },
    { key: "name", value: "Command1", phase: "cancel" },
  ]);
  expect(renderer.focusRequests.at(-1)?.id).toBe(body(grid).id);
  // The blur of a restored field is not an edit.
  renderer.emit({ type: "focus", id: name.id, focused: false });
  expect(edits).toHaveLength(2);
  mounted.dispose();
});

// ── Selection & keyboard ────────────────────────────────────────────────

test("MIXED rows render blank and the selected key survives a rebuild", () => {
  const selected = signal<string | null>(null);
  const sections = signal<readonly PropertySection[]>([controlSection()]);
  const grid = new PropertyGrid()
    .bindSections(sections)
    .values({ name: "Command1", enabled: true, width: 100 })
    .bindMixed(signal<readonly string[]>(["width", "enabled"]))
    .bindSelectedKey(selected)
    .onSelect((key) => {
      selected.set(key);
    });
  const mounted = widgetKernel(grid).mount(new RecordingRenderer(), "root");
  expect((editor(grid, "Width") as Input).getValue()).toBe("");
  expect((editor(grid, "Enabled") as Select).getValue()).toBe("");
  expect((editor(grid, "(Name)") as Input).getValue()).toBe("Command1");

  expect(grid.focusRow("width")).toBe(true);
  expect(selected.get()).toBe("width");
  const nameCell = (label: string) =>
    requiredFixtureValue(
      row(grid, label),
      "MIXED rows render blank and the selected key survives a rebuild requires row(grid, label)",
    ).childNodes[0];
  expect(widgetKernel(nameCell("Width")).state.semantics.selected).toBe(true);
  expect(widgetKernel(nameCell("(Name)")).state.semantics.selected).toBe(false);

  sections.set([{ ...controlSection(), id: "control2" }]);
  expect(selected.get()).toBe("width");
  expect(widgetKernel(nameCell("Width")).state.semantics.selected).toBe(true);

  sections.set([{ id: "form", specs: [{ key: "caption", label: "Caption", kind: "text" }] }]);
  expect(selected.get()).toBeNull();
  expect(grid.focusRow("nope")).toBe(false);
  mounted.dispose();
});

test("focusRow with typed text seeds the editor and previews once", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .sections([controlSection()])
    .values({ name: "Command1" })
    .onEdit((edit) => edits.push(edit));
  const mounted = widgetKernel(grid).mount(renderer, "root");
  expect(grid.focusRow("name", "G")).toBe(true);
  expect((editor(grid, "(Name)") as Input).getValue()).toBe("G");
  expect(edits).toEqual([{ key: "name", value: "G", phase: "preview" }]);
  expect(grid.getSelectedKey()).toBe("name");
  // A readonly row has no editor to focus.
  expect(grid.focusRow("type", "x")).toBe(false);
  mounted.dispose();
});

test("rows select on pointer-down and never take the press from their controls", () => {
  const selected = signal<string | null>(null);
  const grid = new PropertyGrid()
    .sections([controlSection()])
    .bindSelectedKey(selected)
    .onSelect((key) => {
      selected.set(key);
    });
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const enabled = requiredFixtureValue(
    editor(grid, "Enabled"),
    'rows select on pointer-down and never take the press from their controls requires editor(grid, "Enabled")',
  );
  const ancestors = walk(grid).filter((n) => walk(n).includes(enabled) && n !== enabled);
  expect(ancestors.some((n) => widgetKernel(n).state.interactions.press)).toBe(false);
  pointerDown(
    renderer,
    requiredFixtureValue(
      row(grid, "Enabled"),
      'rows select on pointer-down and never take the press from their controls requires row(grid, "Enabled")',
    ).id,
  );
  expect(selected.get()).toBe("enabled");
  // Selection paints the NAME cell only.
  expect(
    widgetKernel(
      requiredFixtureValue(
        row(grid, "Enabled"),
        'rows select on pointer-down and never take the press from their controls requires row(grid, "Enabled")',
      ).childNodes[0],
    ).state.semantics.selected,
  ).toBe(true);
  expect(
    widgetKernel(
      requiredFixtureValue(
        row(grid, "Enabled"),
        'rows select on pointer-down and never take the press from their controls requires row(grid, "Enabled")',
      ).childNodes[1],
    ).state.semantics.selected,
  ).toBeUndefined();
  mounted.dispose();
});

test("the selected name cell is solid accent while the grid has focus, a wash without", () => {
  const renderer = new RecordingRenderer();
  const grid = new PropertyGrid().sections([controlSection()]);
  const mounted = widgetKernel(grid).mount(renderer, "root");
  grid.focusRow("width");
  const cell = requiredFixtureValue(
    row(grid, "Width"),
    'the selected name cell is solid accent while the grid has focus, a wash without requires row(grid, "Width")',
  ).childNodes[0];
  expect(widgetKernel(cell).state.paint.background).toEqual({ token: "foreground", opacity: 0.16 });
  renderer.emit({
    type: "focus",
    id: requiredFixtureValue(
      editor(grid, "Width"),
      'the selected name cell is solid accent while the grid has focus, a wash without requires editor(grid, "Width")',
    ).id,
    focused: true,
  });
  expect(widgetKernel(cell).state.paint.background).toEqual({ token: "accent", opacity: 0.85 });
  expect(widgetKernel(cell).state.paint.foreground).toEqual({ token: "window" });
  renderer.emit({
    type: "focus",
    id: requiredFixtureValue(
      editor(grid, "Width"),
      'the selected name cell is solid accent while the grid has focus, a wash without requires editor(grid, "Width")',
    ).id,
    focused: false,
  });
  expect(widgetKernel(cell).state.paint.background).toEqual({ token: "foreground", opacity: 0.16 });
  // The value cell never takes the selection colour.
  expect(
    widgetKernel(
      requiredFixtureValue(
        row(grid, "Width"),
        'the selected name cell is solid accent while the grid has focus, a wash without requires row(grid, "Width")',
      ).childNodes[1],
    ).state.paint.background,
  ).toEqual({ token: "input" });
  mounted.dispose();
});

test("Up/Down/Home/End move the selected row; arrows in a text field stay there", () => {
  const renderer = new RecordingRenderer();
  const grid = new PropertyGrid().sections([controlSection()]);
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const id = body(grid).id;
  key(renderer, id, "ArrowDown");
  expect(grid.getSelectedKey()).toBe("name");
  key(renderer, id, "ArrowDown");
  expect(grid.getSelectedKey()).toBe("caption");
  key(renderer, id, "End");
  expect(grid.getSelectedKey()).toBe("backColor");
  key(renderer, id, "ArrowUp");
  expect(grid.getSelectedKey()).toBe("width");
  key(renderer, id, "Home");
  expect(grid.getSelectedKey()).toBe("name");
  // Inside a text field the arrows belong to the caret.
  key(
    renderer,
    requiredFixtureValue(
      editor(grid, "(Name)"),
      'Up/Down/Home/End move the selected row; arrows in a text field stay there requires editor(grid, "(Name)")',
    ).id,
    "ArrowDown",
    { inText: true },
  );
  expect(grid.getSelectedKey()).toBe("name");
  // From a dropdown they move the row and bring focus back to the grid.
  key(
    renderer,
    requiredFixtureValue(
      editor(grid, "Enabled"),
      'Up/Down/Home/End move the selected row; arrows in a text field stay there requires editor(grid, "Enabled")',
    ).id,
    "ArrowDown",
  );
  expect(grid.getSelectedKey()).toBe("caption");
  expect(renderer.focusRequests.at(-1)?.id).toBe(id);
  mounted.dispose();
});

test("Enter, F2 and Tab go into the selected value; typing starts a text edit", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .sections([controlSection()])
    .values({ name: "Command1", width: 100 })
    .onEdit((edit) => edits.push(edit));
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const id = body(grid).id;
  // Tab with nothing selected lands on the first row's value.
  key(renderer, id, "Tab");
  expect(grid.getSelectedKey()).toBe("name");
  expect(renderer.focusRequests.at(-1)?.id).toBe(
    requiredFixtureValue(
      editor(grid, "(Name)"),
      'Enter, F2 and Tab go into the selected value; typing starts a text edit requires editor(grid, "(Name)")',
    ).id,
  );
  key(renderer, id, "End");
  key(renderer, id, "ArrowUp");
  key(renderer, id, "Enter");
  expect(renderer.focusRequests.at(-1)?.id).toBe(
    requiredFixtureValue(
      editor(grid, "Width"),
      'Enter, F2 and Tab go into the selected value; typing starts a text edit requires editor(grid, "Width")',
    ).id,
  );
  key(renderer, id, "ArrowUp");
  key(renderer, id, "ArrowUp");
  key(renderer, id, "F2");
  expect(renderer.focusRequests.at(-1)?.id).toBe(
    requiredFixtureValue(
      editor(grid, "Enabled"),
      'Enter, F2 and Tab go into the selected value; typing starts a text edit requires editor(grid, "Enabled")',
    ).id,
  );
  key(renderer, id, "ArrowUp");
  key(renderer, id, "ArrowUp");
  key(renderer, id, "ArrowUp");
  key(renderer, id, "Z");
  expect((editor(grid, "(Name)") as Input).getValue()).toBe("Z");
  expect(edits).toEqual([{ key: "name", value: "Z", phase: "preview" }]);
  mounted.dispose();
});

// ── Bold, divider, description ─────────────────────────────────────────

test("values that differ from their defaults are bold; without defaults nothing is", () => {
  const grid = new PropertyGrid()
    .sections([controlSection()])
    .values({ name: "Command1", caption: "Go", width: 100, enabled: true });
  const weight = (label: string) =>
    widgetKernel(
      requiredFixtureValue(
        editor(grid, label),
        "values that differ from their defaults are bold; without defaults nothing is requires editor(grid, label)",
      ),
    ).state.paint.typography?.weight;
  expect(weight("Caption")).toBe("normal");
  grid.defaults({ caption: "Command1", width: 100, enabled: true });
  expect(weight("Caption")).toBe("bold");
  expect(weight("Width")).toBe("normal");
  expect(weight("Enabled")).toBe("normal");
  // No default at all (the identifier) counts as set.
  expect(weight("(Name)")).toBe("bold");
});

test("the column divider drags the name width on every row and persists it", () => {
  const store = new Map<string, string>();
  const host = () =>
    recordingEnvironment(320, true, { host: { widgetState: memoryWidgetState(store) } });
  const first = host();
  const renderer = first.renderer;
  const grid = new PropertyGrid({ persistKey: "test.grid" }).sections([fillSection()]);
  const mounted = widgetKernel(grid).mount(renderer, "root", first.environment);
  expect(grid.nameWidth()).toBe(110);
  const handle = requiredFixtureValue(
    walk(
      requiredFixtureValue(
        row(grid, "Angle"),
        'the column divider drags the name width on every row and persists it requires row(grid, "Angle")',
      ),
    ).find((n) => widgetKernel(n).state.interactions.drag),
    'the column divider drags the name width on every row and persists it requires walk(row(grid, "Angle")!).find((n) => widgetKernel(n).state.interactions.drag)',
  );
  drag(renderer, handle.id, "start", 0);
  drag(renderer, handle.id, "move", 30);
  expect(grid.nameWidth()).toBe(140);
  expect(
    widgetKernel(
      requiredFixtureValue(
        row(grid, "Type"),
        'the column divider drags the name width on every row and persists it requires row(grid, "Type")',
      ).childNodes[0],
    ).state.layout.width,
  ).toEqual({
    unit: "px",
    value: 140,
  });
  drag(renderer, handle.id, "end", 30);
  expect([...store]).toEqual([["yore-splitter.test.grid.columns", "140"]]);
  mounted.dispose();

  // A second grid under the same key starts at the stored width where it is
  // shown (an environment sharing the store), and not before.
  const second = new PropertyGrid({ persistKey: "test.grid" });
  expect(second.nameWidth()).toBe(110);
  const again = host();
  widgetKernel(second).mount(again.renderer, "root", again.environment);
  expect(second.nameWidth()).toBe(140);
  expect(new PropertyGrid().setNameWidth(5).nameWidth()).toBe(40);
  first.environment.dispose();
  again.environment.dispose();
});

test("a grid with no store keeps its width to itself and does not throw", () => {
  const bare = recordingEnvironment(320, true, { host: null });
  const grid = new PropertyGrid({ persistKey: "test.bare" }).sections([fillSection()]);
  widgetKernel(grid).mount(bare.renderer, "root", bare.environment);
  const handle = requiredFixtureValue(
    walk(
      requiredFixtureValue(
        row(grid, "Angle"),
        'a grid with no store keeps its width to itself and does not throw requires row(grid, "Angle")',
      ),
    ).find((n) => widgetKernel(n).state.interactions.drag),
    'a grid with no store keeps its width to itself and does not throw requires walk(row(grid, "Angle")!).find((n) => widgetKernel(n).state.interactions.drag)',
  );
  drag(bare.renderer, handle.id, "start", 0);
  drag(bare.renderer, handle.id, "move", 30);
  expect(() => {
    drag(bare.renderer, handle.id, "end", 30);
  }).not.toThrow();
  expect(grid.nameWidth()).toBe(140);
  bare.environment.dispose();
});

test("the description pane follows the selection and hides without descriptions", () => {
  const grid = new PropertyGrid().sections([controlSection()]);
  const mounted = widgetKernel(grid).mount(new RecordingRenderer(), "root");
  const pane = requiredFixtureValue(
    walk(grid).find((n) => widgetKernel(n).state.semantics.label === "Property description"),
    'the description pane follows the selection and hides without descriptions requires walk(grid).find((n) => widgetKernel(n).state.semantics.label === "Property description")',
  );
  expect(widgetKernel(pane).state.layout.hidden).toBe(false);
  grid.focusRow("caption");
  expect(labels(pane)).toEqual(["Caption", "Shown text."]);
  grid.focusRow("name");
  expect(labels(pane)).toEqual(["(Name)", "Identifier."]);
  grid.sections([fillSection()]);
  expect(widgetKernel(pane).state.layout.hidden).toBe(true);
  mounted.dispose();
});

// ── F3 kinds ────────────────────────────────────────────────────────────

test("font/list rows summarise their scalar value; path rows add a picker", () => {
  const picks: string[] = [];
  const edits: PropertyEdit[] = [];
  const grid = new PropertyGrid()
    .onPickPath(({ key, current }) => {
      picks.push(`${key}:${current}`);
      grid.pathPicked(key, "/Home/Pictures/cat.png");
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
            families: [{ value: "code", label: "Iosevka Term Slab" }],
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
  expect(text).toContain("Iosevka Term Slab, 18px, Bold");
  expect(text).toContain("(2 items)");
  expect((editor(grid, "Picture") as Input).getValue()).toBe("/old.png");
  const browse = walk(grid).find((n) => widgetKernel(n).state.semantics.label === "Choose Picture");
  expect(browse).toBeDefined();
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "root");
  press(
    renderer,
    requiredFixtureValue(
      browse,
      "font/list rows summarise their scalar value; path rows add a picker requires browse",
    ).id,
  );
  expect(picks).toEqual(["picture:/old.png"]);
  expect(edits.at(-1)).toEqual({
    key: "picture",
    value: "/Home/Pictures/cat.png",
    phase: "commit",
  });
  mounted.dispose();
});

test("path rows without a picker are a plain field", () => {
  const grid = new PropertyGrid()
    .sections([{ id: "all", specs: [{ key: "p", label: "Picture", kind: "path" }] }])
    .values({ p: "/x.png" });
  expect(walk(grid).some((n) => widgetKernel(n).state.semantics.label === "Choose Picture")).toBe(
    false,
  );
  expect((editor(grid, "Picture") as Input).getValue()).toBe("/x.png");
});

test("dock layout rows summarise the arrangement and ask the host to edit it", () => {
  const asks: string[] = [];
  const edits: PropertyEdit[] = [];
  const layout = serialize(
    pinPanel(dockLayout(dockSplit("x", [dockTabs(["a", "b"]), dockCenter()], [160, 1])), "b"),
  );
  const grid = new PropertyGrid()
    .onEditValue(({ key, current }) => {
      asks.push(`${key}:${String(current === layout)}`);
      grid.valueEdited(key, "");
    })
    .onEdit((edit) => edits.push(edit))
    .sections([
      { id: "all", specs: [{ key: "layout", label: "Default Layout", kind: "dockLayout" }] },
    ])
    .values({ layout });
  expect(labels(grid)).toContain("1 docked, 1 auto-hidden");
  const open = walk(grid).find(
    (n) => widgetKernel(n).state.semantics.label === "Edit Default Layout",
  );
  expect(open).toBeDefined();
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "root");
  press(
    renderer,
    requiredFixtureValue(
      open,
      "dock layout rows summarise the arrangement and ask the host to edit it requires open",
    ).id,
  );
  expect(asks).toEqual(["layout:true"]);
  expect(edits.at(-1)).toEqual({ key: "layout", value: "", phase: "commit" });
  mounted.dispose();
});

test("dock layout rows without an editor are multi-line text", () => {
  const grid = new PropertyGrid()
    .sections([{ id: "all", specs: [{ key: "l", label: "Layout", kind: "dockLayout" }] }])
    .values({ l: "{}" });
  expect(walk(grid).some((n) => widgetKernel(n).state.semantics.label === "Edit Layout")).toBe(
    false,
  );
  expect((editor(grid, "Layout") as TextArea).getValue()).toBe("{}");
});

test("a context press on a property row reports its key and position", () => {
  const contexts: Array<{ key: string; x: number; y: number }> = [];
  const grid = new PropertyGrid()
    .sections([{ id: "all", specs: [{ key: "text", label: "Text", kind: "text" }] }])
    .onRowContext((key, x, y) => contexts.push({ key, x, y }));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const result = renderer.emit({
    type: "context-press",
    id: requiredFixtureValue(
      row(grid, "Text"),
      'a context press on a property row reports its key and position requires row(grid, "Text")',
    ).id,
    clientX: 123,
    clientY: 234,
    modifiers: NO_MODS,
  });
  expect(result).toEqual({ type: "prevent-default" });
  expect(contexts).toEqual([{ key: "text", x: 123, y: 234 }]);
  mounted.dispose();
});

// ── Size and segmented rows ─────────────────────────────────────────────

const SIZING_MODES = [
  { value: "fixed", label: "Fixed" },
  { value: "hug", label: "Hug" },
  { value: "fill", label: "Fill" },
];

test("a size row edits its number and its mode as two keys", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const values = signal<Record<string, string | number>>({ width: 120, widthSizing: "fixed" });
  const grid = new PropertyGrid()
    .sections([
      {
        id: "all",
        specs: [
          {
            key: "width",
            label: "W",
            kind: "size",
            modeKey: "widthSizing",
            modes: SIZING_MODES,
            fixedMode: "fixed",
            min: 1,
          },
        ],
      },
    ])
    .bindValues(values)
    .onEdit((edit) => edits.push(edit));
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const r = requiredFixtureValue(
    row(grid, "W"),
    'a size row edits its number and its mode as two keys requires row(grid, "W")',
  );
  const input = walk(r).find((n) => n instanceof Input) as Input;
  const mode = walk(r).find((n) => n instanceof Select) as Select;
  expect(input.getValue()).toBe("120");
  expect(widgetKernel(input).state.control.readOnly).not.toBe(true);
  commitText(renderer, input.id, "150");
  renderer.emit({ type: "change", id: mode.id, value: "fill", checked: null });
  expect(edits).toEqual([
    { key: "width", value: 150, phase: "preview" },
    { key: "width", value: 150, phase: "commit" },
    { key: "widthSizing", value: "fill", phase: "commit" },
  ]);
  // Not Fixed: the number shows the laid-out size and cannot be typed in.
  values.set({ width: 300, widthSizing: "fill" });
  expect(widgetKernel(input).state.control.readOnly).toBe(true);
  expect(mode.getValue()).toBe("fill");
  mounted.dispose();
});

test("a segmented row commits the option pressed and holds the current one", () => {
  const renderer = new RecordingRenderer();
  const edits: PropertyEdit[] = [];
  const values = signal<Record<string, string>>({ va: "middle" });
  const grid = new PropertyGrid()
    .sections([
      {
        id: "all",
        specs: [
          {
            key: "va",
            label: "VerticalAlignment",
            kind: "segmented",
            options: [
              { value: "top", label: "Top", icon: "text-align-top" },
              { value: "middle", label: "Middle", icon: "text-align-middle" },
              { value: "bottom", label: "Bottom", icon: "text-align-bottom" },
            ],
          },
        ],
      },
    ])
    .bindValues(values)
    .onEdit((edit) => edits.push(edit));
  const mounted = widgetKernel(grid).mount(renderer, "root");
  const buttons = walk(
    requiredFixtureValue(
      row(grid, "VerticalAlignment"),
      'a segmented row commits the option pressed and holds the current one requires row(grid, "VerticalAlignment")',
    ),
  ).filter(
    (n) =>
      widgetKernel(n).state.semantics.label === "Top" ||
      widgetKernel(n).state.semantics.label === "Middle" ||
      widgetKernel(n).state.semantics.label === "Bottom",
  );
  expect(buttons.map((b) => widgetKernel(b).state.semantics.pressed)).toEqual([false, true, false]);
  press(renderer, buttons[2].id);
  expect(edits).toEqual([{ key: "va", value: "bottom", phase: "commit" }]);
  mounted.dispose();
});

test("a bound row whose last read failed is dimmed and names the reason in its tooltip", () => {
  const grid = new PropertyGrid().h(200).sections([
    {
      id: "s",
      label: "S",
      specs: [
        { key: "text", label: "Text", kind: "text" },
        { key: "tag", label: "Tag", kind: "text" },
      ],
    },
  ]);
  const mounted = widgetKernel(grid).mount(new RecordingRenderer(), "stale-binding");
  grid.bound([
    { key: "text", formula: "Data.boom", stale: "status.Text: kaboom" },
    { key: "tag", formula: "Data.tag" },
  ]);
  const cellOf = (formula: string) =>
    parentOf(
      grid,
      requiredFixtureValue(
        walk(grid).find((n) => widgetKernel(n).state.content.text === `= ${formula}`),
        "a bound row whose last read failed is dimmed and names the reason in its tooltip requires walk(grid).find((n) => widgetKernel(n).state.content.text === `= ${formula}`)",
      ),
    );
  expect(widgetKernel(cellOf("Data.boom")).state.content.tooltip).toBe(
    "Not read: status.Text: kaboom. The canvas shows its last value.",
  );
  expect(widgetKernel(cellOf("Data.tag")).state.content.tooltip ?? "").toBe("");
  expect(widgetKernel(cellOf("Data.boom")).state.paint.foreground).not.toEqual(
    widgetKernel(cellOf("Data.tag")).state.paint.foreground,
  );
  // Read again: no longer stale.
  grid.bound([{ key: "text", formula: "Data.boom" }]);
  expect(widgetKernel(cellOf("Data.boom")).state.content.tooltip ?? "").toBe("");
  mounted.dispose();
});

test("a bindable row shows a link button that asks to edit its formula, filled while bound", () => {
  const grid = new PropertyGrid().h(200).sections([
    {
      id: "s",
      label: "S",
      specs: [
        { key: "text", label: "Text", kind: "text", bindable: true },
        { key: "tag", label: "Tag", kind: "text" },
      ],
    },
  ]);
  const renderer = new RecordingRenderer();
  const original = renderer.command.bind(renderer);
  const rect = { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 };
  renderer.command = (tree, command) =>
    command.type === "measure" ? { type: "rect", rect } : original(tree, command);
  const mounted = grid.mount(renderer, "bind-button");
  const requests: string[] = [];
  grid.onEditFormula((request) => requests.push(request.key));
  const tooltipOf = (label: string) =>
    walk(
      requiredFixtureValue(
        row(grid, label),
        "property-grid.test.ts:1287: expected row(grid, label)",
      ),
    ).find(
      (n) => n.state.content.tooltip === "Bind to…" || n.state.content.tooltip === "Edit binding",
    );
  expect(tooltipOf("Tag")).toBeUndefined();
  const button = requiredFixtureValue(
    tooltipOf("Text"),
    'property-grid.test.ts:1291: expected tooltipOf("Text")',
  );
  expect(button.state.content.tooltip).toBe("Bind to…");
  press(renderer, button.id);
  expect(requests).toEqual(["text"]);
  grid.bound([{ key: "text", formula: "Data.x" }]);
  expect(
    requiredFixtureValue(
      tooltipOf("Text"),
      'property-grid.test.ts:1296: expected tooltipOf("Text")',
    ).state.content.tooltip,
  ).toBe("Edit binding");
  mounted.dispose();
});
