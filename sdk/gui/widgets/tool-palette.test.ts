import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { signal } from "../reactive.ts";
import type { WidgetEvent, WidgetId } from "../../platform/renderer/types.ts";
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
  const tools: ToolPaletteItem<Tool>[] = [
    { id: "pencil", icon: "pencil", label: "Pencil", shortcut: "P" },
    { id: "brush", icon: "paint-brush", label: "Brush" },
    { id: "eraser", icon: "paint-eraser", label: "Eraser" },
    { id: "fill", icon: "fill-half", label: "Fill" },
    { id: "line", icon: "paint-line", label: "Line" },
  ];
  const extras: ToolPaletteItem<Tool>[] = [
    {
      kind: "action",
      id: "place",
      icon: "image",
      label: "Place image",
      onPress: () => log.push("place"),
    },
    {
      kind: "toggle",
      id: "snap",
      icon: "grid-2x2",
      label: "Snap",
      pressed: snap,
      onToggle: () => {
        log.push("snap");
        snap.set(!snap.get());
      },
    },
  ];
  const palette = new ToolPalette<Tool>({
    groups: [tools, extras],
    value,
    onPick: (tool) => {
      log.push(`pick:${tool}`);
      value.set(tool);
    },
  });
  const renderer = new RecordingRenderer();
  palette.mount(renderer, "root");
  // Cells in document order: the first group's grid, then the second group's
  // rule → grid.
  const firstGrid = palette.childNodes[0];
  const secondGrid = palette.childNodes[1].childNodes[0];
  const cells = [...firstGrid.childNodes, ...secondGrid.childNodes];
  const focused = () =>
    renderer.commands.filter((command) => command.type === "focus").map((command) => command.id);
  const stops = () => cells.map((cell) => cell.state.semantics.tabIndex);
  return { value, snap, log, palette, renderer, cells, focused, stops };
}

test("the palette is a labelled vertical toolbar sized from its columns", () => {
  const { palette, cells } = setup();
  expect(palette.state.semantics.role).toBe("toolbar");
  expect(palette.state.semantics.orientation).toBe("vertical");
  expect(palette.state.semantics.label).toBe("Tools");
  // 2 × 32px cells + a 2px gap + 2 × 4px padding + 2 × 1px border = Brush's 76.
  expect(palette.state.layout.width).toEqual({ unit: "px", value: 76 });
  expect(cells).toHaveLength(7);
  expect(cells.every((cell) => cell.state.semantics.role === "button")).toBe(true);
});

test("tooltips carry the shortcut hint; the accessible name is the bare label", () => {
  const { cells } = setup();
  expect(cells[0].state.content.tooltip).toBe("Pencil (P)");
  expect(cells[0].state.semantics.label).toBe("Pencil");
  expect(cells[1].state.content.tooltip).toBe("Brush");
});

test("the value signal drives the pressed face; the widget never self-selects", () => {
  const { value, cells } = setup();
  expect(cells.map((cell) => cell.state.semantics.pressed)).toEqual([
    true,
    false,
    false,
    false,
    false,
    undefined,
    false,
  ]);
  value.set("fill");
  expect(cells[0].state.semantics.pressed).toBe(false);
  expect(cells[3].state.semantics.pressed).toBe(true);

  const inert = signal<Tool>("pencil");
  const palette = new ToolPalette<Tool>({
    groups: [[{ id: "brush", icon: "paint-brush", label: "Brush" }]],
    value: inert,
    onPick: () => {},
  });
  const renderer = new RecordingRenderer();
  palette.mount(renderer, "root");
  renderer.emit(press(palette.childNodes[0].childNodes[0].id));
  expect(inert.get()).toBe("pencil");
});

test("a click picks a tool, runs an action, flips a toggle", () => {
  const { renderer, cells, log, snap } = setup();
  renderer.emit(press(cells[2].id));
  renderer.emit(press(cells[5].id));
  renderer.emit(press(cells[6].id));
  expect(log).toEqual(["pick:eraser", "place", "snap"]);
  expect(snap.get()).toBe(true);
  expect(cells[6].state.semantics.pressed).toBe(true);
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
  const value = signal("pencil");
  const shown = signal(false);
  const extra = new Box();
  const palette = new ToolPalette({
    groups: [[{ id: "pencil", icon: "pencil", label: "Pencil" }]],
    value,
    onPick: () => {},
  }).options(extra, { visible: shown });
  const renderer = new RecordingRenderer();
  palette.mount(renderer, "root");
  const slot = palette.childNodes[1];
  expect(slot.childNodes[0]).toBe(extra);
  expect(slot.state.paint.borderTop).toBeDefined();
  expect(slot.state.layout.hidden).toBe(true);
  shown.set(true);
  expect(slot.state.layout.hidden).toBe(false);
});

test("a group can carry its own selection set and hide out of the keyboard order", () => {
  const tool = signal("pointer");
  const paintTool = signal("pencil");
  const painting = signal(false);
  const log: string[] = [];
  const palette = new ToolPalette({
    groups: [
      [
        { id: "pointer", icon: "cursor", label: "Pointer" },
        { id: "paint", icon: "edit", label: "Paint" },
      ],
      {
        items: [
          { id: "pencil", icon: "pencil", label: "Pencil" },
          { id: "brush", icon: "brush", label: "Brush" },
        ],
        value: paintTool,
        onPick: (id) => log.push(`paint:${id}`),
        visible: painting,
      },
    ],
    value: tool,
    onPick: (id) => {
      log.push(`tool:${id}`);
      tool.set(id);
    },
  });
  const renderer = new RecordingRenderer();
  palette.mount(renderer, "root");
  const group = palette.childNodes[1];
  const [pointer, paint] = palette.childNodes[0].childNodes;
  const [pencil, brush] = group.childNodes[0].childNodes;
  const focused = () =>
    renderer.commands.filter((command) => command.type === "focus").map((command) => command.id);

  // The sub-set is pressed against its own value, independently.
  expect(pointer.state.semantics.pressed).toBe(true);
  expect(pencil.state.semantics.pressed).toBe(true);
  expect(brush.state.semantics.pressed).toBe(false);

  // Hidden: the group (rule included) is gone and the keyboard skips it.
  expect(group.state.layout.hidden).toBe(true);
  renderer.emit(key(paint.id, "ArrowDown"));
  renderer.emit(key(paint.id, "End"));
  expect(focused()).toEqual([]);

  // Shown: it joins the order, and a pick routes to its own handler.
  renderer.emit(press(paint.id));
  painting.set(true);
  expect(group.state.layout.hidden).toBe(false);
  renderer.emit(key(paint.id, "ArrowDown"));
  expect(focused()).toEqual([brush.id]);
  renderer.emit(key(brush.id, "Enter"));
  expect(log).toEqual(["tool:paint", "paint:brush"]);
  expect(tool.get()).toBe("paint");

  // Hiding the group again moves the tab stop back to the active main tool.
  painting.set(false);
  expect(paint.state.semantics.tabIndex).toBe(0);
  expect(brush.state.semantics.tabIndex).toBe(-1);
});

test("a double-click on a main tool reports onLock after its pick; locked paints a border", () => {
  const value = signal<Tool>("pencil");
  const locked = signal<Tool | null>(null);
  const log: string[] = [];
  const palette = new ToolPalette<Tool>({
    groups: [
      [
        { id: "pencil", icon: "pencil", label: "Pencil" },
        { id: "brush", icon: "paint-brush", label: "Brush" },
      ],
    ],
    value,
    locked,
    onPick: (tool) => log.push(`pick:${tool}`),
    onLock: (tool) => {
      log.push(`lock:${tool}`);
      locked.set(tool);
    },
  });
  const renderer = new RecordingRenderer();
  palette.mount(renderer, "root");
  const brush = palette.childNodes[0].childNodes[1];
  renderer.emit(press(brush.id));
  renderer.emit({ ...press(brush.id), clickCount: 2 });
  expect(log).toEqual(["pick:brush", "pick:brush", "lock:brush"]);
  expect(brush.state.semantics.selected).toBe(true);
  expect(palette.childNodes[0].childNodes[0].state.semantics.selected).toBeFalsy();
});

test("without onLock a double-click is just two picks", () => {
  const { renderer, cells, log } = setup();
  renderer.emit(press(cells[1].id));
  renderer.emit({ ...press(cells[1].id), clickCount: 2 });
  expect(log).toEqual(["pick:brush", "pick:brush"]);
});
