import { expect, test } from "bun:test";
import { newDataTableSpec } from "../../sdk/wren/runtime/form-model.ts";
import { tableForRecord } from "./data-table-editor.ts";

test("Store connection derives typed columns and preserves surviving field settings on refresh", () => {
  const fields = [
    { name: "name", type: "String" },
    { name: "age", type: "Num" },
  ];
  const first = tableForRecord(fields, newDataTableSpec(), false);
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
  const refreshed = tableForRecord([fields[0]!, { name: "city", type: "String" }], changed, true);
  expect(refreshed.columns.map((column) => column.id)).toEqual(["name", "city"]);
  expect(refreshed.columns[0]).toMatchObject({ header: "Contact", width: 220 });
  expect(refreshed.columns[1]).toMatchObject({ cell: "item.city.value" });
});
