import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { afterEach, expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { memoryWidgetState } from "../host-services.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { effect, signal } from "../../../std/signal.ts";
import type { WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { ToolPalette, type ToolPaletteItem } from "./tool-palette.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const bounds = { left: 0, top: 0, right: 32, bottom: 32, width: 32, height: 32 };

function press(id: WidgetId): Extract<WidgetEvent, { type: "press" }> {
  return { type: "press", id, button: 0, clientX: 4, clientY: 4, clickCount: 1, bounds, modifiers };
}

function key(
  id: WidgetId,
  name: string,
  ctrl = false,
  repeat = false,
): Extract<WidgetEvent, { type: "key" }> {
  return {
    type: "key",
    id,
    kind: "down",
    key: name,
    code: name,
    repeat,
    composing: false,
    modifiers: { ...modifiers, ctrl },
  };
}

type Tool = "pencil" | "brush" | "eraser" | "fill" | "line";

/** Two groups — five tools 2-up (three rows, the last one short), then an
 *  action and a toggle — and a 2-column palette. */
function setup() {
  const value = signal<Tool>("pencil");
  const snap = signal(false);
  const log: string[] = [];
  const tools: ToolPaletteItem[] = [
    { id: "pencil", icon: "pencil", label: "Pencil", shortcut: "P" },
    { id: "brush", icon: "paint-brush", label: "Brush" },
    { id: "eraser", icon: "paint-eraser", label: "Eraser" },
    { id: "fill", icon: "fill-half", label: "Fill" },
    { id: "line", icon: "paint-line", label: "Line" },
  ];
  const extras: ToolPaletteItem[] = [
    { kind: "action", id: "place", icon: "image", label: "Place image" },
    { kind: "toggle", id: "snap", icon: "grid-2x2", label: "Snap" },
  ];
  const palette = new ToolPalette<Tool>()
    .groups([{ items: tools }, { items: extras }])
    .bindValue(value)
    .onPick((tool) => {
      log.push(`pick:${tool}`);
      value.set(tool);
    })
    .onAction((id) => log.push(id))
    .onToggle((id) => {
      log.push(id);
      snap.set(!snap.get());
    });
  palette.own(effect(() => palette.toggled("snap", snap.get())));
  const renderer = new RecordingRenderer();
  widgetKernel(palette).mount(renderer, "root");
  // Cells in document order: the first group's grid, then the second group's
  // rule → grid (both in the groups host, before the options slot).
  const firstGrid = palette.childNodes[0].childNodes[0];
  const secondGrid = palette.childNodes[0].childNodes[1].childNodes[0];
  const cells = [...firstGrid.childNodes, ...secondGrid.childNodes];
  const focused = () =>
    renderer.commands.filter((command) => command.type === "focus").map((command) => command.id);
  const stops = () => cells.map((cell) => widgetKernel(cell).state.semantics.tabIndex);
  return { value, snap, log, palette, renderer, cells, focused, stops };
}

test("the palette is a labelled vertical toolbar sized from its columns", () => {
  const { palette, cells } = setup();
  expect(widgetKernel(palette).state.semantics.role).toBe("toolbar");
  expect(widgetKernel(palette).state.semantics.orientation).toBe("vertical");
  expect(widgetKernel(palette).state.semantics.label).toBe("Tools");
  // 2 × 32px cells + a 2px gap + 2 × 4px padding + 2 × 1px border = Brush's 76.
  expect(widgetKernel(palette).state.layout.width).toEqual({ unit: "px", value: 76 });
  expect(cells).toHaveLength(7);
  expect(cells.every((cell) => widgetKernel(cell).state.semantics.role === "button")).toBe(true);
});

test("tooltips carry the shortcut hint; the accessible name is the bare label", () => {
  const { cells } = setup();
  expect(widgetKernel(cells[0]).state.content.tooltip).toBe("Pencil (P)");
  expect(widgetKernel(cells[0]).state.semantics.label).toBe("Pencil");
  expect(widgetKernel(cells[1]).state.content.tooltip).toBe("Brush");
});

test("the value drives the pressed face; the widget never self-selects", () => {
  const { value, cells } = setup();
  expect(cells.map((cell) => widgetKernel(cell).state.semantics.pressed)).toEqual([
    true,
    false,
    false,
    false,
    false,
    undefined,
    false,
  ]);
  value.set("fill");
  expect(widgetKernel(cells[0]).state.semantics.pressed).toBe(false);
  expect(widgetKernel(cells[3]).state.semantics.pressed).toBe(true);

  const palette = new ToolPalette<Tool>()
    .groups([{ items: [{ id: "brush", icon: "paint-brush", label: "Brush" }] }])
    .value("pencil")
    .onPick(() => {});
  const renderer = new RecordingRenderer();
  widgetKernel(palette).mount(renderer, "root");
  renderer.emit(press(palette.childNodes[0].childNodes[0].childNodes[0].id));
  expect(palette.getValue()).toBe("pencil");
});

test("a click picks a tool, runs an action, flips a toggle", () => {
  const { renderer, cells, log, snap } = setup();
  renderer.emit(press(cells[2].id));
  renderer.emit(press(cells[5].id));
  renderer.emit(press(cells[6].id));
  expect(log).toEqual(["pick:eraser", "place", "snap"]);
  expect(snap.get()).toBe(true);
  expect(widgetKernel(cells[6]).state.semantics.pressed).toBe(true);
});

test("one tab stop: the active tool, following changes made elsewhere", () => {
  const { value, stops } = setup();
  expect(stops()).toEqual([0, -1, -1, -1, -1, -1, -1]);
  value.set("line"); // e.g. the app's own L shortcut
  expect(stops()).toEqual([-1, -1, -1, -1, 0, -1, -1]);
});

test("arrows rove focus without picking; Enter and Space activate", () => {
  const { renderer, cells, log, focused, stops } = setup();

  expect(renderer.emit(key(cells[0].id, "ArrowRight"))).toEqual({ type: "consume" });
  expect(focused()).toEqual([cells[1].id]);
  expect(stops()[1]).toBe(0);
  expect(log).toEqual([]);

  // Down moves a whole row inside the group…
  renderer.emit(key(cells[1].id, "ArrowDown"));
  expect(focused().at(-1)).toBe(cells[3].id);
  // …and off the short last row into the next group at the same column,
  // clamped to what that row has.
  renderer.emit(key(cells[3].id, "ArrowDown"));
  expect(focused().at(-1)).toBe(cells[4].id);
  renderer.emit(key(cells[4].id, "ArrowDown"));
  expect(focused().at(-1)).toBe(cells[5].id);
  // Up from the second group lands on the first group's last row.
  renderer.emit(key(cells[5].id, "ArrowUp"));
  expect(focused().at(-1)).toBe(cells[4].id);

  renderer.emit(key(cells[4].id, "Enter"));
  expect(log).toEqual(["pick:line"]);
  renderer.emit(key(cells[5].id, " "));
  expect(log).toEqual(["pick:line", "place"]);

  // A held Space or Enter is consumed but does not retrigger. Arrow
  // repeat still roves.
  expect(renderer.emit(key(cells[5].id, " ", false, true))).toEqual({ type: "consume" });
  expect(renderer.emit(key(cells[4].id, "Enter", false, true))).toEqual({ type: "consume" });
  expect(log).toEqual(["pick:line", "place"]);
  renderer.emit(key(cells[0].id, "ArrowRight", false, true));
  expect(focused().at(-1)).toBe(cells[1].id);
});

test("Home/End jump to the ends; edges clamp; chords and other keys pass through", () => {
  const { renderer, cells, focused } = setup();
  renderer.emit(key(cells[3].id, "End"));
  expect(focused().at(-1)).toBe(cells[6].id);
  renderer.emit(key(cells[6].id, "Home"));
  expect(focused().at(-1)).toBe(cells[0].id);

  const before = focused().length;
  expect(renderer.emit(key(cells[0].id, "ArrowLeft"))).toEqual({ type: "consume" });
  expect(renderer.emit(key(cells[0].id, "ArrowUp"))).toEqual({ type: "consume" });
  expect(focused()).toHaveLength(before);

  expect(renderer.emit(key(cells[0].id, "ArrowRight", true))).not.toEqual({ type: "consume" });
  expect(renderer.emit(key(cells[0].id, "p"))).not.toEqual({ type: "consume" });
});

test("the options slot sits under a rule and can be hidden with it", () => {
  const shown = signal(false);
  const extra = new Box();
  const palette = new ToolPalette().groups([
    { items: [{ id: "pencil", icon: "pencil", label: "Pencil" }] },
  ]);
  const renderer = new RecordingRenderer();
  widgetKernel(palette).mount(renderer, "root");
  const slot = palette.childNodes[1];
  // No content: no slot, whatever optionsVisible says.
  expect(widgetKernel(slot).state.layout.hidden).toBe(true);
  palette.options(extra).bindOptionsVisible(shown);
  expect(slot.childNodes[0]).toBe(extra);
  expect(widgetKernel(slot).state.paint.borderTop).toBeDefined();
  expect(widgetKernel(slot).state.layout.hidden).toBe(true);
  shown.set(true);
  expect(widgetKernel(slot).state.layout.hidden).toBe(false);
  expect(palette.isOptionsVisible()).toBe(true);
  // New content replaces the old, which is disposed.
  const other = new Box();
  palette.options(other);
  expect(slot.childNodes).toEqual([other]);
});

test("a labelled group shows its caption over its buttons, under the rule", () => {
  const palette = new ToolPalette().groups([
    { items: [{ id: "pencil", icon: "pencil", label: "Pencil" }] },
    { label: "Stars", items: [{ id: "Rating", icon: "package", label: "Rating" }] },
  ]);
  const renderer = new RecordingRenderer();
  widgetKernel(palette).mount(renderer, "root");
  const rule = palette.childNodes[0].childNodes[1];
  expect(widgetKernel(rule).state.paint.borderTop).toBeDefined();
  const [caption, grid] = rule.childNodes[0].childNodes;
  expect(widgetKernel(caption).state.content.text).toBe("Stars");
  expect(widgetKernel(grid.childNodes[0]).state.semantics.label).toBe("Rating");
  // The caption is no stop: the labelled group's tool still is.
  palette.value("Rating");
  expect(widgetKernel(grid.childNodes[0]).state.semantics.tabIndex).toBe(0);
});

test("a group can carry its own selection set and hide out of the keyboard order", () => {
  const tool = signal("pointer");
  const log: string[] = [];
  const palette = new ToolPalette()
    // Set before the groups exist: kept by id.
    .groupValue("paint", "pencil")
    .groupVisible("paint", false)
    .groups([
      {
        items: [
          { id: "pointer", icon: "cursor", label: "Pointer" },
          { id: "paint", icon: "edit", label: "Paint" },
        ],
      },
      {
        id: "paint",
        own: true,
        items: [
          { id: "pencil", icon: "pencil", label: "Pencil" },
          { id: "brush", icon: "brush", label: "Brush" },
        ],
      },
    ])
    .bindValue(tool)
    .onPick((id) => {
      log.push(`tool:${id}`);
      tool.set(id);
    })
    .onGroupPick(({ group, tool }) => log.push(`${group}:${tool}`));
  const renderer = new RecordingRenderer();
  widgetKernel(palette).mount(renderer, "root");
  const host = palette.childNodes[0];
  const group = host.childNodes[1];
  const [pointer, paint] = host.childNodes[0].childNodes;
  const [pencil, brush] = group.childNodes[0].childNodes;
  const focused = () =>
    renderer.commands.filter((command) => command.type === "focus").map((command) => command.id);

  // The sub-set is pressed against its own value, independently.
  expect(widgetKernel(pointer).state.semantics.pressed).toBe(true);
  expect(widgetKernel(pencil).state.semantics.pressed).toBe(true);
  expect(widgetKernel(brush).state.semantics.pressed).toBe(false);

  // Hidden: the group (rule included) is gone and the keyboard skips it.
  expect(widgetKernel(group).state.layout.hidden).toBe(true);
  renderer.emit(key(paint.id, "ArrowDown"));
  renderer.emit(key(paint.id, "End"));
  expect(focused()).toEqual([]);

  // Shown: it joins the order, and a pick routes to its own handler.
  renderer.emit(press(paint.id));
  palette.groupVisible("paint", true);
  expect(palette.isGroupVisible("paint")).toBe(true);
  expect(widgetKernel(group).state.layout.hidden).toBe(false);
  renderer.emit(key(paint.id, "ArrowDown"));
  expect(focused()).toEqual([brush.id]);
  renderer.emit(key(brush.id, "Enter"));
  expect(log).toEqual(["tool:paint", "paint:brush"]);
  expect(tool.get()).toBe("paint");

  // The app writes the sub-tool back.
  palette.groupValue("paint", "brush");
  expect(widgetKernel(brush).state.semantics.pressed).toBe(true);
  expect(palette.getGroupValue("paint")).toBe("brush");

  // Hiding the group again moves the tab stop back to the active main tool.
  palette.groupVisible("paint", false);
  expect(widgetKernel(paint).state.semantics.tabIndex).toBe(0);
  expect(widgetKernel(brush).state.semantics.tabIndex).toBe(-1);
});

test("a double-click on a main tool reports onLock after its pick; locked paints a border", () => {
  const log: string[] = [];
  const palette = new ToolPalette<Tool>()
    .groups([
      {
        items: [
          { id: "pencil", icon: "pencil", label: "Pencil" },
          { id: "brush", icon: "paint-brush", label: "Brush" },
        ],
      },
    ])
    .value("pencil")
    .onPick((tool) => log.push(`pick:${tool}`))
    .onLock((tool) => {
      log.push(`lock:${tool}`);
      palette.locked(tool);
    });
  const renderer = new RecordingRenderer();
  widgetKernel(palette).mount(renderer, "root");
  const grid = palette.childNodes[0].childNodes[0];
  const brush = grid.childNodes[1];
  renderer.emit(press(brush.id));
  renderer.emit({ ...press(brush.id), clickCount: 2 });
  expect(log).toEqual(["pick:brush", "pick:brush", "lock:brush"]);
  expect(palette.getLocked()).toBe("brush");
  expect(widgetKernel(brush).state.semantics.selected).toBe(true);
  expect(widgetKernel(grid.childNodes[0]).state.semantics.selected).toBeFalsy();
});

test("without onLock a double-click is just two picks", () => {
  const { renderer, cells, log } = setup();
  renderer.emit(press(cells[1].id));
  renderer.emit({ ...press(cells[1].id), clickCount: 2 });
  expect(log).toEqual(["pick:brush", "pick:brush"]);
});

// ── Views (a dock-panel palette) ──────────────────────────────────────────

/** The widget state the palettes a test mounts keep their view in. */
let values = new Map<string, string>();
const hosts: Array<ReturnType<typeof recordingEnvironment>> = [];

afterEach(() => {
  values = new Map();
  for (const host of hosts.splice(0)) host.environment.dispose();
});

function memoryStore(initial: Record<string, string> = {}) {
  values = new Map(Object.entries(initial));
  return values;
}

/** Seven tools in one group, then an action — a palette with views. */
function setupViews() {
  const ids = ["t0", "t1", "t2", "t3", "t4", "t5", "t6"];
  const palette: ToolPalette = new ToolPalette({ views: { persistKey: "test.tools" } })
    .groups([
      { items: ids.map((id) => ({ id, icon: "pencil", label: `Tool ${id}` })) },
      { items: [{ kind: "action", id: "go", icon: "image", label: "Go" }] },
    ])
    .value("t0")
    .onPick((tool) => palette.value(tool));
  const host = recordingEnvironment(320, true, {
    host: { widgetState: memoryWidgetState(values) },
  });
  hosts.push(host);
  const renderer = host.renderer;
  widgetKernel(palette).mount(renderer, "root", host.environment);
  // [first grid, rule → second grid] — no toggle row: the view is chosen from
  // the dock panel's ⋯ menu.
  const body = palette.childNodes[0];
  const grids = [body.childNodes[0], body.childNodes[1].childNodes[0]];
  const cells = grids.flatMap((grid) => [...grid.childNodes]);
  const focused = () =>
    renderer.commands.filter((command) => command.type === "focus").map((command) => command.id);
  const pick = (label: string) => {
    const item = palette
      .viewMenu()
      .items()
      .find((i) => i.getText() === label);
    if (!item) throw new Error(`no ${label} item`);
    item.click();
  };
  return { palette, renderer, grids, cells, focused, pick };
}

test("a fixed palette keeps its framed N-up grid and offers no view rows", () => {
  const { palette } = setup();
  const grid = palette.childNodes[0].childNodes[0];
  expect(widgetKernel(grid).state.layout.columns).toBe(2);
  expect(widgetKernel(grid).state.layout.autoFillColumnWidth).toBeUndefined();
  expect(widgetKernel(palette).state.paint.border).toBeDefined();
  expect(palette.viewMenu().items()).toEqual([]);
});

test("with views the palette fills its slot, frameless, and icon view auto-fills 32px columns", () => {
  memoryStore();
  const { palette, grids, cells } = setupViews();
  expect(widgetKernel(palette).state.layout.width).toBeUndefined();
  expect(widgetKernel(palette).state.layout.minWidth).toEqual({ unit: "px", value: 0 });
  // The dock panel is its frame: no border or fill of its own.
  expect(widgetKernel(palette).state.paint.border).toBeUndefined();
  expect(widgetKernel(palette).state.paint.background).toBeUndefined();
  for (const grid of grids) {
    expect(widgetKernel(grid).state.layout.autoFillColumnWidth).toBe(32);
    expect(widgetKernel(grid).state.layout.columns).toBeUndefined();
  }
  // Tiles keep their size; the name is only shown in list view.
  expect(widgetKernel(cells[0]).state.layout.width).toEqual({ unit: "px", value: 32 });
  expect(widgetKernel(cells[0].childNodes[1]).state.layout.hidden).toBe(true);
  expect(widgetKernel(cells[0]).state.content.tooltip).toBe("Tool t0");
});

test("icon view arrows follow the live column count its grid reports", () => {
  memoryStore();
  const { renderer, grids, cells, focused } = setupViews();
  // 3 columns: (3·32 + 2·2 = 100) ≤ 104 < (4·32 + 3·2 = 134).
  renderer.emit({ type: "resize", id: grids[0].id, width: 104, height: 100 });
  renderer.emit(key(cells[0].id, "ArrowDown"));
  expect(focused().at(-1)).toBe(cells[3].id);
  // Wider: 5 columns; a hidden group's 0 width is not a width.
  renderer.emit({ type: "resize", id: grids[0].id, width: 168, height: 100 });
  renderer.emit({ type: "resize", id: grids[1].id, width: 0, height: 0 });
  renderer.emit(key(cells[0].id, "ArrowDown"));
  expect(focused().at(-1)).toBe(cells[5].id);
  // Down from the last row crosses into the next group.
  renderer.emit(key(cells[5].id, "ArrowDown"));
  expect(focused().at(-1)).toBe(cells[7].id);
  // Narrow: one column.
  renderer.emit({ type: "resize", id: grids[0].id, width: 40, height: 100 });
  renderer.emit(key(cells[0].id, "ArrowDown"));
  expect(focused().at(-1)).toBe(cells[1].id);
});

test("the view menu rows are a radio pair marking the current view", () => {
  memoryStore();
  const { palette, pick } = setupViews();
  const menu = palette.viewMenu();
  const marks = () =>
    menu.items().map((item) => [item.getText(), item.getIndicator(), item.isChecked()]);
  expect(marks()).toEqual([
    ["Icons", "radio", true],
    ["List", "radio", false],
  ]);
  pick("List");
  expect(marks()).toEqual([
    ["Icons", "radio", false],
    ["List", "radio", true],
  ]);
});

test("list view shows full-width rows with names; Up/Down step one row", () => {
  const values = memoryStore();
  const { renderer, grids, cells, focused, pick } = setupViews();
  renderer.emit({ type: "resize", id: grids[0].id, width: 168, height: 100 });
  pick("List");
  expect(values.get("yore-tool-palette.test.tools.view")).toBe("list");
  for (const grid of grids) expect(widgetKernel(grid).state.layout.columns).toBe(1);
  expect(widgetKernel(cells[0]).state.layout.width).toEqual({ unit: "auto" });
  expect(widgetKernel(cells[0]).state.layout.height).toEqual({ unit: "px", value: 24 });
  expect(widgetKernel(cells[0].childNodes[1]).state.layout.hidden).toBe(false);
  expect(widgetKernel(cells[0]).state.paint.shadows).toEqual([]);
  // The width still says five columns; list view walks one at a time.
  renderer.emit(key(cells[0].id, "ArrowDown"));
  expect(focused().at(-1)).toBe(cells[1].id);
  renderer.emit(key(cells[1].id, "ArrowUp"));
  expect(focused().at(-1)).toBe(cells[0].id);
  // Selection and pressed state are the same widget's in both views.
  renderer.emit(press(cells[2].id));
  expect(widgetKernel(cells[2]).state.semantics.pressed).toBe(true);
  pick("Icons");
  expect(widgetKernel(cells[2]).state.semantics.pressed).toBe(true);
  expect(widgetKernel(cells[0]).state.layout.width).toEqual({ unit: "px", value: 32 });
  expect(values.get("yore-tool-palette.test.tools.view")).toBe("icons");
});

test("a palette with no store shows the initial view and keeps no choice", () => {
  const bare = recordingEnvironment(320, true, { host: null });
  hosts.push(bare);
  const palette = new ToolPalette({ views: { persistKey: "test.tools", initial: "list" } }).groups([
    { items: [{ id: "a", icon: "pencil", label: "A" }] },
  ]);
  widgetKernel(palette).mount(bare.renderer, "root", bare.environment);
  const item = requiredFixtureValue(
    palette
      .viewMenu()
      .items()
      .find((i) => i.getText() === "Icons"),
    'a palette with no store shows the initial view and keeps no choice requires palette .viewMenu() .items() .find((i) => i.getText() === "Icons")',
  );
  expect(() => item.click()).not.toThrow();
  expect(values.size).toBe(0);
});

test("the stored view wins over the initial one; junk falls back", () => {
  memoryStore({ "yore-tool-palette.test.tools.view": "list" });
  expect(widgetKernel(setupViews().grids[0]).state.layout.columns).toBe(1);
  memoryStore({ "yore-tool-palette.test.tools.view": "tiles" });
  expect(widgetKernel(setupViews().grids[0]).state.layout.autoFillColumnWidth).toBe(32);
});

test("replacing the groups rebuilds the buttons and keeps the value and toggles", () => {
  const { palette, renderer } = setup();
  palette.groups([
    { items: [{ id: "fill", icon: "fill-half", label: "Fill" }] },
    { items: [{ kind: "toggle", id: "snap", icon: "grid-2x2", label: "Snap" }] },
  ]);
  palette.value("fill");
  palette.toggled("snap", true);
  const host = palette.childNodes[0];
  const fill = host.childNodes[0].childNodes[0];
  const snap = host.childNodes[1].childNodes[0].childNodes[0];
  expect(host.childNodes).toHaveLength(2);
  expect(widgetKernel(fill).state.semantics.pressed).toBe(true);
  expect(widgetKernel(fill).state.semantics.tabIndex).toBe(0);
  expect(widgetKernel(snap).state.semantics.pressed).toBe(true);
  expect(palette.isToggled("snap")).toBe(true);
  renderer.emit(key(fill.id, "ArrowRight"));
  expect(renderer.commands.filter((c) => c.type === "focus").at(-1)?.id).toBe(snap.id);
});

test("a palette that never locks has no lock border; bindLocked keeps following", () => {
  const { cells } = setup();
  expect(cells.every((cell) => !widgetKernel(cell).state.semantics.selected)).toBe(true);

  const locked = signal<Tool | null>(null);
  const palette = new ToolPalette<Tool>()
    .groups([
      {
        items: [
          { id: "pencil", icon: "pencil", label: "Pencil" },
          { id: "brush", icon: "paint-brush", label: "Brush" },
        ],
      },
    ])
    .bindLocked(locked);
  widgetKernel(palette).mount(new RecordingRenderer(), "root");
  const [pencil, brush] = palette.childNodes[0].childNodes[0].childNodes;
  locked.set("brush");
  expect(widgetKernel(brush).state.semantics.selected).toBe(true);
  locked.set("pencil");
  expect(widgetKernel(pencil).state.semantics.selected).toBe(true);
  expect(widgetKernel(brush).state.semantics.selected).toBe(false);
});

test("a cell claims only the keys it handles, so a tool's letter and Delete reach commands", () => {
  const { cells } = setup();
  for (const cell of cells) {
    expect(widgetKernel(cell).state.interactions.keyboard).toBe(true);
    const keys = widgetKernel(cell).state.interactions.localKeys ?? [];
    for (const handled of ["ArrowLeft", "ArrowDown", "Home", "End", "Enter", " "])
      expect(keys).toContain(handled);
    for (const other of ["o", "p", "Delete", "Backspace", "]", "g"])
      expect(keys).not.toContain(other);
  }
});

test("dragTools makes its tools toolkit drags carrying the tool; actions, toggles and drags:false stay put", () => {
  const { palette, cells } = setup();
  const draggable = () => cells.map((cell) => (cell as unknown as Box).isDraggable());
  expect(draggable()).toEqual([false, false, false, false, false, false, false]);
  palette.dragTools();
  expect(palette.isDragTools()).toBe(true);
  expect(draggable()).toEqual([true, true, true, true, true, false, false]);
  expect((cells[2] as unknown as Box).getDragData()).toEqual({ tool: "eraser" });
  palette.dragTools(false);
  expect(draggable().some(Boolean)).toBe(false);

  const pointer = new ToolPalette().dragTools().groups([
    {
      items: [
        { id: "pointer", icon: "cursor", label: "Pointer", drags: false },
        { id: "button", icon: "paint-brush", label: "Button" },
      ],
    },
  ]);
  pointer.mount(new RecordingRenderer(), "root");
  const faces = pointer.childNodes[0].childNodes[0].childNodes as unknown as Box[];
  expect(faces.map((face) => face.isDraggable())).toEqual([false, true]);
});
