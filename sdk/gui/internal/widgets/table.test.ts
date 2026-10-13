// A Table's sections are made on request (`head()`, `body()`); taking them
// out with an inherited child operation must not strand later rows.

import { expect, test } from "bun:test";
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
