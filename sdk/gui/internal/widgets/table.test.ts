// A Table's sections are made on request (`head()`, `body()`); taking them
// out with an inherited child operation must not strand later rows.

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
  expect(first.state.layout.columnTracks).toHaveLength(3);
  b.dispose();
  expect(first.state.layout.columnTracks).toHaveLength(1);
  a.columnSpan(4);
  expect(first.state.layout.columnTracks).toHaveLength(4);
  row.hidden(true);
  expect(first.state.layout.columnTracks).toHaveLength(1);
  row.hidden(false);
  const second = new Table();
  second.body().child(row);
  expect(first.state.layout.columnTracks).toHaveLength(1);
  expect(second.state.layout.columnTracks).toHaveLength(4);
});

test("fixed columns recompute from first-row widths and preserve an authored minimum", () => {
  const table = new Table().fixedLayout().minW(500);
  const row = table.head().row();
  const a = row.headerCell("a").w(100);
  row.headerCell("b").w(100);
  expect(table.state.layout.minWidth).toEqual({ unit: "px", value: 500 });
  a.w(600);
  expect(table.state.layout.minWidth).toEqual({ unit: "px", value: 700 });
  a.w(50);
  expect(table.state.layout.minWidth).toEqual({ unit: "px", value: 500 });
});

// Borders are shared paint values, but their half-width insets still take
// part in intrinsic sizing. Repeated projection must not accumulate padding.
test("shared seams retain authored padding through mutations", () => {
  const table = new Table().padding(5);
  const row = table.body().row();
  const a = row.cell("a").padding(3).border(Color.foreground, 2);
  const b = row.cell("b").border(Color.accent, 4);
  expect(table.state.layout.padding).toEqual({ top: 7, right: 7, bottom: 7, left: 6 });
  expect(a.state.layout.paddingRight).toBe(5);
  expect(a.state.paint.backgroundInset).toEqual({ top: 1, right: 0, bottom: 1, left: 0 });
  expect(row.state.paint.backgroundInset).toEqual({ top: 2, right: 2, bottom: 2, left: 1 });
  expect(a.state.paint.edgeStrokes?.right).toBeUndefined();
  expect(b.state.paint.edgeStrokes?.left?.width).toBe(4);
  a.text("longer").padR(9);
  expect(a.state.layout.paddingRight).toBe(11);
  table.padT(8);
  expect(table.state.layout.padding?.top).toBe(10);
  b.noBorder();
  expect(a.state.layout.paddingRight).toBe(10);
});
