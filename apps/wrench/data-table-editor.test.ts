import { expect, test } from "bun:test";
import type { DataTableDesign } from "../../sdk/gui/toolkit.ts";
import { DataTableDesign as Design } from "../../sdk/wren/generated/designer/DataTable.ts";
import { designFromDrafts, tableForRecord, type ColumnDraft } from "./data-table-editor.ts";
import { specEditor } from "./designer-editors.ts";
import { required as requireFixture } from "../../sdk/std/testing/required.ts";

/** The spec default a new table gets (its `@wren-default`). */
const newTable = () =>
  requireFixture(Design.specs, "data-table-editor.test.ts:8: expected Design.specs")[0]
    .default as unknown as DataTableDesign;

test("Store connection derives typed columns and preserves surviving field settings on refresh", () => {
  const fields = [
    { name: "name", type: "String" },
    { name: "age", type: "Num" },
  ];
  const first = tableForRecord(fields, newTable(), false);
  expect(first.source).toBe("items");
  expect(first.columns).toEqual([
    {
      id: "name",
      header: "name",
      cell: "item.name.value",
      width: 160,
      align: "left",
      sortable: true,
    },
    {
      id: "age",
      header: "age",
      cell: "item.age.value",
      width: 160,
      align: "left",
      sortable: true,
      valueType: "number",
    },
  ]);
  const changed = {
    ...first,
    columns: first.columns.map((column) =>
      column.id === "name" ? { ...column, header: "Contact", width: 220 } : column,
    ),
  };
  const refreshed = tableForRecord([fields[0], { name: "city", type: "String" }], changed, true);
  expect(refreshed.columns.map((column) => column.id)).toEqual(["name", "city"]);
  expect(refreshed.columns[0]).toMatchObject({ header: "Contact", width: 220 });
  expect(refreshed.columns[1]).toMatchObject({ cell: "item.city.value" });
});

test("the table's spec opens the editor registered under its @wren-editor id", () => {
  const spec = requireFixture(
    Design.specs,
    "data-table-editor.test.ts:49: expected Design.specs",
  )[0];
  expect(spec.editor).toBe("table-columns");
  const editor = requireFixture(
    specEditor(spec.editor),
    "data-table-editor.test.ts:51: expected specEditor(spec.editor)",
  );
  expect(editor.label).toBe("Edit Columns and Rows…");
  expect(editor.fromRecord).toBeDefined();
});

test("a designed cell is kept only for an Items source; its column needs no Cell formula", () => {
  const drafts: ColumnDraft[] = [
    {
      id: "name",
      header: " Name ",
      cell: "",
      sort: "item.name",
      width: "160.4",
      align: "left",
      sortable: true,
      valueType: "text",
      template: true,
    },
    {
      id: "age",
      header: "Age",
      cell: "item.age",
      sort: "",
      width: "60",
      align: "right",
      sortable: true,
      valueType: "number",
      template: false,
    },
  ];
  const items = designFromDrafts("items", "", drafts, []);
  expect(items.columns[0]).toEqual({
    id: "name",
    header: "Name",
    sort: "item.name",
    width: 160,
    align: "left",
    sortable: true,
    template: true,
  });
  expect(items.columns[1].template).toBeUndefined();
  // Static rows have no item for a template to show.
  const rows = [{ id: "r1", cells: { name: "Ada", age: "36" } }];
  const fixed = designFromDrafts("static", " people ", drafts, rows);
  expect(fixed.columns.some((c) => c.template)).toBe(false);
  expect(fixed.persistKey).toBe("people");
  expect(fixed.rows).toEqual([{ id: "r1", cells: { name: "Ada", age: 36 } }]);
});
