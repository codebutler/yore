import { describe, expect, test } from "bun:test";
import { migrateCode, migrateWren, migrateWrench } from "./migrate-list-widgets.mjs";

describe("migrate-list-widgets", () => {
  test("renames SelectList and ListBox, their item type, and notes a VirtualList", () => {
    const before = [
      'import { Box, SelectList, type SelectListItem, VirtualList } from "../../sdk/gui/toolkit.ts";',
      "const a = new SelectList<string>().bindRows(rows).onChange(f);",
      "const items: SelectListItem[] = [];",
      "const v = new VirtualList({ estimateSize: 26 });",
      "",
    ].join("\n");
    const { source, notes } = migrateCode("apps/x/view.ts", before);
    expect(source).toBe(
      [
        'import { Box, type ListViewItem, ListView } from "../../sdk/gui/toolkit.ts";',
        "const a = new ListView<string>().bindRows(rows).onChange(f);",
        "const items: ListViewItem[] = [];",
        "const v = new ListView({ estimateSize: 26 });",
        "",
      ].join("\n"),
    );
    expect(notes).toHaveLength(1);
  });

  test("migrates Wren and a .wrench ListBox control", () => {
    expect(
      migrateWren(
        'import "gui/lists" for ListBox\nvar fruit = ListBox.new(["pear"]).sorted(true)\n',
      ),
    ).toBe(
      'import "gui/lists" for ListView\nvar fruit = ListView.new().options(["pear"]).sorted(true)\n',
    );
    expect(
      migrateCode(
        "apps/x/view.ts",
        'import { ListBox } from "../../sdk/gui/toolkit.ts";\nnew ListBox(["a"]);\nnew ListBox();\n',
      ).source,
    ).toBe(
      'import { ListView } from "../../sdk/gui/toolkit.ts";\nnew ListView().options(["a"]);\nnew ListView();\n',
    );
    expect(migrateWrench("        type: ListBox\n")).toBe("        type: ListView\n");
  });
});
