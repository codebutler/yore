import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import type { WidgetEvent } from "../../../platform/renderer/types.ts";
import { Sheet, type SheetDocument } from "./sheet.ts";

const position = { col: 2, row: 3 };
const selection = { start: { col: 1, row: 1 }, end: position };
const NO_MODIFIERS = { shift: false, alt: false, ctrl: false, meta: false };

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function mounted(document?: SheetDocument) {
  const renderer = new RecordingRenderer();
  const sheet = new Sheet(document).editable(true);
  const seen: unknown[][] = [];
  sheet
    .onSelectionChange((change) => seen.push(["selection", change]))
    .onCellCommit((commit) => seen.push(["commit", commit]))
    .onCellResize((resize) => seen.push(["resize", resize]))
    .onImageAction((action) => seen.push(["image", action]))
    .onClear((clear) => seen.push(["clear", clear]))
    .onFill((fill) => seen.push(["fill", fill]))
    .onHistory((request) => {
      seen.push(["history", request.action]);
      request.preventDefault();
    });
  widgetKernel(sheet).mount(renderer, "sheet");
  const nodes = () => descendants(sheet);
  // The grid body: the scroller's one child.
  const scroller = requiredFixtureValue(
    nodes().find((node) => node.kind === "scroll-view"),
    'sdk/gui/internal/widgets/sheet.test.ts requires nodes().find((node) => node.kind === "scroll-view")',
  );
  const content = scroller.childNodes[0];
  const editor = requiredFixtureValue(
    nodes().find((node) => node.kind === "text-field"),
    'sdk/gui/internal/widgets/sheet.test.ts requires nodes().find((node) => node.kind === "text-field")',
  );
  const key = (name: string, modifiers: Partial<typeof NO_MODIFIERS> = {}, id = sheet.id) =>
    renderer.emit({
      type: "key",
      id,
      kind: "down",
      key: name,
      code: "",
      repeat: false,
      composing: false,
      modifiers: { ...NO_MODIFIERS, ...modifiers },
    });
  const pointer = (
    id: WidgetNode["id"],
    phase: "down" | "move" | "up",
    x: number,
    y: number,
    extra: { button?: number; shift?: boolean; bounds?: boolean } = {},
  ) =>
    renderer.emit({
      type: "pointer",
      id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: extra.button ?? 0,
      buttons: 1,
      clientX: x,
      clientY: y,
      movementX: 0,
      movementY: 0,
      pressure: 0.5,
      // The grid body sits at the window's origin, unscrolled.
      bounds: { left: 0, top: 0, right: 2116, bottom: 2222, width: 2116, height: 2222 },
      modifiers: { ...NO_MODIFIERS, shift: !!extra.shift },
    } satisfies WidgetEvent);
  const shownCells = () =>
    descendants(content)
      .filter((node) => node.kind === "text" && !widgetKernel(node).state.layout.hidden)
      .map((node) => widgetKernel(node).state.content.text);
  return { renderer, sheet, seen, nodes, scroller, content, editor, key, pointer, shownCells };
}

test("Sheet keeps copies of its document and view state, and renders no capability kind", () => {
  const document = {
    version: 1,
    cells: { A1: { v: "hello" } },
    cols: { A: 96 },
    rows: {},
    images: [],
  };
  const sheet = new Sheet(document).activeCell(position).selection(selection).editable(true);
  expect(widgetKernel(sheet).snapshot().kind).toBe("box");
  document.cells.A1.v = "changed outside";
  position.col = 9;
  expect(sheet.getDocument().cells.A1.v).toBe("hello");
  expect(sheet.getActiveCell()).toEqual({ col: 2, row: 3 });
  expect(sheet.getSelection()).toEqual({ start: { col: 1, row: 1 }, end: { col: 2, row: 3 } });
  expect(sheet.isEditable()).toBe(true);
  position.col = 2;
});

test("only the cells in view are widgets, and they show the document", () => {
  const cells: Record<string, { v: string | number; fmt?: "currency" }> = {};
  for (let row = 1; row <= 100; row++) cells[`A${String(row)}`] = { v: `r${String(row)}` };
  cells.B1 = { v: 3.5, fmt: "currency" };
  const { shownCells, scroller, renderer } = mounted({
    version: 1,
    cells,
    cols: {},
    rows: {},
    images: [],
  });
  renderer.emit({ type: "resize", id: scroller.id, width: 300, height: 110 } as WidgetEvent);
  const first = shownCells();
  // 300×110 shows ~4 columns and 5 rows; with two more each side that is 6×7.
  expect(first.length).toBeLessThanOrEqual(6 * 7 + 1);
  expect(first).toContain("r1");
  expect(first).toContain("$3.50");
  expect(first).not.toContain("r50");
  renderer.emit({
    type: "scroll",
    id: scroller.id,
    left: 0,
    top: 49 * 22,
    width: 2116,
    height: 2200,
  } as WidgetEvent);
  const scrolled = shownCells();
  expect(scrolled).toContain("r50");
  expect(scrolled).not.toContain("r1");
  expect(scrolled.length).toBeLessThanOrEqual(6 * 10);
});

test("keys move and extend the selection, edit, clear and ask for undo", () => {
  const { sheet, seen, key, editor } = mounted({
    version: 1,
    cells: { B2: { f: "=1+1", v: 2 } },
    cols: {},
    rows: {},
    images: [],
  });
  key("ArrowRight");
  key("ArrowDown");
  expect(sheet.getActiveCell()).toEqual({ col: 2, row: 2 });
  key("ArrowDown", { shift: true });
  expect(sheet.getSelection()).toEqual({ start: { col: 2, row: 2 }, end: { col: 2, row: 3 } });
  expect(key("Delete")).toEqual({ type: "consume" });
  expect(seen.at(-1)).toEqual([
    "clear",
    { selection: { start: { col: 2, row: 2 }, end: { col: 2, row: 3 } } },
  ]);
  // F2 edits what the active cell holds (its formula); Escape leaves it unchanged.
  key("F2");
  expect(widgetKernel(editor).state.layout.hidden).toBeFalsy();
  expect(widgetKernel(editor).state.control.value).toBe("=1+1");
  key("Escape", {}, editor.id);
  expect(widgetKernel(editor).state.layout.hidden).toBe(true);
  expect(seen.some(([type]) => type === "commit")).toBe(false);
  // Typing starts an edit with the key; Enter commits and moves down.
  key("7");
  expect(widgetKernel(editor).state.control.value).toBe("7");
  key("Enter", {}, editor.id);
  expect(seen.find(([type]) => type === "commit")).toEqual([
    "commit",
    { position: { col: 2, row: 2 }, text: "7" },
  ]);
  expect(sheet.getActiveCell()).toEqual({ col: 2, row: 3 });
  expect(key("z", { ctrl: true })).toEqual({ type: "consume" });
  expect(seen.at(-1)).toEqual(["history", "undo"]);
});

test("pointer presses select, drags select a block, and the fill handle fills along one axis", () => {
  const { sheet, seen, pointer, content, nodes } = mounted();
  // B3 is at 80..160 × 44..66 in the grid body.
  pointer(content.id, "down", 100, 50);
  expect(sheet.getActiveCell()).toEqual({ col: 2, row: 3 });
  pointer(content.id, "move", 250, 100);
  pointer(content.id, "up", 250, 100);
  expect(sheet.getSelection()).toEqual({ start: { col: 2, row: 3 }, end: { col: 4, row: 5 } });
  pointer(content.id, "down", 300, 50, { shift: true });
  expect(sheet.getSelection()).toEqual({ start: { col: 2, row: 3 }, end: { col: 4, row: 3 } });
  // A secondary press inside the selection keeps it.
  pointer(content.id, "down", 250, 50, { button: 2 });
  expect(sheet.getSelection()).not.toBeNull();

  pointer(content.id, "down", 100, 50);
  pointer(content.id, "up", 100, 50);
  const fillHandle = requiredFixtureValue(
    nodes().find(
      (node) => node.kind === "box" && widgetKernel(node).state.paint.cursor === "crosshair",
    ),
    'pointer presses select, drags select a block, and the fill handle fills along one axis requires nodes().find( (node) => node.kind === "box" && widgetKernel(node).state.paint.cursor === "crosshair"',
  );
  pointer(fillHandle.id, "down", 160, 66);
  pointer(content.id, "move", 110, 200);
  pointer(content.id, "up", 110, 200);
  expect(seen.at(-1)).toEqual([
    "fill",
    {
      origin: { col: 2, row: 3 },
      selection: { start: { col: 2, row: 3 }, end: { col: 2, row: 10 } },
    },
  ]);
});

test("a header grip drag resizes its column; an image drag moves it", () => {
  const { seen, pointer, nodes } = mounted({
    version: 1,
    cells: {},
    cols: {},
    rows: {},
    images: [
      {
        id: "logo",
        kind: "markup",
        anchor: { col: 2, row: 2, dx: 4, dy: 4 },
        w: 40,
        h: 30,
        markup: "<svg xmlns='http://www.w3.org/2000/svg'/>",
      },
    ],
  });
  const grip = requiredFixtureValue(
    nodes().find(
      (node) => node.kind === "box" && widgetKernel(node).state.paint.cursor === "col-resize",
    ),
    'a header grip drag resizes its column; an image drag moves it requires nodes().find( (node) => node.kind === "box" && widgetKernel(node).state.paint.cursor === "col-resize',
  );
  pointer(grip.id, "down", 78, 10);
  pointer(grip.id, "move", 98, 10);
  pointer(grip.id, "up", 98, 10);
  expect(seen.at(-1)).toEqual(["resize", { axis: "column", index: 1, size: 100 }]);

  const image = requiredFixtureValue(
    nodes().find((node) => node.kind === "image"),
    'a header grip drag resizes its column; an image drag moves it requires nodes().find((node) => node.kind === "image")',
  );
  expect(widgetKernel(image).state.content.imageSource).toStartWith("data:image/svg+xml,");
  pointer(image.id, "down", 90, 30);
  expect(seen.at(-1)).toEqual(["image", { type: "select", imageId: "logo" }]);
  pointer(image.id, "move", 130, 52);
  pointer(image.id, "up", 130, 52);
  expect(seen.at(-1)).toEqual([
    "image",
    { type: "move", imageId: "logo", anchor: { col: 2, row: 3, dx: 44, dy: 4 } },
  ]);
});

test("a retained image follows its record's description", () => {
  const image = (alt: string) => ({
    id: "logo",
    kind: "image" as const,
    anchor: { col: 1, row: 1 },
    w: 20,
    h: 20,
    src: "data:image/png;base64,AA==",
    alt,
  });
  const document = (alt: string) => ({
    version: 1,
    cells: {},
    cols: {},
    rows: {},
    images: [image(alt)],
  });
  const { sheet, nodes } = mounted(document("Logo"));
  const picture = () =>
    requiredFixtureValue(
      nodes().find((node) => node.kind === "image"),
      'a retained image follows its record\'s description requires nodes().find((node) => node.kind === "image")',
    );
  const first = picture();
  expect(widgetKernel(first).state.content.imageAlt).toBe("Logo");
  sheet.document(document("Company logo"));
  expect(picture()).toBe(first);
  expect(widgetKernel(picture()).state.content.imageAlt).toBe("Company logo");
});

test("what is typed in a cell stays when the document changes, and goes along with the cell", () => {
  const sheetWith = (cells: SheetDocument["cells"]): SheetDocument => ({
    version: 1,
    cells,
    cols: {},
    rows: {},
    images: [],
  });
  const { renderer, sheet, seen, key, editor } = mounted(sheetWith({ A1: { v: "one" } }));
  const field = () => widgetKernel(editor).state;
  const commits = () => seen.filter(([type]) => type === "commit").map(([, commit]) => commit);
  key("n");
  renderer.emit({ type: "input", id: editor.id, value: "new" });
  const top = field().layout.top;

  // Somebody else writes elsewhere, then inserts a row before this one.
  sheet
    .document(sheetWith({ A1: { v: "one" }, C3: { v: "theirs" } }))
    .activeCell({ col: 1, row: 1 });
  expect([sheet.isEditing(), field().control.value, field().layout.top]).toEqual([
    true,
    "new",
    top,
  ]);
  sheet
    .document(sheetWith({ A2: { v: "one" }, C4: { v: "theirs" } }))
    .activeCell({ col: 1, row: 2 });
  expect([sheet.isEditing(), field().control.value]).toEqual([true, "new"]);
  expect(field().layout.top).not.toEqual(top);
  key("Enter", {}, editor.id);
  expect(commits()).toEqual([{ position: { col: 1, row: 2 }, text: "new" }]);

  // An edit in which nothing was typed does not undo what somebody else wrote there.
  sheet.document(sheetWith({ A3: { v: "old" } }));
  key("F2");
  sheet.document(sheetWith({ A3: { v: "theirs" } }));
  key("Enter", {}, editor.id);
  expect(commits()).toHaveLength(1);
  expect(sheet.isEditing()).toBe(false);
});

test("a cell beyond the usual rows is shown and can be reached", () => {
  const { sheet, key } = mounted({
    version: 1,
    cells: { A101: { v: "last" } },
    cols: {},
    rows: {},
    images: [],
  });
  key("ArrowDown", { ctrl: true });
  expect(sheet.getActiveCell()).toEqual({ col: 1, row: 101 });
  key("ArrowDown");
  expect(sheet.getActiveCell()).toEqual({ col: 1, row: 101 });
});
