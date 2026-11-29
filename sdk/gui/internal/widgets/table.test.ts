// A Table's sections are made on request (`head()`, `body()`); taking them
// out with an inherited child operation must not strand later rows.

import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { optionalTestKernel } from "../test-widget-node.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Color } from "../../../std/color.ts";
import { Table } from "./table.ts";

test("head() and body() come back attached after the sections are taken out", () => {
  const table = new Table();
  table.head().row().headerCell("Name");
  table.body().row().cell("Ada");
  table.clearChildren();
  expect(table.childNodes).toHaveLength(0);
  const body = table.body();
  expect(body.parent).toBe(table);
  body.row().cell("Grace");
  const head = table.head();
  expect(head.parent).toBe(table);
  expect(table.childNodes).toEqual([head, body]);
});

test("the same sections are returned while they stay in the table", () => {
  const table = new Table();
  expect(table.body()).toBe(table.body());
  expect(table.head()).toBe(table.head());
});

test("column counts follow spanning cells, disposal, hidden rows and reparenting", () => {
  const first = new Table();
  const row = first.body().row();
  const a = row.cell("a");
  const b = row.cell("b").columnSpan(2);
  expect(widgetKernel(first).state.layout.columnTracks).toHaveLength(3);
  b.dispose();
  expect(widgetKernel(first).state.layout.columnTracks).toHaveLength(1);
  a.columnSpan(4);
  expect(widgetKernel(first).state.layout.columnTracks).toHaveLength(4);
  row.hidden(true);
  expect(widgetKernel(first).state.layout.columnTracks).toHaveLength(1);
  row.hidden(false);
  const second = new Table();
  second.body().child(row);
  expect(widgetKernel(first).state.layout.columnTracks).toHaveLength(1);
  expect(widgetKernel(second).state.layout.columnTracks).toHaveLength(4);
});

test("fixed columns recompute from first-row widths and preserve an authored minimum", () => {
  const table = new Table().fixedLayout().minW(500);
  const row = table.head().row();
  const a = row.headerCell("a").w(100);
  row.headerCell("b").w(100);
  expect(widgetKernel(table).state.layout.minWidth).toEqual({ unit: "px", value: 500 });
  a.w(600);
  expect(widgetKernel(table).state.layout.minWidth).toEqual({ unit: "px", value: 700 });
  a.w(50);
  expect(widgetKernel(table).state.layout.minWidth).toEqual({ unit: "px", value: 500 });
});

// Borders are shared paint values, but their half-width insets still take
// part in intrinsic sizing. Repeated projection must not accumulate padding.
test("shared seams retain authored padding through mutations", () => {
  const table = new Table().padding(5);
  const row = table.body().row();
  const a = row.cell("a").padding(3).border(Color.foreground, 2);
  const b = row.cell("b").border(Color.accent, 4);
  expect(widgetKernel(table).state.layout.padding).toEqual({
    top: 7,
    right: 7,
    bottom: 7,
    left: 6,
  });
  expect(widgetKernel(a).state.layout.paddingRight).toBe(5);
  expect(widgetKernel(a).state.paint.backgroundInset).toEqual({
    top: 1,
    right: 0,
    bottom: 1,
    left: 0,
  });
  expect(widgetKernel(row).state.paint.backgroundInset).toEqual({
    top: 2,
    right: 2,
    bottom: 2,
    left: 1,
  });
  expect(widgetKernel(a).state.paint.edgeStrokes?.right).toBeUndefined();
  expect(widgetKernel(b).state.paint.edgeStrokes?.left?.width).toBe(4);
  a.text("longer").padR(9);
  expect(widgetKernel(a).state.layout.paddingRight).toBe(11);
  table.padT(8);
  expect(widgetKernel(table).state.layout.padding?.top).toBe(10);
  b.noBorder();
  expect(widgetKernel(a).state.layout.paddingRight).toBe(10);
});

// ── Windowing (#1994) ──────────────────────────────────────────────────────

import { RecordingRenderer } from "../../widget-kernel.ts";
import { Text } from "./text.ts";
import { withTableUpdates } from "./table.ts";

const texts = (table: Table) =>
  table
    .body()
    .childNodes.map((row) => optionalTestKernel(row.childNodes[0])?.state.content.text)
    .filter((text): text is string => !!text);

function fill(table: Table, count: number) {
  withTableUpdates(table, () => {
    for (let i = 0; i < count; i++)
      table
        .body()
        .row()
        .cell(`r${String(i)}`);
  });
}

test("a batch of rows joins the body in order when it ends (no windowing at 400 rows)", () => {
  const table = new Table().scrollY();
  table.head().row().headerCell("Name");
  fill(table, 400);
  expect(texts(table)).toHaveLength(400);
  expect(texts(table)[399]).toBe("r399");
  expect(widgetKernel(table).state.layout.columnTracks).toHaveLength(1);
});

test("a table that does not scroll itself keeps every row, however many", () => {
  const table = new Table();
  fill(table, 1000);
  expect(table.body().childNodes).toHaveLength(1000);
});

test("past 400 rows a scrolling table realizes only the rows near its view", () => {
  const table = new Table().scrollY();
  fill(table, 5000);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  renderer.emit({ type: "resize", id: table.id, width: 300, height: 240 });
  const body = table.body();
  expect(texts(table)[0]).toBe("r0");
  expect(body.childNodes.length).toBeLessThan(40);
  expect(
    widgetKernel(
      requiredFixtureValue(
        body.childNodes.at(-1),
        "past 400 rows a scrolling table realizes only the rows near its view requires body.childNodes.at(-1)",
      ),
    ).state.layout.height,
  ).toEqual({
    unit: "px",
    value: (5000 - texts(table).length) * 24,
  });
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 24 * 4000, width: 300, height: 240 });
  expect(texts(table)).toContain("r4000");
  expect(texts(table)).not.toContain("r0");
  expect(body.childNodes.length).toBeLessThan(40);
  // Spacers are not grid rows: the columns still come from the cells.
  expect(widgetKernel(table).state.layout.columnTracks).toHaveLength(1);
  mounted.dispose();
});

test("a held row keeps its cells, and anything else put in it, in order", () => {
  const table = new Table().scrollY();
  let row!: ReturnType<ReturnType<Table["body"]>["row"]>;
  withTableUpdates(table, () => {
    for (let i = 0; i < 1000; i++) {
      const made = table.body().row();
      if (i === 900) row = made;
      made.cell(`r${String(i)}`);
    }
  });
  expect(row.parent).toBeNull();
  row.cell("second");
  row.child(new Text("third"));
  row.cell("fourth");
  expect(row.childNodes.map((node) => widgetKernel(node).state.content.text)).toEqual([
    "r900",
    "second",
    "third",
    "fourth",
  ]);
});

test("rows added one at a time to a windowed body join its model, not its children", () => {
  const table = new Table().scrollY();
  fill(table, 1000);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  renderer.emit({ type: "resize", id: table.id, width: 300, height: 240 });
  const before = table.body().childNodes.length;
  const spacer = () =>
    widgetKernel(
      requiredFixtureValue(
        table.body().childNodes.at(-1),
        "rows added one at a time to a windowed body join its model, not its children requires table.body().childNodes.at(-1)",
      ),
    ).state.layout.height;
  const height = spacer();
  const extra = table.body().row();
  extra.cell("late");
  expect(extra.parent).toBeNull();
  expect(table.body().childNodes).toHaveLength(before);
  expect(spacer()).toEqual({ unit: "px", value: (height as { value: number }).value + 24 });
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 1e9, width: 300, height: 240 });
  expect(texts(table).at(-1)).toBe("late");
  mounted.dispose();
});

test("a row the caller removes from a windowed body stays removed after scrolling", () => {
  const table = new Table().scrollY();
  fill(table, 500);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(table).mount(renderer, "root");
  renderer.emit({ type: "resize", id: table.id, width: 300, height: 240 });
  const body = table.body();
  const row = requiredFixtureValue(
    body.childNodes.find(
      (node) => optionalTestKernel(node.childNodes[0])?.state.content.text === "r5",
    ),
    'a row the caller removes from a windowed body stays removed after scrolling requires body.childNodes.find((node) => optionalTestKernel(node.childNodes[0])?.state.content.text === "r5")',
  );
  expect(body.remove(row)).toBe(true);
  expect(texts(table)).not.toContain("r5");
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 1000, width: 300, height: 240 });
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 0, width: 300, height: 240 });
  expect(texts(table)).not.toContain("r5");
  expect(texts(table)).toContain("r4");
  expect(texts(table)).toContain("r6");
  // Cleared by the caller: nothing comes back.
  body.clearChildren();
  renderer.emit({ type: "scroll", id: table.id, left: 0, top: 2000, width: 300, height: 240 });
  expect(texts(table)).toEqual([]);
  mounted.dispose();
});
