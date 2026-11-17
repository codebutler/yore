import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { memoryWidgetState } from "./host-services.ts";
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

  test("table sorting, order, and sizing round-trip through the store it is given", () => {
    const values = new Map<string, string>();
    const store = memoryWidgetState(values);
    const data = [
      { name: "Zulu", size: 1 },
      { name: "Alpha", size: 2 },
    ];
    const first = new TableGridModel<Row>(
      () => {},
      () => store,
    );
    first.setColumns(columns);
    first.setData(data);
    first.setPersist("audit-table");
    first.toggleSorting("name");
    first.reorderColumn("size", "name", false);
    first.resizeColumn("size", 135, true);
    expect([...values.keys()]).toEqual(["yore-table.audit-table"]);
    expect(
      JSON.parse(
        requiredFixtureValue(
          values.get("yore-table.audit-table"),
          'table sorting, order, and sizing round-trip through the store it is given requires values.get("yore-table.audit-table")',
        ),
      ),
    ).toEqual({
      sorting: [{ id: "name", desc: false }],
      columnSizing: { size: 135 },
      columnOrder: ["size", "name"],
    });

    // A model with no store yet keeps the defaults until it is given one.
    let later: ReturnType<typeof memoryWidgetState> | null = null;
    const second = new TableGridModel<Row>(
      () => {},
      () => later,
    );
    second.setColumns(columns);
    second.setData(data);
    second.setPersist("audit-table");
    expect(second.visibleRows().map((row) => row.name)).toEqual(["Zulu", "Alpha"]);
    later = store;
    second.restore(store);
    expect(second.visibleRows().map((row) => row.name)).toEqual(["Alpha", "Zulu"]);
    expect(second.headers().map((header) => header.id)).toEqual(["size", "name"]);
    expect(second.headers().find((header) => header.id === "size")?.width).toBe(135);
  });

  test("with no store nothing is kept and nothing throws", () => {
    const model = new TableGridModel<Row>(() => {});
    model.setColumns(columns);
    model.setPersist("none");
    expect(() => model.resizeColumn("size", 135, true)).not.toThrow();
    model.restore(null);
    expect(model.headers().find((header) => header.id === "size")?.width).toBe(135);
  });
});
