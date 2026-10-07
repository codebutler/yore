import { describe, expect, test } from "bun:test";
import { migrateCode, migrateWren, migrateWrench } from "./migrate-text-widgets.mjs";

describe("migrate-text-widgets", () => {
  test("rewrites constructors, references and the toolkit import", () => {
    const before = [
      'import { Box, Label, Span, Heading, SectionHeader, type Button } from "../../sdk/gui/toolkit.ts";',
      'const a = new Label("x").size(12);',
      'const b = new Span(run("y").bold(), " z").mono();',
      "const c = new Heading(1, title).mT(4);",
      "const d = new SectionHeader();",
      "let e: Label | null = null;",
      "if (x instanceof Span) {}",
      "",
    ].join("\n");
    const { source, notes } = migrateCode("apps/x/view.ts", before);
    expect(notes).toEqual([]);
    expect(source).toBe(
      [
        'import { Box, type Button, Text } from "../../sdk/gui/toolkit.ts";',
        'const a = new Text("x").size(12);',
        'const b = new Text(run("y").bold(), " z").style("inline").mono();',
        'const c = new Text(title).style("heading1").mT(4);',
        'const d = new Text().style("section");',
        "let e: Text | null = null;",
        "if (x instanceof Text) {}",
        "",
      ].join("\n"),
    );
  });

  test("points a direct widget import at text.ts and notes a subclass", () => {
    const before = [
      'import { Span as TitleSpan } from "../widgets/span.ts";',
      "export class Chevron extends TitleSpan {}",
      "",
    ].join("\n");
    const { source, notes } = migrateCode("sdk/gui/internal/x.ts", before);
    expect(source).toContain('import { Text } from "../widgets/text.ts";');
    expect(source).toContain("extends Text {}");
    expect(notes).toHaveLength(1);
  });

  test("refuses a file where Text means something else", () => {
    const before = 'import { Label } from "./toolkit.ts";\nconst t: Text = node;\nnew Label();\n';
    const { source, notes } = migrateCode("sdk/x.ts", before);
    expect(source).toBe(before);
    expect(notes).toHaveLength(1);
  });

  test("reports a non-literal heading level", () => {
    const before = 'import { Heading } from "./toolkit.ts";\nnew Heading(block.level);\n';
    const { source, notes } = migrateCode("sdk/x.ts", before);
    expect(source).toContain("new Text(block.level)");
    expect(notes).toHaveLength(1);
  });

  test("migrates Wren and .wrench forms", () => {
    expect(
      migrateWren(
        'import "gui/toolkit" for Text, Button\nvar a = Text.new("x")\nvar b = Text.new("y").style("inline").size(3)\nvar h = Text.new("T").style("heading1")',
      ),
    ).toBe(
      'import "gui/toolkit" for Text, Button\nvar a = Text.new("x")\nvar b = Text.new("y").style("inline").size(3)\nvar h = Text.new("T").style("heading1")',
    );
    expect(migrateWrench("      - id: c\n        type: Label\n        name: status\n")).toBe(
      "      - id: c\n        type: Text\n        name: status\n",
    );
  });
});
