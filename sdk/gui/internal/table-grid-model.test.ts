import { describe, expect, test } from "bun:test";
import { TableGridModel } from "./table-grid-model.ts";

interface Row {
  name: string;
  size: number;
}

const columns = [
  { id: "name", header: "Name", accessor: (row: Row) => row.name, width: 180 },
  { id: "size", header: "Size", accessor: (row: Row) => row.size, width: 90, minWidth: 60 },
] as const;

describe("TableGridModel", () => {
  test("sorts values without rendering a DOM table", () => {
    const model = new TableGridModel<Row>(() => {});
    model.setColumns(columns);
    model.setData([
      { name: "Zulu", size: 1 },
      { name: "Alpha", size: 2 },
    ]);

    model.toggleSorting("name");
    expect(model.visibleRows().map((row) => row.name)).toEqual(["Alpha", "Zulu"]);
    model.toggleSorting("name");
    expect(model.visibleRows().map((row) => row.name)).toEqual(["Zulu", "Alpha"]);
  });

  test("reorders columns and clamps live sizing", () => {
    const model = new TableGridModel<Row>(() => {});
    model.setColumns(columns);
    model.setData([{ name: "Alpha", size: 2 }]);

    model.reorderColumn("size", "name", false);
    expect(model.headers().map((header) => header.id)).toEqual(["size", "name"]);
    expect(model.rows()[0]?.cells.map((cell) => cell.columnId)).toEqual(["size", "name"]);

    expect(model.resizeColumn("size", 20, false)).toBe(60);
    expect(model.headers().find((header) => header.id === "size")?.width).toBe(60);
  });
});
