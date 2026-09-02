import { describe, expect, test } from "bun:test";
import { migrateSource, parseArgs } from "./migrate-toolkit-class-imports.mjs";

describe("migrate-toolkit-class-imports", () => {
  test("rewrites legacy named imports while preserving local names and syntax", () => {
    const before = [
      'import type { Box, Window as Panel } from "../sdk/gui/toolkit.ts";',
      'import { Widget as Base, SplitView, "Box" as Quoted } from "../sdk/gui/toolkit.ts";',
      'import { Box } from "../sdk/gui/toolkit.ts?cache=1";',
      "",
      "const unchanged = true;",
    ].join("\n");

    const result = migrateSource("fixture.ts", before);

    expect(result.text).toBe(
      [
        'import type { RBox as Box, RWindow as Panel } from "../sdk/gui/toolkit.ts";',
        'import { RWidget as Base, RSplitView as SplitView, "RBox" as Quoted } from "../sdk/gui/toolkit.ts";',
        'import { Box } from "../sdk/gui/toolkit.ts?cache=1";',
        "",
        "const unchanged = true;",
      ].join("\n"),
    );
    expect(result.changes).toHaveLength(5);
  });

  test("is idempotent and ignores namespace or unrelated imports", () => {
    const source = [
      'import * as Toolkit from "../sdk/gui/toolkit.ts";',
      'import { RBox as Box, Button } from "../sdk/gui/toolkit.ts";',
      'import { Box } from "../sdk/gui/widgets/box.ts";',
    ].join("\n");

    const result = migrateSource("fixture.ts", source);

    expect(result.text).toBe(source);
    expect(result.changes).toHaveLength(0);
  });

  test("normalizes unaliased R and r bindings already imported from the toolkit", () => {
    const before = [
      'import { RBox, rAccent, RButton as Action, rForeground } from "../sdk/gui/toolkit.ts";',
      'import { type RTreeNode } from "../sdk/gui/toolkit.ts";',
    ].join("\n");

    const result = migrateSource("fixture.ts", before);

    expect(result.text).toBe(
      [
        'import { RBox as Box, rAccent as accent, RButton as Action, rForeground as fg } from "../sdk/gui/toolkit.ts";',
        'import { type RTreeNode as TreeNode } from "../sdk/gui/toolkit.ts";',
      ].join("\n"),
    );
    expect(migrateSource("fixture.ts", result.text).text).toBe(result.text);
  });

  test("does not strip R from natural toolkit names", () => {
    const source = [
      'import { Radio, RichTextEditor, type ReadSignal } from "../sdk/gui/toolkit.ts";',
      "const radio = new Radio();",
      'const editor = new RichTextEditor("word-processor");',
      "const read = null as unknown as ReadSignal<string>;",
    ].join("\n");

    const result = migrateSource("fixture.ts", source);

    expect(result.text).toBe(source);
    expect(result.changes).toHaveLength(0);
  });

  test("uses a semantic color suffix when the preferred helper alias is shadowed", () => {
    const source = [
      'import { rInput } from "../sdk/gui/toolkit.ts";',
      "function field() {",
      "  const input = new Input();",
      "  return input.bg(rInput());",
      "}",
    ].join("\n");

    expect(migrateSource("fixture.ts", source).text).toBe(
      [
        'import { rInput as inputColor } from "../sdk/gui/toolkit.ts";',
        "function field() {",
        "  const input = new Input();",
        "  return input.bg(inputColor());",
        "}",
      ].join("\n"),
    );
  });

  test("rejects a helper when both semantic aliases are shadowed", () => {
    const source = [
      'import { rAccent } from "../sdk/gui/toolkit.ts";',
      "const accent = legacyAccent;",
      "const accentColor = customAccent;",
      "const color = rAccent(0.5);",
    ].join("\n");

    expect(() => migrateSource("fixture.ts", source)).toThrow(
      "local binding accentColor collides with a declaration",
    );
  });

  test("keeps typed and legacy color helpers distinct without retained terminology", () => {
    const source = [
      'import { accent, rAccent } from "../sdk/gui/toolkit.ts";',
      "const css = accent(0.5);",
      "const typed = rAccent(0.5);",
    ].join("\n");

    expect(migrateSource("fixture.ts", source).text).toBe(
      [
        'import { accent, rAccent as accentColor } from "../sdk/gui/toolkit.ts";',
        "const css = accent(0.5);",
        "const typed = accentColor(0.5);",
      ].join("\n"),
    );
  });

  test("helpers-only mode leaves legacy widget classes unchanged", () => {
    const source = [
      'import { Window, Box, accent, rAccent } from "../sdk/gui/toolkit.ts";',
      "const root = new Window().child(new Box()).bg(accent(0.1));",
      "const typed = rAccent(0.5);",
    ].join("\n");

    expect(migrateSource("fixture.ts", source, { helpersOnly: true }).text).toBe(
      [
        'import { Window, Box, accent, rAccent as accentColor } from "../sdk/gui/toolkit.ts";',
        "const root = new Window().child(new Box()).bg(accent(0.1));",
        "const typed = accentColor(0.5);",
      ].join("\n"),
    );
  });

  test("does not rewrite another specifier for the same imported helper", () => {
    const before = [
      'import { rForeground, rForeground as retainedFg } from "../sdk/gui/toolkit.ts";',
      "const a = rForeground(0.5);",
      "const b = retainedFg(0.25);",
    ].join("\n");

    expect(migrateSource("fixture.ts", before).text).toBe(
      [
        'import { rForeground as fg, rForeground as retainedFg } from "../sdk/gui/toolkit.ts";',
        "const a = fg(0.5);",
        "const b = retainedFg(0.25);",
      ].join("\n"),
    );
  });

  test("canonicalizes widget modules and gives unaliased implementations semantic locals", () => {
    const before = [
      'import { RBox, } from "../sdk/gui/widgets/box.ts";',
      'import { RButton as Action } from "../sdk/gui/widgets/button.ts";',
      'import type { RLabel as Caption } from "../sdk/gui/widgets/label.ts";',
      'import { rAccent, rForeground as textColor } from "../sdk/gui/widgets/widget.ts";',
    ].join("\n");

    const result = migrateSource("fixture.ts", before);

    expect(result.text).toBe(
      [
        'import { RBox as Box, RButton as Action, rAccent as accent, rForeground as textColor } from "../sdk/gui/toolkit.ts";',
        'import type { RLabel as Caption } from "../sdk/gui/toolkit.ts";',
      ].join("\n"),
    );
    expect(migrateSource("fixture.ts", result.text).text).toBe(result.text);
  });

  test("renames bound references without touching shadowed locals", () => {
    const before = [
      'import { RBox } from "../sdk/gui/widgets/box.ts";',
      'import { rAccent } from "../sdk/gui/widgets/widget.ts";',
      "const root = new RBox();",
      "const color = rAccent(0.5);",
      "function shadow(RBox, rAccent) { return [RBox, rAccent]; }",
      "const again = new RBox();",
    ].join("\n");

    expect(migrateSource("js/fixture.ts", before).text).toBe(
      [
        'import { RBox as Box, rAccent as accent } from "../sdk/gui/toolkit.ts";',
        "const root = new Box();",
        "const color = accent(0.5);",
        "function shadow(RBox, rAccent) { return [RBox, rAccent]; }",
        "const again = new Box();",
      ].join("\n"),
    );
  });

  test("merges a clean widget import into the matching toolkit import", () => {
    const before = [
      'import { RBox as Box } from "../sdk/gui/toolkit.ts";',
      'import { RButton as Button } from "../sdk/gui/widgets/button.ts";',
      'import { rAccent } from "../sdk/gui/widgets/widget.ts";',
    ].join("\n");

    expect(migrateSource("fixture.ts", before).text).toBe(
      [
        'import { RBox as Box, RButton as Button, rAccent as accent } from "../sdk/gui/toolkit.ts";',
      ].join("\n"),
    );
  });

  test("consolidates multiple direct widget imports when no toolkit import exists", () => {
    const before = [
      'import { RBox } from "../sdk/gui/widgets/box.ts";',
      'import { RButton } from "../sdk/gui/widgets/button.ts";',
      "const box = new RBox();",
      "const button = new RButton();",
    ].join("\n");
    expect(migrateSource("js/fixture.ts", before).text).toBe(
      [
        'import { RBox as Box, RButton as Button } from "../sdk/gui/toolkit.ts";',
        "const box = new Box();",
        "const button = new Button();",
      ].join("\n"),
    );
  });

  test("does not duplicate an implementation already present in the toolkit import", () => {
    const before = [
      'import { RButton as Button } from "../sdk/gui/toolkit.ts";',
      'import { RButton } from "../sdk/gui/widgets/button.ts";',
    ].join("\n");
    expect(migrateSource("fixture.ts", before).text).toBe(
      'import { RButton as Button } from "../sdk/gui/toolkit.ts";',
    );
  });

  test("deduplicates a direct widget implementation against a normalized toolkit import", () => {
    const before = [
      'import { RBox } from "../sdk/gui/toolkit.ts";',
      'import { RBox } from "../sdk/gui/widgets/box.ts";',
    ].join("\n");
    expect(migrateSource("fixture.ts", before).text).toBe(
      'import { RBox as Box } from "../sdk/gui/toolkit.ts";',
    );
  });

  test("rejects a commented duplicate that cannot be safely merged", () => {
    const before = [
      'import { RBox } from "../sdk/gui/toolkit.ts";',
      'import { /* provenance */ RBox } from "../sdk/gui/widgets/box.ts";',
    ].join("\n");
    expect(() => migrateSource("fixture.ts", before)).toThrow("local binding Box collides");
  });

  test("applies the legacy toolkit rewrite while merging", () => {
    const before = [
      'import { Box } from "../sdk/gui/toolkit.ts";',
      'import { RBox } from "../sdk/gui/widgets/box.ts";',
    ].join("\n");
    expect(migrateSource("fixture.ts", before).text).toBe(
      'import { RBox as Box } from "../sdk/gui/toolkit.ts";',
    );
  });

  test("keeps comments by leaving commented imports separate", () => {
    const before = [
      'import { RBox as Box } from "../sdk/gui/toolkit.ts";',
      'import { /* keep this provenance */ RButton as Button } from "../sdk/gui/widgets/button.ts";',
    ].join("\n");
    const result = migrateSource("fixture.ts", before);
    expect(result.text).toContain("/* keep this provenance */");
    expect(result.text).toContain("../sdk/gui/toolkit.ts");
    expect(result.text).toContain("RButton as Button");
  });

  test("rejects local binding collisions instead of guessing", () => {
    const before = [
      'import { Button } from "../sdk/gui/toolkit.ts";',
      'import { RButton } from "../sdk/gui/widgets/button.ts";',
    ].join("\n");
    expect(() => migrateSource("fixture.ts", before)).toThrow("local binding Button collides");
  });

  test("rejects collisions introduced by normalizing an existing toolkit import", () => {
    const before = [
      'import { RBox } from "../sdk/gui/toolkit.ts";',
      'import { unrelated as Box } from "./other.ts";',
    ].join("\n");
    expect(() => migrateSource("fixture.ts", before)).toThrow("local binding Box collides");
  });

  test("rejects widget exports that the canonical toolkit does not expose", () => {
    expect(() =>
      migrateSource(
        "fixture.ts",
        'import { RPreviewStamp } from "../sdk/gui/widgets/preview-stamp.ts";',
      ),
    ).toThrow("not exported by sdk/gui/toolkit.ts");
  });

  test("accepts only explicit source paths and --write", () => {
    expect(parseArgs(["--write", "--helpers-only", "js/example.tsx"])).toEqual({
      help: false,
      write: true,
      helpersOnly: true,
      paths: ["js/example.tsx"],
    });
    expect(() => parseArgs(["--nope", "js/example.ts"])).toThrow("unknown argument");
    expect(() => parseArgs([])).toThrow("at least one");
  });
});
