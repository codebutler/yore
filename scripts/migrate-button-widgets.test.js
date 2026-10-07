import { describe, expect, test } from "bun:test";
import { migrateCode, migrateWren, migrateWrench } from "./migrate-button-widgets.mjs";

describe("migrate-button-widgets", () => {
  test("rewrites constructors, glyph-first ones, references and the toolkit import", () => {
    const before = [
      'import { Box, ToolButton, GhostButton, IconButton, LabeledToolButton, MenuButton } from "../../sdk/gui/toolkit.ts";',
      'const a = new ToolButton().icon("play").tooltip("Run");',
      'const b = new GhostButton("Close").reveal();',
      'const c = new IconButton("reload", "Refresh").onClick(f);',
      'const d = new LabeledToolButton("folder", label);',
      'const e = new MenuButton("File").menu(m);',
      "let f: ToolButton | null = null;",
      "",
    ].join("\n");
    const { source, notes } = migrateCode("apps/x/view.ts", before);
    expect(notes).toEqual([]);
    expect(source).toBe(
      [
        'import { Box, Button } from "../../sdk/gui/toolkit.ts";',
        'const a = new Button().look("tool").icon("play").tooltip("Run");',
        'const b = new Button("Close").look("ghost").reveal();',
        'const c = new Button("Refresh").look("icon").iconName("reload").onClick(f);',
        'const d = new Button(label).look("iconLabel").iconName("folder");',
        'const e = new Button("File").look("tool").menu(m);',
        "let f: Button | null = null;",
        "",
      ].join("\n"),
    );
  });

  test("keeps an existing Button import and notes a subclass", () => {
    const before = [
      'import { Button, GhostButton } from "../toolkit.ts";',
      "export class Toggle extends GhostButton {}",
      "const x = new Button();",
      "",
    ].join("\n");
    const { source, notes } = migrateCode("sdk/gui/internal/x.ts", before);
    expect(source).toContain('import { Button } from "../toolkit.ts";');
    expect(source).toContain("extends Button {}");
    expect(notes).toHaveLength(1);
  });

  test("moves a Wren import from gui/bars to gui/toolkit", () => {
    expect(
      migrateWren(
        'import "gui/bars" for Toolbar, ToolButton\nvar run = ToolButton.new().icon("play")\n',
      ),
    ).toBe(
      'import "gui/bars" for Toolbar\nimport "gui/toolkit" for Button\nvar run = Button.new().look("tool").icon("play")\n',
    );
    expect(migrateWren('import "gui/bars" for ToolButton\nimport "gui/toolkit" for Box\n')).toBe(
      'import "gui/toolkit" for Box, Button\n',
    );
    expect(
      migrateWren('import "gui/toolkit" for IconButton\nvar b = IconButton.new("x", "L")\n'),
    ).toBe('import "gui/toolkit" for Button\nvar b = Button.new("L").look("icon").iconName("x")\n');
    expect(migrateWrench("        type: ToolButton\n")).toBe("        type: Button\n");
  });
});
