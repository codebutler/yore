import { describe, expect, test } from "bun:test";
import { migrateCode, migrateWren, migrateWrench } from "./migrate-box-widgets.mjs";

describe("migrate-box-widgets", () => {
  test("rewrites constructors and keeps an existing Box import", () => {
    const before = [
      'import { Box, Row, Column, Grid } from "../../sdk/gui/toolkit.ts";',
      "const a = new Row().gap(6);",
      "const b = new Column().bordered();",
      "const c = new Grid(4).gap(4);",
      "const d = new Grid().gridCols(7);",
      "const e = new Box();",
      "",
    ].join("\n");
    const { source, notes } = migrateCode("apps/x/view.ts", before);
    expect(notes).toEqual([]);
    expect(source).toBe(
      [
        'import { Box } from "../../sdk/gui/toolkit.ts";',
        'const a = new Box().flow("row").gap(6);',
        'const b = new Box().flow("column").bordered();',
        'const c = new Box().flow("grid").gridColumns(4).gap(4);',
        'const d = new Box().flow("grid").gridCols(7);',
        "const e = new Box();",
        "",
      ].join("\n"),
    );
  });

  test("migrates Wren and a .wrench Row control to a Box with a flow prop", () => {
    expect(migrateWren('import "gui/toolkit" for Column, Text\nvar c = Column.new().p(16)\n')).toBe(
      'import "gui/toolkit" for Box, Text\nvar c = Box.new().flow("column").p(16)\n',
    );
    const form = [
      "    controls:",
      "      - id: c_tools",
      "        type: Row",
      "        name: tools",
      "        x: 10",
      "        props:",
      "          gap: 6",
      "      - id: c_col",
      "        type: Column",
      "        name: col",
      "        tabIndex: 1",
      "      - id: c_b",
      "        type: Button",
      "        name: b",
      "",
    ].join("\n");
    expect(migrateWrench(form)).toBe(
      [
        "    controls:",
        "      - id: c_tools",
        "        type: Box",
        "        name: tools",
        "        x: 10",
        "        props:",
        "          flow: row",
        "          gap: 6",
        "      - id: c_col",
        "        type: Box",
        "        name: col",
        "        tabIndex: 1",
        "        props:",
        "          flow: column",
        "      - id: c_b",
        "        type: Button",
        "        name: b",
        "",
      ].join("\n"),
    );
  });
});
