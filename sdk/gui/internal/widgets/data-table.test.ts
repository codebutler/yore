import { expect, test } from "bun:test";
import type { KeyInput } from "../../../platform/keyboard.ts";
import { RecordingRenderer, WidgetNode } from "../../widget-kernel.ts";
import { Button } from "./button.ts";
import { DataTable } from "./data-table.ts";

interface Row {
  readonly name: string;
}

const rows: readonly Row[] = [{ name: "Zulu" }, { name: "Alpha" }];

test("DataTable row adapters expose configured widgets and visible indices after sorting", () => {
  const configured: Array<{ row: Row; index: number }> = [];
  const table = new DataTable<Row>()
    .columns([{ id: "name", header: "Name", accessor: (row) => row.name }])
    .data(rows)
    .configureRow((row, index, widget) => {
      configured.push({ row, index });
      widget.semantics({ label: row.name });
    });

  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "root");
  const renderedTable = table.childNodes[0];
  const header = renderedTable?.childNodes[0]?.childNodes[0]?.childNodes[0];
  expect(header).toBeDefined();
  renderer.emit({
    type: "press",
    id: header!.id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });

  const context: Array<{ row: Row; index: number; x: number; y: number; shift: boolean }> = [];
  table.onRowContextMenu((row, index, info) =>
    context.push({ row, index, x: info.x, y: info.y, shift: info.modifiers.shift }),
  );
  const sortedRenderedTable = table.childNodes[0];
  const sortedBody = sortedRenderedTable?.childNodes[1];
  const alpha = sortedBody?.childNodes[0];
  expect(alpha).toBeDefined();
  renderer.emit({
    type: "context-press",
    id: alpha!.id,
    clientX: 42,
    clientY: 24,
    modifiers: { shift: true, alt: false, ctrl: false, meta: true },
  });

  expect(context).toEqual([{ row: rows[1], index: 0, x: 42, y: 24, shift: true }]);
  expect(configured.some((entry) => entry.row === rows[1] && entry.index === 0)).toBe(true);
  mounted.dispose();
});

test("DataTable invokes its empty context adapter with coordinates and modifiers", () => {
  const calls: Array<{ x: number; y: number; meta: boolean }> = [];
  const table = new DataTable<Row>()
    .columns([{ id: "name", header: "Name", accessor: (row) => row.name }])
    .onEmptyContextMenu((info) => calls.push({ x: info.x, y: info.y, meta: info.modifiers.meta }));
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "root");
  const body = table.childNodes[0]?.childNodes[1];
  renderer.emit({
    type: "context-press",
    id: body!.id,
    clientX: 8,
    clientY: 9,
    modifiers: { shift: false, alt: false, ctrl: false, meta: true },
  });
  expect(calls).toEqual([{ x: 8, y: 9, meta: true }]);
  mounted.dispose();
});

test("DataTable leaves context presses unhandled without an adapter", () => {
  const table = new DataTable<Row>()
    .columns([{ id: "name", header: "Name", accessor: (row) => row.name }])
    .data(rows);
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "root");
  const row = table.childNodes[0]?.childNodes[1]?.childNodes[0];

  expect(
    renderer.emit({
      type: "context-press",
      id: row!.id,
      clientX: 4,
      clientY: 5,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    }),
  ).toEqual({ type: "ignored" });
  mounted.dispose();
});

test("DataTable opens a row on double-click even when the click handler re-renders", () => {
  const opened: Row[] = [];
  const table = new DataTable<Row>()
    .columns([{ id: "name", header: "Name", accessor: (row) => row.name }])
    .data(rows);
  // Filer's selection handler: every click refreshes, rebuilding the rows.
  table.onRowClick(() => table.refresh()).onRowDblClick((row) => opened.push(row));
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "root");
  const press = (clickCount: number) => {
    const row = table.childNodes[0]?.childNodes[1]?.childNodes[0];
    expect(row).toBeDefined();
    renderer.emit({
      type: "press",
      id: row!.id,
      button: 0,
      clientX: 10,
      clientY: 40,
      clickCount,
      bounds: { left: 0, top: 30, right: 100, bottom: 60, width: 100, height: 30 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  };
  press(1);
  expect(opened).toEqual([]);
  press(2);
  expect(opened).toEqual([rows[0]]);
  // Widget.onDoubleClick fires for every clickCount > 1, so a triple-click
  // opens the row as well.
  press(3);
  expect(opened).toEqual([rows[0], rows[0]]);
  mounted.dispose();
});

// ── Keyboard: one Tab stop, roving selection (#1044's list contract) ──────

const key = (
  value: string,
  modifiers: Partial<Record<"shift" | "ctrl", boolean>> = {},
): KeyInput => ({
  kind: "down",
  key: value,
  code: value,
  keyCode: value === "Tab" ? 9 : 0,
  location: 0,
  repeat: false,
  shift: modifiers.shift ?? false,
  alt: false,
  ctrl: modifiers.ctrl ?? false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
});

const letters: readonly Row[] = ["Delta", "Alpha", "Charlie", "Bravo", "Echo"].map((name) => ({
  name,
}));

/** A Filer-shaped consumer: the app owns the selection, marks it through
 *  rowClass, and refreshes the table (rebuilding every row) on each click. */
function keyFixture(options: { multi?: boolean; selection?: boolean; actions?: boolean } = {}) {
  const selected = new Set<Row>();
  let anchor: Row | null = null;
  const clicks: Array<{ name: string; shift: boolean }> = [];
  const opened: string[] = [];
  const table = new DataTable<Row>()
    .columns([{ id: "name", header: "Name", sortable: true, accessor: (row) => row.name }])
    .data(letters);
  if (options.actions !== false) {
    table
      .onRowClick((row, _index, info) => {
        clicks.push({ name: row.name, shift: info.shift });
        if (options.selection === false) return;
        const order = table.visibleRows();
        if (info.shift && anchor) {
          const [a, b] = [order.indexOf(anchor), order.indexOf(row)].sort((x, y) => x - y);
          selected.clear();
          for (const value of order.slice(a, b + 1)) selected.add(value);
        } else {
          selected.clear();
          selected.add(row);
          anchor = row;
        }
        table.refresh();
      })
      .onRowDblClick((row) => opened.push(row.name));
  }
  if (options.selection !== false)
    table.rowClass((row) => (selected.has(row) ? "is-selected" : null));
  if (options.multi) table.multiSelect();
  const renderer = new RecordingRenderer();
  const before = new WidgetNode("button");
  const after = new WidgetNode("button");
  const mounted = new WidgetNode("column")
    .append(before)
    .append(table)
    .append(after)
    .mount(renderer, "window");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  const press = (value: string, modifiers: Partial<Record<"shift" | "ctrl", boolean>> = {}) =>
    inputs.key(key(value, modifiers));
  const bodyRow = (index: number) => table.childNodes[0]!.childNodes[1]!.childNodes[index]!;
  const focusIds = () => renderer.commands.filter((c) => c.type === "focus").map((c) => c.id);
  const scrolled = () =>
    renderer.commands.filter((c) => c.type === "scroll-into-view").map((c) => c.id);
  const names = () => [...selected].map((row) => row.name);
  return {
    table,
    before,
    after,
    mounted,
    inputs,
    press,
    bodyRow,
    focusIds,
    scrolled,
    renderer,
    clicks,
    opened,
    names,
  };
}

test("DataTable is one Tab stop; its rows are not", () => {
  const { table, before, after, mounted, inputs, press, focusIds } = keyFixture();
  inputs.observeFocus({ id: before.id, focused: true });
  press("Tab");
  inputs.observeFocus({ id: table.id, focused: true });
  press("Tab");
  inputs.observeFocus({ id: after.id, focused: true });
  press("Tab", { shift: true });
  expect(focusIds()).toEqual([table.id, after.id, table.id]);
  expect(table.state.semantics.role).toBe("grid");
  mounted.dispose();
});

test("DataTable navigation keys report rows through onRowClick and reveal them", () => {
  const { table, mounted, inputs, press, bodyRow, scrolled, clicks } = keyFixture();
  inputs.observeFocus({ id: table.id, focused: true });
  expect(press("ArrowDown")).toMatchObject({ handled: true, nativeDefault: "suppress" });
  press("ArrowDown");
  press("End");
  press("ArrowDown");
  press("Home");
  press("ArrowUp");
  // The clamped presses at either end report nothing.
  expect(clicks.map((click) => click.name)).toEqual(["Delta", "Alpha", "Echo", "Delta"]);
  // Each click refreshed the table; the reveal targets the rebuilt row.
  expect(scrolled().at(-1)).toBe(bodyRow(0).id);
  expect(bodyRow(0).state.semantics.selected).toBe(true);
  expect(bodyRow(1).state.semantics.selected).toBe(false);
  mounted.dispose();
});

test("DataTable keys continue from a clicked row and follow the sorted order", () => {
  const { table, mounted, press, bodyRow, renderer, clicks } = keyFixture();
  const emitPress = (id: number) =>
    renderer.emit({
      type: "press",
      id,
      button: 0,
      clientX: 10,
      clientY: 10,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  // Sort by name, then click "Bravo" (the second row).
  emitPress(table.childNodes[0]!.childNodes[0]!.childNodes[0]!.childNodes[0]!.id);
  emitPress(bodyRow(1).id);
  // The click focused the table so the keys land here.
  expect(renderer.commands.filter((c) => c.type === "focus").map((c) => c.id)).toEqual([table.id]);
  renderer.mounts[0].inputs.observeFocus({ id: table.id, focused: true });
  press("ArrowDown");
  press("ArrowDown");
  expect(clicks.map((click) => click.name)).toEqual(["Bravo", "Charlie", "Delta"]);
  mounted.dispose();
});

test("DataTable Enter does what a double-click does", () => {
  const { table, mounted, inputs, press, clicks, opened } = keyFixture();
  inputs.observeFocus({ id: table.id, focused: true });
  expect(press("Enter").response).toEqual({ type: "ignored" });
  press("ArrowDown");
  press("ArrowDown");
  expect(press("Enter")).toMatchObject({ handled: true });
  expect(opened).toEqual(["Alpha"]);
  // Enter does not re-report the row as a click.
  expect(clicks.map((click) => click.name)).toEqual(["Delta", "Alpha"]);
  mounted.dispose();
});

test("DataTable onKeys callbacks win over its navigation", () => {
  const { table, mounted, inputs, press, clicks } = keyFixture();
  const seen: string[] = [];
  table.onKeys((value, preventDefault) => {
    seen.push(value);
    if (value === "ArrowDown") preventDefault();
  });
  inputs.observeFocus({ id: table.id, focused: true });
  expect(press("ArrowDown").response).toEqual({ type: "prevent-default" });
  press("End");
  expect(seen).toEqual(["ArrowDown", "End"]);
  expect(clicks.map((click) => click.name)).toEqual(["Echo"]);
  mounted.dispose();
});

test("DataTable leaves chords, and Shift without multiSelect, to the window", () => {
  const { table, mounted, inputs, press, clicks } = keyFixture();
  inputs.observeFocus({ id: table.id, focused: true });
  expect(press("ArrowDown", { shift: true }).response).toEqual({ type: "ignored" });
  expect(press("ArrowDown", { ctrl: true }).response).toEqual({ type: "ignored" });
  expect(press(" ").response).toEqual({ type: "ignored" });
  expect(clicks).toEqual([]);
  mounted.dispose();
});

test("DataTable multiSelect reports Shift+navigation as a Shift-click", () => {
  const { table, mounted, inputs, press, clicks, names } = keyFixture({ multi: true });
  inputs.observeFocus({ id: table.id, focused: true });
  press("ArrowDown");
  press("ArrowDown", { shift: true });
  press("ArrowDown", { shift: true });
  expect(names()).toEqual(["Delta", "Alpha", "Charlie"]);
  press("ArrowUp", { shift: true });
  expect(names()).toEqual(["Delta", "Alpha"]);
  press("End", { shift: true });
  expect(names()).toEqual(["Delta", "Alpha", "Charlie", "Bravo", "Echo"]);
  // A plain key at the end still collapses the range to the end row.
  press("ArrowDown");
  expect(names()).toEqual(["Echo"]);
  expect(clicks.map((click) => click.shift)).toEqual([false, true, true, true, true, false]);
  mounted.dispose();
});

test("DataTable pages by the rows that fit under its sticky header", () => {
  const { table, mounted, inputs, press, renderer, clicks } = keyFixture();
  inputs.observeFocus({ id: table.id, focused: true });
  press("Home");
  const rect = (height: number) => ({
    type: "rect" as const,
    rect: { left: 0, top: 0, right: 100, bottom: height, width: 100, height },
  });
  // 80px viewport, a 20px header and 20px rows: three rows a page.
  renderer.commandResults.push(rect(80), rect(20), rect(20));
  press("PageDown");
  expect(clicks.map((click) => click.name)).toEqual(["Delta", "Bravo"]);
  mounted.dispose();
});

test("DataTable without a selection moves a cursor ring and Enter activates", () => {
  const { table, mounted, inputs, press, bodyRow, clicks } = keyFixture({ selection: false });
  // wire's browse window: a click opens the row, there is no dblclick action.
  const activated: string[] = [];
  const bare = new DataTable<Row>()
    .columns([{ id: "name", header: "Name", accessor: (row) => row.name }])
    .data(letters)
    .onRowClick((row) => activated.push(row.name));
  const renderer = new RecordingRenderer();
  const bareMount = new WidgetNode("column").append(bare).mount(renderer, "window");
  const bareInputs = renderer.mounts[0].inputs;
  bareInputs.observeFocus({ id: bare.id, focused: true });
  bareInputs.key(key("ArrowDown"));
  bareInputs.key(key("ArrowDown"));
  expect(activated).toEqual([]);
  const ringed = bare.childNodes[0]!.childNodes[1]!.childNodes[1]!;
  expect(ringed.state.paint.outline).toMatchObject({ pattern: "dashed" });
  bareInputs.key(key("Enter"));
  expect(activated).toEqual(["Alpha"]);
  bareInputs.observeFocus({ id: bare.id, focused: false });
  expect(ringed.state.paint.outline).toBeUndefined();
  bareMount.dispose();

  // With a dblclick action, Enter prefers it; arrows still report nothing.
  inputs.observeFocus({ id: table.id, focused: true });
  press("ArrowDown");
  expect(bodyRow(0).state.paint.outline).toMatchObject({ pattern: "dashed" });
  expect(clicks).toEqual([]);
  mounted.dispose();
});

test("DataTable with no row actions leaves the keys to the browser", () => {
  const { table, mounted, inputs, press, bodyRow, renderer } = keyFixture({ actions: false });
  renderer.emit({
    type: "press",
    id: bodyRow(1).id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  inputs.observeFocus({ id: table.id, focused: true });
  for (const value of ["ArrowDown", "End", "PageDown", "Enter"])
    expect(press(value).response).toEqual({ type: "ignored" });
  // A read-only table is still one Tab stop, but shows no row cursor.
  expect(bodyRow(1).state.paint.outline).toBeUndefined();
  mounted.dispose();
});

test("DataTable keeps the keys when a refresh disposes a focused cell widget", () => {
  // Internals' Processes table: a Quit button per row, data re-set every second.
  const table = new DataTable<Row>()
    .columns([
      { id: "name", header: "Name", accessor: (row) => row.name },
      { id: "act", header: "", accessor: () => "", cell: () => new Button("Quit") },
    ])
    .data(letters);
  const renderer = new RecordingRenderer();
  const before = new WidgetNode("button");
  const mounted = new WidgetNode("column").append(before).append(table).mount(renderer, "window");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  const focusIds = () => renderer.commands.filter((c) => c.type === "focus").map((c) => c.id);
  const quit = () =>
    table.childNodes[0]!.childNodes[1]!.childNodes[0]!.childNodes[1]!.childNodes[0]!;
  inputs.observeFocus({ id: table.id, focused: true });
  inputs.key(key("Tab"));
  const first = quit();
  expect(focusIds().at(-1)).toBe(first.id);
  inputs.observeFocus({ id: first.id, focused: true });
  table.data(letters.map((row) => ({ ...row })));
  expect(focusIds().at(-1)).toBe(table.id);
  // A refresh while the table itself (not a cell) holds focus issues nothing.
  inputs.observeFocus({ id: table.id, focused: true });
  const count = focusIds().length;
  table.refresh();
  expect(focusIds().length).toBe(count);
  mounted.dispose();
});
