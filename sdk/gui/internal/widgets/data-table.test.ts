import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { optionalTestKernel } from "../test-widget-node.ts";
import { TestWidgetNode } from "../test-widget-node.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import type { KeyInput } from "../../../platform/keyboard.ts";
import { RecordingRenderer, WidgetNode } from "../../widget-kernel.ts";
import { Button } from "./button.ts";
import { Input } from "./input.ts";
import { DataTable, type DataTableRow } from "./data-table.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { memoryWidgetState } from "../host-services.ts";
import { itemAt } from "../../../std/array.ts";

const NAME = [{ id: "name", header: "Name" }] as const;
const named = (names: readonly string[], selected: ReadonlySet<string> = new Set()) =>
  names.map((name): DataTableRow => ({ id: name, cells: [name], selected: selected.has(name) }));
const rows = named(["Zulu", "Alpha"]);

test("DataTable row adapters expose configured widgets and ids after sorting", () => {
  const configured: string[] = [];
  const table = new DataTable().columns([...NAME]).data(rows);
  table.onRowBuilt((id) => {
    configured.push(id);
    widgetKernel(
      requiredFixtureValue(
        table.rowWidget(id),
        "DataTable row adapters expose configured widgets and ids after sorting requires table.rowWidget(id)",
      ),
    ).semantics({ label: id });
  });

  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  const renderedTable = itemAt(table.childNodes, 0);
  const header = renderedTable?.childNodes[0]?.childNodes[0]?.childNodes[0];
  expect(header).toBeDefined();
  renderer.emit({
    type: "press",
    id: header.id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });

  const context: Array<{ id: string; x: number; y: number; shift: boolean }> = [];
  table.onRowContextMenu((info) =>
    context.push({ id: info.id, x: info.x, y: info.y, shift: info.modifiers.shift }),
  );
  const sortedRenderedTable = itemAt(table.childNodes, 0);
  const sortedBody = sortedRenderedTable?.childNodes[1];
  const alpha = sortedBody?.childNodes[0];
  expect(alpha).toBeDefined();
  renderer.emit({
    type: "context-press",
    id: alpha.id,
    clientX: 42,
    clientY: 24,
    modifiers: { shift: true, alt: false, ctrl: false, meta: true },
  });

  expect(context).toEqual([{ id: "Alpha", x: 42, y: 24, shift: true }]);
  expect(configured).toContain("Alpha");
  expect(table.visibleRowIds()).toEqual(["Alpha", "Zulu"]);
  mounted.dispose();
});

test("DataTable invokes its empty context adapter with coordinates and modifiers", () => {
  const calls: Array<{ x: number; y: number; meta: boolean }> = [];
  const table = new DataTable()
    .columns([...NAME])
    .onEmptyContextMenu((info) => calls.push({ x: info.x, y: info.y, meta: info.modifiers.meta }));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  const body = table.childNodes[0]?.childNodes[1];
  renderer.emit({
    type: "context-press",
    id: body.id,
    clientX: 8,
    clientY: 9,
    modifiers: { shift: false, alt: false, ctrl: false, meta: true },
  });
  expect(calls).toEqual([{ x: 8, y: 9, meta: true }]);
  mounted.dispose();
});

test("DataTable leaves context presses unhandled without an adapter", () => {
  const table = new DataTable().columns([...NAME]).data(rows);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  const row = table.childNodes[0]?.childNodes[1]?.childNodes[0];

  expect(
    renderer.emit({
      type: "context-press",
      id: row.id,
      clientX: 4,
      clientY: 5,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    }),
  ).toEqual({ type: "ignored" });
  mounted.dispose();
});

test("DataTable opens a row on double-click even when the click handler re-renders", () => {
  const opened: string[] = [];
  const table = new DataTable().columns([...NAME]).data(rows);
  // Filer's selection handler: every click sets new data, rebuilding the rows.
  table
    .onRowClick(() => table.data(named(["Zulu", "Alpha"])))
    .onRowDblClick((id) => opened.push(id));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  const press = (clickCount: number) => {
    const row = table.childNodes[0]?.childNodes[1]?.childNodes[0];
    expect(row).toBeDefined();
    renderer.emit({
      type: "press",
      id: row.id,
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
  expect(opened).toEqual(["Zulu"]);
  // Widget.onDoubleClick fires for every clickCount > 1, so a triple-click
  // opens the row as well.
  press(3);
  expect(opened).toEqual(["Zulu", "Zulu"]);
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

const LETTERS = ["Delta", "Alpha", "Charlie", "Bravo", "Echo"];
const letters = named(LETTERS);

/** A Filer-shaped consumer: the app owns the selection, marks it through
 *  the rows' `selected`, and sets new data (rebuilding every row) on each click. */
function keyFixture(options: { multi?: boolean; selection?: boolean; actions?: boolean } = {}) {
  const selected = new Set<string>();
  let anchor: string | null = null;
  const clicks: Array<{ name: string; shift: boolean }> = [];
  const opened: string[] = [];
  const table = new DataTable()
    .columns([{ id: "name", header: "Name", sortable: true }])
    .data(letters);
  if (options.actions !== false) {
    table
      .onRowClick((click) => {
        clicks.push({ name: click.id, shift: click.shift });
        if (options.selection === false) return;
        const order = table.visibleRowIds();
        if (click.shift && anchor) {
          const indexes = [order.indexOf(anchor), order.indexOf(click.id)].sort(
            (left, right) => left - right,
          );
          const start = requiredFixtureValue(indexes[0], "range selection start");
          const end = requiredFixtureValue(indexes[1], "range selection end");
          selected.clear();
          for (const value of order.slice(start, end + 1)) selected.add(value);
        } else {
          selected.clear();
          selected.add(click.id);
          anchor = click.id;
        }
        table.data(named(LETTERS, selected));
      })
      .onRowDblClick((id) => opened.push(id));
  }
  if (options.selection !== false) table.rowSelection();
  if (options.multi) table.multiSelect();
  const renderer = new RecordingRenderer();
  const before = new TestWidgetNode("button");
  const after = new TestWidgetNode("button");
  const mounted = new TestWidgetNode("column")
    .append(before)
    .append(table)
    .append(after)
    .mount(renderer, "window");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  const press = (value: string, modifiers: Partial<Record<"shift" | "ctrl", boolean>> = {}) =>
    inputs.key(key(value, modifiers));
  const bodyRow = (index: number) => table.childNodes[0].childNodes[1].childNodes[index];
  const focusIds = () => renderer.commands.filter((c) => c.type === "focus").map((c) => c.id);
  const scrolled = () =>
    renderer.commands.filter((c) => c.type === "scroll-into-view").map((c) => c.id);
  const names = () => [...selected];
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
  expect(widgetKernel(table).state.semantics.role).toBe("grid");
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
  expect(widgetKernel(bodyRow(0)).state.semantics.selected).toBe(true);
  expect(widgetKernel(bodyRow(1)).state.semantics.selected).toBe(false);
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
  emitPress(table.childNodes[0].childNodes[0].childNodes[0].childNodes[0].id);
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
  const bare = new DataTable()
    .columns([...NAME])
    .data(letters)
    .onRowClick((click) => activated.push(click.id));
  const renderer = new RecordingRenderer();
  const bareMount = new TestWidgetNode("column").append(bare).mount(renderer, "window");
  const bareInputs = renderer.mounts[0].inputs;
  bareInputs.observeFocus({ id: bare.id, focused: true });
  bareInputs.key(key("ArrowDown"));
  bareInputs.key(key("ArrowDown"));
  expect(activated).toEqual([]);
  const ringed = bare.childNodes[0].childNodes[1].childNodes[1];
  expect(widgetKernel(ringed).state.paint.focusMark).toBe(true);
  bareInputs.key(key("Enter"));
  expect(activated).toEqual(["Alpha"]);
  bareInputs.observeFocus({ id: bare.id, focused: false });
  expect(widgetKernel(ringed).state.paint.focusMark).toBe(false);
  bareMount.dispose();

  // With a dblclick action, Enter prefers it; arrows still report nothing.
  inputs.observeFocus({ id: table.id, focused: true });
  press("ArrowDown");
  expect(widgetKernel(bodyRow(0)).state.paint.focusMark).toBe(true);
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
  expect(widgetKernel(bodyRow(1)).state.paint.focusMark).toBeUndefined();
  mounted.dispose();
});

test("DataTable keeps the keys when a refresh disposes a focused cell widget", () => {
  // Internals' Processes table: a Quit button per row, data re-set every second.
  const withQuit = () => LETTERS.map((name) => ({ id: name, cells: [name, new Button("Quit")] }));
  const table = new DataTable()
    .columns([
      { id: "name", header: "Name" },
      { id: "act", header: "" },
    ])
    .data(withQuit());
  const renderer = new RecordingRenderer();
  const before = new TestWidgetNode("button");
  const mounted = new TestWidgetNode("column")
    .append(before)
    .append(table)
    .mount(renderer, "window");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  const focusIds = () => renderer.commands.filter((c) => c.type === "focus").map((c) => c.id);
  const quit = () => table.childNodes[0].childNodes[1].childNodes[0].childNodes[1].childNodes[0];
  inputs.observeFocus({ id: table.id, focused: true });
  inputs.key(key("Tab"));
  const first = quit();
  expect(focusIds().at(-1)).toBe(first.id);
  inputs.observeFocus({ id: first.id, focused: true });
  table.data(withQuit());
  expect(focusIds().at(-1)).toBe(table.id);
  // A refresh while the table itself (not a cell) holds focus issues nothing.
  inputs.observeFocus({ id: table.id, focused: true });
  const count = focusIds().length;
  table.data(withQuit());
  expect(focusIds().length).toBe(count);
  mounted.dispose();
});

test("DataTable keeps a cell widget across renders and disposes it when its row leaves", () => {
  const kept = new Button("A");
  const dropped = new Button("B");
  const table = new DataTable()
    .columns([
      { id: "name", header: "Name", sortable: true },
      { id: "act", header: "" },
    ])
    .data([
      { id: "a", cells: ["a", kept] },
      { id: "b", cells: ["b", dropped] },
    ]);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  // A sort re-renders every row: the app's widgets move, they are not disposed.
  const header = table.childNodes[0].childNodes[0].childNodes[0].childNodes[0];
  renderer.emit({
    type: "press",
    id: header.id,
    button: 0,
    clientX: 1,
    clientY: 1,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(kept.lifecycle).toBe("mounted");
  expect(dropped.lifecycle).toBe("mounted");
  // New data without row "b": its widget is the table's to dispose.
  table.data([{ id: "a", cells: ["a", kept] }]);
  expect(kept.lifecycle).toBe("mounted");
  expect(dropped.lifecycle).toBe("disposed");
  mounted.dispose();
});

test("DataTable retains the focused cell and its row when selection and data refresh", () => {
  const input = new Input().value("Ada");
  const table = new DataTable().columns(NAME).rowSelection();
  const data = (selected = false) => [{ id: "a", cells: [input], selected }];
  table.data(data()).onRowClick(() => table.data(data(true)));
  input.onInput(() => table.data(data(true)));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  const row = requiredFixtureValue(
    table.rowWidget("a"),
    'DataTable retains the focused cell and its row when selection and data refresh requires table.rowWidget("a")',
  );
  const cell = input.parent;
  inputs.observeFocus({ id: input.id, focused: true });
  const commands = renderer.commands.length;
  renderer.emit({
    type: "press",
    id: input.id,
    button: 0,
    clientX: 10,
    clientY: 30,
    clickCount: 1,
    bounds: { left: 0, top: 20, right: 100, bottom: 40, width: 100, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  for (const value of ["Adam", "Adam Lovelace"]) {
    renderer.emit({ type: "input", id: input.id, value });
    expect(input.getValue()).toBe(value);
    expect(input.parent).toBe(cell);
    expect(table.rowWidget("a")).toBe(row);
  }
  expect(widgetKernel(row).state.semantics.selected).toBe(true);
  expect(renderer.commands.slice(commands).filter((c) => c.type === "focus")).toEqual([]);
  expect(
    renderer.commands.slice(commands).some((c) => c.type === "release" && c.id === input.id),
  ).toBe(false);
  for (const key of ["Home", "ArrowDown"]) {
    expect(
      renderer.emit({
        type: "key",
        id: input.id,
        kind: "down",
        key,
        code: key,
        repeat: false,
        composing: false,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      }),
    ).toEqual({ type: "ignored" });
  }
  mounted.dispose();
});

test("DataTable retains existing editors when another row is added or removed", () => {
  const first = new Input();
  const second = new Input();
  const a = { id: "a", cells: [first] };
  const b = { id: "b", cells: [second] };
  const table = new DataTable().columns(NAME).data([a]);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  const cell = first.parent;
  const row = table.rowWidget("a");
  table.data([a, b]);
  table.data([a]);
  expect(first.parent).toBe(cell);
  expect(table.rowWidget("a")).toBe(row);
  expect(first.lifecycle).toBe("mounted");
  expect(second.lifecycle).toBe("disposed");
  mounted.dispose();
});

test("DataTable keeps the column widths as its horizontal scrolling minimum", () => {
  const table = new DataTable()
    .columns([
      { id: "a", header: "A", width: 180 },
      { id: "b", header: "B", width: 220 },
    ])
    .data([{ id: "row", cells: ["one", "two"] }]);
  const rendered = table.childNodes[0];
  expect(widgetKernel(rendered).state.layout.minWidth).toEqual({ unit: "px", value: 400 });
  table.columns([{ id: "b", header: "B", width: 500 }]);
  expect(table.childNodes[0]).toBe(rendered);
  expect(widgetKernel(rendered).state.layout.minWidth).toEqual({ unit: "px", value: 500 });
});

// ── Windowing (#1994) ──────────────────────────────────────────────────────

const many = (count: number, selected: ReadonlySet<string> = new Set()) =>
  Array.from({ length: count }, (_, i) => {
    const id = `r${String(i).padStart(5, "0")}`;
    return { id, cells: [id], selected: selected.has(id) } satisfies DataTableRow;
  });

function windowFixture(count: number) {
  const selected = new Set<string>();
  const built: string[] = [];
  const table = new DataTable().columns([...NAME]).data(many(count));
  table
    .rowSelection()
    .onRowClick((click) => {
      selected.clear();
      selected.add(click.id);
      table.data(many(count, selected));
    })
    .onRowBuilt((id) => built.push(id));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  const body = () => table.childNodes[0].childNodes[1];
  const realized = () =>
    body()
      .childNodes.map((row) => optionalTestKernel(row.childNodes[0])?.state.content.text)
      .filter((text): text is string => !!text);
  const spacerHeights = () => {
    const nodes = body().childNodes;
    return [
      widgetKernel(nodes[0]).state.layout.height,
      widgetKernel(
        requiredFixtureValue(
          nodes.at(-1),
          "sdk/gui/internal/widgets/data-table.test.ts requires nodes.at(-1)",
        ),
      ).state.layout.height,
    ];
  };
  const scrollTops = () =>
    renderer.commands.flatMap((c) => (c.type === "scroll-to" && c.id === table.id ? [c.top] : []));
  return { table, renderer, mounted, body, realized, spacerHeights, scrollTops, selected, built };
}

test("DataTable realizes only the rows near the view past 400 rows", () => {
  const { table, renderer, mounted, realized, spacerHeights } = windowFixture(5000);
  renderer.emit({ type: "resize", id: table.id, width: 320, height: 240 });
  const first = realized();
  expect(first[0]).toBe("r00000");
  expect(first.length).toBeLessThan(40);
  const [top, bottom] = spacerHeights();
  expect(top).toEqual({ unit: "px", value: 0 });
  expect(bottom).toEqual({ unit: "px", value: (5000 - first.length) * 24 });
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 24 * 2500, width: 320, height: 240 });
  const scrolled = realized();
  expect(scrolled.length).toBeLessThan(40);
  // The first row under the header and its overscan.
  expect(scrolled).toContain("r02499");
  expect(scrolled).toContain("r02505");
  expect(scrolled).not.toContain("r00000");
  expect(spacerHeights()[0]).toEqual({
    unit: "px",
    value: Number(scrolled[0].slice(1)) * 24,
  });
  mounted.dispose();
});

test("A table of 400 rows or fewer realizes every row and no spacers", () => {
  const { mounted, body, realized } = windowFixture(400);
  expect(realized()).toHaveLength(400);
  expect(body().childNodes).toHaveLength(400);
  mounted.dispose();
});

test("Keys reach rows outside the window: End, Home and PageDown realize and reveal them", () => {
  const { table, renderer, mounted, realized, scrollTops, selected } = windowFixture(5000);
  renderer.emit({ type: "resize", id: table.id, width: 320, height: 22 + 24 * 10 });
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: table.id, focused: true });
  inputs.key(key("End"));
  expect([...selected]).toEqual(["r04999"]);
  expect(realized()).toContain("r04999");
  // The last row's bottom at the viewport's bottom edge.
  expect(scrollTops().at(-1)).toBe(22 + 24 * 5000 - (22 + 24 * 10));
  inputs.key(key("Home"));
  expect([...selected]).toEqual(["r00000"]);
  expect(realized()[0]).toBe("r00000");
  expect(scrollTops().at(-1)).toBe(0);
  inputs.key(key("PageDown"));
  expect([...selected]).toEqual(["r00010"]);
  inputs.key(key("PageDown"));
  inputs.key(key("PageDown"));
  expect([...selected]).toEqual(["r00030"]);
  // Revealed below the sticky header, scrolled the least.
  expect(scrollTops().at(-1)).toBe(24 * 31 - 24 * 10);
  expect(realized()).toContain("r00030");
  mounted.dispose();
});

test("A windowed table reports newly realized rows through onRowBuilt", () => {
  const { table, renderer, mounted, built } = windowFixture(5000);
  built.length = 0;
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 24 * 1000, width: 320, height: 240 });
  expect(built).toContain("r01000");
  expect(built).not.toContain("r00000");
  expect(table.rowWidget("r01000")).toBeDefined();
  expect(table.rowWidget("r00000")).toBeUndefined();
  mounted.dispose();
});

test("A cell widget outlives its row leaving the window and comes back with it", () => {
  const button = new Button("Open");
  const rows = many(5000).map((row, i) => (i === 0 ? { ...row, cells: [button] } : row));
  const table = new DataTable().columns([...NAME]).data(rows);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  renderer.emit({ type: "resize", id: table.id, width: 320, height: 240 });
  expect(button.parent).not.toBeNull();
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 24 * 3000, width: 320, height: 240 });
  expect(button.lifecycle).not.toBe("disposed");
  expect(button.parent).toBeNull();
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 0, width: 320, height: 240 });
  expect(button.parent).not.toBeNull();
  table.data(many(5000));
  expect(button.lifecycle).toBe("disposed");
  mounted.dispose();
});

test("Growing past 400 rows while scrolled windows around the scroll, and shrinking keeps every row", () => {
  const table = new DataTable().columns([...NAME]).data(many(400));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  const texts = () =>
    table.childNodes[0].childNodes[1].childNodes
      .map((row) => optionalTestKernel(row.childNodes[0])?.state.content.text)
      .filter((text): text is string => !!text);
  renderer.emit({ type: "resize", id: table.id, width: 320, height: 299 });
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 8000, width: 320, height: 299 });
  table.data(many(401));
  // (8000 - 22) / 24 = row 332 at the top of the view.
  expect(texts()).toContain("r00332");
  expect(texts()).toContain("r00340");
  expect(texts().length).toBeLessThan(40);
  table.data(many(400));
  expect(texts()).toHaveLength(400);
  mounted.dispose();
});

test("Disposing a windowed table disposes every cell widget it owns, realized or not", () => {
  let cleaned = 0;
  const rows = many(401).map((row) => ({
    ...row,
    cells: [new Button(row.id).own(() => void cleaned++)],
  }));
  const table = new DataTable().columns([...NAME]).data(rows);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  mounted.dispose();
  table.dispose();
  expect(cleaned).toBe(401);
});

test("DataTable keeps its columns in the environment it is shown in", () => {
  const values = new Map<string, string>();
  const host = () =>
    recordingEnvironment(320, true, { host: { widgetState: memoryWidgetState(values) } });
  const make = () =>
    new DataTable()
      .columns([
        { id: "name", header: "Name", width: 120 },
        { id: "size", header: "Size", width: 60 },
      ])
      .data([
        { id: "z", cells: ["Zulu", "1"] },
        { id: "a", cells: ["Alpha", "2"] },
      ])
      .persist("t.files");
  const first = host();
  const table = make();
  widgetKernel(table).mount(first.renderer, "root", first.environment);
  values.set("yore-table.t.files", JSON.stringify({ sorting: [{ id: "name", desc: false }] }));
  const second = host();
  const restored = make();
  second.environment.mount(restored);
  const rowTexts = (t: DataTable) => {
    const out: string[] = [];
    const visit = (n: WidgetNode) => {
      const text = widgetKernel(n).state.content.text;
      if (text === "Alpha" || text === "Zulu") out.push(text);
      n.childNodes.forEach(visit);
    };
    visit(t);
    return out;
  };
  expect(rowTexts(restored)).toEqual(["Alpha", "Zulu"]);
  expect(rowTexts(table)).toEqual(["Zulu", "Alpha"]);
  first.environment.dispose();
  second.environment.dispose();
});

// ── A pick kept by the table, by row id ───────────────────────────────────

test("selectedKey picks a row by id; a click or a key picks and reports it", () => {
  const changes: Array<string | null> = [];
  const table = new DataTable()
    .columns([{ id: "name", header: "Name", sortable: true }])
    .data(named(["Delta", "Alpha", "Charlie"]))
    .onSelectionChange((key) => changes.push(key))
    .selectedKey("Alpha");
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "root");
  const bodyRow = (index: number) => table.childNodes[0].childNodes[1].childNodes[index];
  // The picked row shows selected, whatever the rows' own `selected` say.
  expect(bodyRow(1).state.semantics.selected).toBe(true);
  expect(bodyRow(0).state.semantics.selected).toBe(false);
  expect(table.getSelectedKey()).toBe("Alpha");
  // A pick made in code is not reported.
  expect(changes).toEqual([]);
  renderer.emit({
    type: "press",
    id: bodyRow(2).id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(table.getSelectedKey()).toBe("Charlie");
  expect(changes).toEqual(["Charlie"]);
  expect(table.childNodes[0].childNodes[1].childNodes[2].state.semantics.selected).toBe(true);
  // The keys move the pick (the table takes them with no row handler).
  renderer.mounts[0].inputs.observeFocus({ id: table.id, focused: true });
  renderer.mounts[0].inputs.key(key("ArrowUp"));
  expect(table.getSelectedKey()).toBe("Alpha");
  expect(changes).toEqual(["Charlie", "Alpha"]);
  // New data without the picked row drops the pick (reported), so a later
  // row reusing the id is not picked.
  table.data(named(["Delta", "Charlie"]));
  expect(table.getSelectedKey()).toBeNull();
  expect(changes).toEqual(["Charlie", "Alpha", null]);
  table.data(named(["Alpha", "Delta"]));
  expect(table.getSelectedKey()).toBeNull();
  expect(table.childNodes[0].childNodes[1].childNodes[0].state.semantics.selected).toBe(false);
  table.selectedKey("Alpha");
  // New data keeps the pick by id; clearing it unpicks every row.
  table.data(named(["Alpha", "Echo"]));
  expect(table.childNodes[0].childNodes[1].childNodes[0].state.semantics.selected).toBe(true);
  table.selectedKey(null);
  expect(table.getSelectedKey()).toBeNull();
  expect(table.childNodes[0].childNodes[1].childNodes[0].state.semantics.selected).toBe(false);
  expect(changes).toEqual(["Charlie", "Alpha", null]);
  mounted.dispose();
});

test("design() sets the columns, the persist key and a static table's rows", () => {
  const table = new DataTable().design({
    source: "static",
    persistKey: "t.designed",
    columns: [
      {
        id: "name",
        header: "Name",
        cell: "",
        width: 120,
        align: "left",
        sortable: true,
      },
      {
        id: "age",
        header: "Age",
        cell: "",
        width: 60,
        align: "right",
        sortable: true,
        valueType: "number",
      },
    ],
    rows: [
      { id: "grace", cells: { name: "Grace", age: "85" } },
      { id: "ada", cells: { name: "Ada", age: 36 } },
    ],
  });
  expect(table.visibleRowIds()).toEqual(["grace", "ada"]);
  // An items-sourced design leaves the rows to whoever fills them.
  table.design({
    source: "items",
    columns: [
      { id: "name", header: "Name", cell: "item", width: 120, align: "left", sortable: true },
    ],
    rows: [{ id: "x", cells: { name: "X" } }],
  });
  expect(table.visibleRowIds()).toEqual(["grace", "ada"]);
  table.dispose();
});

test("A requested column asks for each shown row's cell once and keeps it through new data and sorting", () => {
  const needed: string[] = [];
  const released: string[] = [];
  const table = new DataTable()
    .columns([
      { id: "name", header: "Name", sortable: true },
      { id: "icon", header: "", requested: true },
    ])
    .onCellNeeded((e) => {
      needed.push(`${e.key}/${e.column}`);
      e.cell.child(new Button(e.key));
    })
    .onCellReleased((e) => {
      released.push(`${e.key}/${e.column}`);
      e.cell.dispose();
    });
  const two = (ids: readonly string[]) =>
    ids.map((id): DataTableRow => ({ id, cells: [id, ""], sortKeys: [id, ""] }));
  table.data(two(["b", "a"]));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  expect(needed).toEqual(["b/icon", "a/icon"]);
  const cellOf = (row: number) => table.getRowWidgets()[row]?.childNodes[1]?.childNodes[0];
  const first = cellOf(0);
  // New data with the same ids keeps every cell (and asks for none).
  table.data(two(["b", "a"]));
  expect(needed).toHaveLength(2);
  expect(cellOf(0)).toBe(first);
  // A sort moves the cells with their rows.
  const header = table.childNodes[0]?.childNodes[0]?.childNodes[0]?.childNodes[0];
  renderer.emit({
    type: "press",
    id: requiredFixtureValue(header, "the Name header").id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(table.visibleRowIds()).toEqual(["a", "b"]);
  expect(cellOf(1)).toBe(first);
  expect(needed).toHaveLength(2);
  // A row that leaves gives its cell back; a new one asks.
  table.data(two(["a", "c"]));
  expect(released).toEqual(["b/icon"]);
  expect(needed).toEqual(["b/icon", "a/icon", "c/icon"]);
  // The column stops being requested: every cell goes back.
  table.columns([
    { id: "name", header: "Name" },
    { id: "icon", header: "" },
  ]);
  expect(released.slice(1).sort()).toEqual(["a/icon", "c/icon"]);
  mounted.dispose();
});

test("A windowed table asks only for the cells of the rows it realizes", () => {
  const needed = new Set<string>();
  const released = new Set<string>();
  const table = new DataTable()
    .columns([...NAME, { id: "x", header: "X", requested: true }])
    .onCellNeeded((e) => needed.add(e.key))
    .onCellReleased((e) => {
      released.add(e.key);
      e.cell.dispose();
    })
    .data(many(5000).map((row) => ({ ...row, cells: [...row.cells, ""] })));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  renderer.emit({ type: "resize", id: table.id, width: 320, height: 240 });
  expect(needed.size).toBeLessThan(60);
  expect(needed.has("r00000")).toBe(true);
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 24 * 3000, width: 320, height: 240 });
  expect(needed.has("r03000")).toBe(true);
  expect(released.has("r00000")).toBe(true);
  expect(table.visibleRange().start).toBeGreaterThan(2900);
  mounted.dispose();
});

test("design() asks for a template column's cells", () => {
  const needed: string[] = [];
  const table = new DataTable()
    .onCellNeeded((e) => needed.push(e.column))
    .design({
      source: "items",
      columns: [
        { id: "name", header: "Name", width: 120, align: "left", sortable: true, template: true },
        { id: "size", header: "Size", width: 60, align: "right", sortable: true },
      ],
      rows: [],
    })
    .data([{ id: "1", cells: ["", "3 KB"] }]);
  expect(table.getColumns()[0]?.requested).toBe(true);
  expect(table.getColumns()[1]?.requested).toBeUndefined();
  expect(needed).toEqual(["name"]);
});
