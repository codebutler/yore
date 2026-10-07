import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";
import {
  migrateSource,
  migrateKernelTerminologySources,
  migrateReactiveHelpersSources,
  migrateWidgetInternalsSources,
  parseArgs,
  routeLegacyWidgetImportsSource,
} from "./migrate-toolkit-class-imports.mjs";

// Most cases here build a real TypeScript program. The widget-internals ones
// read all ~180 sdk/gui sources into it, so they cost seconds, not
// milliseconds, and bun's 5 s default timed them out on a busy machine
// (7.7-10 s were seen at load average ~45). This timeout is per-file; it does
// not leak into other test files. Explicit per-test timeouts below still win.
//
// Measured on an M-series laptop. No idle machine was available: the load
// average was 44-53 throughout, from other agents. "file" is two runs of
// the whole file. "+4 hogs" adds four `yes` processes on top of that (one run;
// the before column ran just these cases).
//
//   case                                   before sharing     after sharing
//                                          file / +4 hogs     file / +4 hogs
//   renames widget internals                3.2-8.2 / 7.7      5.4-5.6 / 6.6
//   preserves toolkit compatibility aliases 2.4-7.8 / 6.7      2.1-3.2 / 1.3
//   removes redundant natural type aliases  2.3-5.0 / 8.5      1.5-2.9 / 1.2
//   rejects reactive helper collisions      5.1-6.9 / 3.4      0.6-1.4 / 0.8
//   flips core retained imports             0.7-3.3 / 3.0      1.9-3.9 / 4.0
//
// "Sharing" is migrateWidgetInternalsSources reusing the parsed sdk/gui trees
// through the shared document registry. It cut the warm cases to 1-3 s. The
// first case to build a program still pays the cold parse (5-7 s under
// load), so the timeout is needed as well: 30 s is about 3.5x the worst case
// seen before sharing and 4.5x the worst after.
setDefaultTimeout(30_000);

describe("migrate-toolkit-class-imports", () => {
  test("flips core retained imports and compiler-renames unaliased references", () => {
    const before = [
      'import { RBox, RWindow as Panel } from "../sdk/gui/toolkit.ts";',
      "const box: RBox = new RBox();",
      "const panel = new Panel();",
    ].join("\n");
    expect(migrateSource("fixture.ts", before, { renameWidgetExports: true }).text).toBe(
      [
        'import { Box, Window as Panel } from "../sdk/gui/toolkit.ts";',
        "const box: Box = new Box();",
        "const panel = new Panel();",
      ].join("\n"),
    );
  });

  test("flips core static, dynamic, and indexed namespace properties", () => {
    const before = [
      'import * as tk from "../sdk/gui/toolkit.ts";',
      "const a = new tk.RBox();",
      'const b = new tk["RWindow"]();',
      'const dynamic = await import("../sdk/gui/toolkit.ts");',
      "const c = new dynamic.RSplitView();",
      'const d = new dynamic["RWidget"]();',
    ].join("\n");
    expect(migrateSource("fixture.ts", before, { renameWidgetExports: true }).text).toContain(
      "new tk.Box();",
    );
    expect(migrateSource("fixture.ts", before, { renameWidgetExports: true }).text).toContain(
      'new tk["Window"]();',
    );
    expect(migrateSource("fixture.ts", before, { renameWidgetExports: true }).text).toContain(
      "new dynamic.SplitView();",
    );
  });

  test("allows no-path natural-name planning", () => {
    expect(parseArgs(["--rename-widget-exports"]).renameWidgetExports).toBe(true);
  });

  test("routes legacy widget imports to private modules without renaming app bindings", () => {
    const before = [
      'import { Button, Box, Window as AppWindow, type Widget } from "../sdk/gui/toolkit.ts";',
      "const view: Widget = new Box();",
      "const win = new AppWindow(chrome).child(view).child(new Button());",
    ].join("\n");
    const after = [
      'import { Button } from "../sdk/gui/toolkit.ts";',
      'import { Box } from "../sdk/gui/internal/legacy/box.ts";',
      'import { Window as AppWindow } from "../sdk/gui/internal/legacy/window.ts";',
      'import { type Widget } from "../sdk/gui/internal/legacy/widget.ts";',
      "const view: Widget = new Box();",
      "const win = new AppWindow(chrome).child(view).child(new Button());",
    ].join("\n");

    const result = routeLegacyWidgetImportsSource("js/example.ts", before);

    expect(result.text).toBe(after);
    expect(result.unsupported).toEqual([]);
    expect(routeLegacyWidgetImportsSource("js/example.ts", result.text).changes).toHaveLength(0);
  });

  test("preserves natural toolkit names and syntax", () => {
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
        'import type { Box, Window as Panel } from "../sdk/gui/toolkit.ts";',
        'import { Widget as Base, SplitView, "Box" as Quoted } from "../sdk/gui/toolkit.ts";',
        'import { Box } from "../sdk/gui/toolkit.ts?cache=1";',
        "",
        "const unchanged = true;",
      ].join("\n"),
    );
    expect(result.changes).toHaveLength(0);
  });

  test("is idempotent and ignores namespace or unrelated imports", () => {
    const source = [
      'import * as Toolkit from "../sdk/gui/toolkit.ts";',
      'import { RBox as Box, Button } from "../sdk/gui/toolkit.ts";',
      'import { Box } from "../sdk/gui/widgets/box.ts";',
    ].join("\n");

    const result = migrateSource("fixture.ts", source);

    expect(result.text).toBe(
      [
        'import * as Toolkit from "../sdk/gui/toolkit.ts";',
        'import { RBox as Box, Button } from "../sdk/gui/toolkit.ts";',
      ].join("\n"),
    );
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

  test("renames typed color exports while preserving aliased and unaliased locals", () => {
    const before = [
      'import { rAccent as accent, rForeground, "rWindow" as bgWindow } from "../sdk/gui/toolkit.ts";',
      "const a = accent(0.5);",
      "const b = rForeground(0.7);",
      "const c = bgWindow();",
    ].join("\n");

    expect(migrateSource("fixture.ts", before, { typedColorsOnly: true }).text).toBe(
      [
        'import { accentColor as accent, foregroundColor as rForeground, "windowColor" as bgWindow } from "../sdk/gui/toolkit.ts";',
        "const a = accent(0.5);",
        "const b = rForeground(0.7);",
        "const c = bgWindow();",
      ].join("\n"),
    );
  });

  test("covers every public typed color rename", () => {
    const names = [
      ["rAccent", "accentColor"],
      ["rBackground", "backgroundColor"],
      ["rButton", "buttonColor"],
      ["rDanger", "dangerColor"],
      ["rForeground", "foregroundColor"],
      ["rHex", "hexColor"],
      ["rInherit", "inheritColor"],
      ["rInput", "inputColor"],
      ["rRgb", "rgbColor"],
      ["rSuccess", "successColor"],
      ["rTransparent", "transparentColor"],
      ["rWarning", "warningColor"],
      ["rWindow", "windowColor"],
    ];
    const before = `import { ${names.map(([name]) => `${name} as local${name.slice(1)}`).join(", ")} } from "../sdk/gui/toolkit.ts";`;
    const after = `import { ${names.map(([name, replacement]) => `${replacement} as local${name.slice(1)}`).join(", ")} } from "../sdk/gui/toolkit.ts";`;
    expect(migrateSource("fixture.ts", before, { typedColorsOnly: true }).text).toBe(after);
  });

  test("omits a redundant alias when the local already has the semantic name", () => {
    const before = 'import { rAccent as accentColor } from "../sdk/gui/toolkit.ts";';
    expect(migrateSource("fixture.ts", before, { typedColorsOnly: true }).text).toBe(
      'import { accentColor } from "../sdk/gui/toolkit.ts";',
    );
  });

  test("renames static toolkit namespace properties and preserves computed properties", () => {
    const before = [
      'import * as tk from "../sdk/gui/toolkit.ts";',
      "const a = tk.rAccent(0.5);",
      'const b = tk["rWindow"]();',
      "const name = getHelperName();",
      "const c = tk[name]();",
      'const dynamic = await import("../sdk/gui/toolkit.ts");',
      "const d = dynamic.rAccent();",
    ].join("\n");

    const result = migrateSource("fixture.ts", before, { typedColorsOnly: true });
    expect(result.text).toBe(
      [
        'import * as tk from "../sdk/gui/toolkit.ts";',
        "const a = tk.accentColor(0.5);",
        'const b = tk["windowColor"]();',
        "const name = getHelperName();",
        "const c = tk[name]();",
        'const dynamic = await import("../sdk/gui/toolkit.ts");',
        "const d = dynamic.rAccent();",
      ].join("\n"),
    );
    expect(result.unsupported).toEqual([
      "fixture.ts: computed toolkit namespace property on tk cannot be safely renamed",
      "fixture.ts: dynamic toolkit namespace property rAccent cannot be safely renamed",
    ]);
  });

  test("does not flag a bare dynamic toolkit import", () => {
    const source = [
      'const toolkit = await import("../sdk/gui/toolkit.ts");',
      "let assignedLater;",
    ].join("\n");
    const result = migrateSource("fixture.ts", source, { typedColorsOnly: true });
    expect(result.text).toBe(source);
    expect(result.changes).toHaveLength(0);
    expect(result.unsupported).toEqual([]);
  });

  test("renames public widget imports while preserving locals", () => {
    const before = [
      'import { RButton, RButton as Button, RButton as Action, RBadge as Badge } from "../sdk/gui/toolkit.ts";',
      "const a = new RButton();",
      "const b = new Button();",
      "const c = new Action();",
      "const d = new Badge();",
    ].join("\n");

    expect(migrateSource("fixture.ts", before, { renameWidgetExports: true }).text).toBe(
      [
        'import { Button as RButton, Button, Button as Action, Badge } from "../sdk/gui/toolkit.ts";',
        "const a = new RButton();",
        "const b = new Button();",
        "const c = new Action();",
        "const d = new Badge();",
      ].join("\n"),
    );
  });

  test("does not infer public renames from noncanonical aliases", () => {
    const source = 'import { RSegmentedOptions, RSidebarGroup } from "../sdk/gui/toolkit.ts";';
    expect(migrateSource("fixture.ts", source, { renameWidgetExports: true }).text).toBe(
      'import { RSegmentedOptions, SidebarGroup as RSidebarGroup } from "../sdk/gui/toolkit.ts";',
    );
  });

  test("resolves source-relative toolkit imports without broadening ./toolkit.ts", () => {
    const source = 'import { RBadge as RetainedBadge } from "./toolkit.ts";';
    expect(
      migrateSource("sdk/gui/window-surface.ts", source, { renameWidgetExports: true }).text,
    ).toBe('import { Badge as RetainedBadge } from "./toolkit.ts";');
    expect(migrateSource("js/fixture.ts", source, { renameWidgetExports: true }).text).toBe(source);
  });

  test("does not crash on uninitialized declarations", () => {
    const source = ["let toolkit;", "let value;", "const later = toolkit;"].join("\n");
    const result = migrateSource("fixture.ts", source, { renameWidgetExports: true });
    expect(result.text).toBe(source);
    expect(result.changes).toHaveLength(0);
    expect(result.unsupported).toEqual([]);
  });

  test("renames static and dynamic widget namespace consumers", () => {
    const before = [
      'import * as tk from "../sdk/gui/toolkit.ts";',
      "const a = new tk.RButton();",
      'const b = new tk["RBadge"]();',
      'const dynamic = await import("../sdk/gui/toolkit.ts");',
      "const c = new dynamic.RButton();",
      'const d = new dynamic["RBadge"]();',
      "const name = getName();",
      "const e = tk[name]();",
      "const f = dynamic[name]();",
    ].join("\n");

    const result = migrateSource("fixture.ts", before, { renameWidgetExports: true });
    expect(result.text).toBe(
      [
        'import * as tk from "../sdk/gui/toolkit.ts";',
        "const a = new tk.Button();",
        'const b = new tk["Badge"]();',
        'const dynamic = await import("../sdk/gui/toolkit.ts");',
        "const c = new dynamic.Button();",
        'const d = new dynamic["Badge"]();',
        "const name = getName();",
        "const e = tk[name]();",
        "const f = dynamic[name]();",
      ].join("\n"),
    );
    expect(result.unsupported).toEqual([
      "fixture.ts: computed toolkit namespace property on tk cannot be safely renamed",
    ]);
  });

  test("renames dynamic widget destructuring", () => {
    const before = [
      'const { RButton: Button, RBadge: Badge, RButton, RBox: Box } = await import("../sdk/gui/toolkit.ts");',
      "const a = new Button();",
      "const b = new Badge();",
      "const c = new RButton();",
      "const d = new Box();",
    ].join("\n");

    expect(migrateSource("fixture.ts", before, { renameWidgetExports: true }).text).toBe(
      [
        'const { Button, Badge, Button: RButton, Box } = await import("../sdk/gui/toolkit.ts");',
        "const a = new Button();",
        "const b = new Badge();",
        "const c = new RButton();",
        "const d = new Box();",
      ].join("\n"),
    );
  });

  test("canonicalizes toolkit re-exports without duplicating natural names", () => {
    const before = [
      "export { RBadge, RBadge as Badge, RBox };",
      "export { RButton, RButton as Button };",
      "export { RBadge };",
      "export { RButton, RButton };",
    ].join("\n");

    expect(migrateSource("sdk/gui/toolkit.ts", before, { renameWidgetExports: true }).text).toBe(
      ["export { RBadge as Badge, RBox };", "export { RButton as Button };", "", ""].join("\n"),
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
      'import { Box, } from "../sdk/gui/widgets/box.ts";',
      'import { Button as Action } from "../sdk/gui/widgets/button.ts";',
      'import type { Text as Caption } from "../sdk/gui/widgets/text.ts";',
      'import { accentColor as accent, foregroundColor as textColor } from "../sdk/gui/widgets/widget.ts";',
    ].join("\n");

    const result = migrateSource("fixture.ts", before);

    expect(result.text).toBe(
      [
        'import { Box, Button as Action, accentColor as accent, foregroundColor as textColor } from "../sdk/gui/toolkit.ts";',
        'import type { Text as Caption } from "../sdk/gui/toolkit.ts";',
      ].join("\n"),
    );
    expect(migrateSource("fixture.ts", result.text).text).toBe(result.text);
  });

  test("renames bound references without touching shadowed locals", () => {
    const before = [
      'import { Box } from "../sdk/gui/widgets/box.ts";',
      'import { accentColor as accent } from "../sdk/gui/widgets/widget.ts";',
      "const root = new Box();",
      "const color = accent(0.5);",
      "function shadow(Box, accent) { return [Box, accent]; }",
      "const again = new Box();",
    ].join("\n");

    expect(migrateSource("js/fixture.ts", before).text).toBe(
      [
        'import { Box, accentColor as accent } from "../sdk/gui/toolkit.ts";',
        "const root = new Box();",
        "const color = accent(0.5);",
        "function shadow(Box, accent) { return [Box, accent]; }",
        "const again = new Box();",
      ].join("\n"),
    );
  });

  test("merges a clean widget import into the matching toolkit import", () => {
    const before = [
      'import { Box } from "../sdk/gui/toolkit.ts";',
      'import { Button as Action } from "../sdk/gui/widgets/button.ts";',
      'import { accentColor as accent } from "../sdk/gui/widgets/widget.ts";',
    ].join("\n");

    expect(migrateSource("fixture.ts", before).text).toBe(
      [
        'import { Box, Button as Action, accentColor as accent } from "../sdk/gui/toolkit.ts";',
      ].join("\n"),
    );
  });

  test("consolidates multiple direct widget imports when no toolkit import exists", () => {
    const before = [
      'import { Box } from "../sdk/gui/widgets/box.ts";',
      'import { Button } from "../sdk/gui/widgets/button.ts";',
      "const box = new Box();",
      "const button = new Button();",
    ].join("\n");
    expect(migrateSource("js/fixture.ts", before).text).toBe(
      [
        'import { Box, Button } from "../sdk/gui/toolkit.ts";',
        "const box = new Box();",
        "const button = new Button();",
      ].join("\n"),
    );
  });

  test("does not duplicate an implementation already present in the toolkit import", () => {
    const before = [
      'import { Button } from "../sdk/gui/toolkit.ts";',
      'import { Button } from "../sdk/gui/widgets/button.ts";',
    ].join("\n");
    expect(migrateSource("fixture.ts", before).text).toBe(
      'import { Button } from "../sdk/gui/toolkit.ts";',
    );
  });

  test("deduplicates a direct widget implementation against a normalized toolkit import", () => {
    const before = [
      'import { RBox } from "../sdk/gui/toolkit.ts";',
      'import { Box } from "../sdk/gui/widgets/box.ts";',
    ].join("\n");
    expect(migrateSource("fixture.ts", before).text).toBe(
      'import { Box } from "../sdk/gui/toolkit.ts";',
    );
  });

  test("rejects a commented duplicate that cannot be safely merged", () => {
    const before = [
      'import { RBox } from "../sdk/gui/toolkit.ts";',
      'import { /* provenance */ Box } from "../sdk/gui/widgets/box.ts";',
    ].join("\n");
    expect(() => migrateSource("fixture.ts", before)).toThrow("local binding Box collides");
  });

  test("deduplicates natural toolkit imports while merging", () => {
    const before = [
      'import { Box } from "../sdk/gui/toolkit.ts";',
      'import { Box } from "../sdk/gui/widgets/box.ts";',
    ].join("\n");
    expect(migrateSource("fixture.ts", before).text).toBe(
      'import { Box } from "../sdk/gui/toolkit.ts";',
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
      'import { Box as Button } from "../sdk/gui/widgets/box.ts";',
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
        'import { SelectionModel } from "../sdk/gui/widgets/selection-model.ts";',
      ),
    ).toThrow("not exported by sdk/gui/toolkit.ts");
  });

  test("renames widget internals with compiler-aware references", () => {
    const source = [
      "export class RWidget {}",
      'export const rShare = () => ({ token: "share" });',
      "export class RFancy extends RWidget {",
      "  color() { return rShare(); }",
      "}",
      "const value: RFancy = new RFancy();",
      "const REORDER_DRAG_VISUAL = 1;",
    ].join("\n");
    expect(
      migrateSource("sdk/gui/internal/widgets/fixture.ts", source, { renameWidgetInternals: true })
        .text,
    ).toBe(
      [
        "export class Widget {}",
        'export const shareColor = () => ({ token: "share" });',
        "export class Fancy extends Widget {",
        "  color() { return shareColor(); }",
        "}",
        "const value: Fancy = new Fancy();",
        "const REORDER_DRAG_VISUAL = 1;",
      ].join("\n"),
    );
  });

  test("preserves toolkit compatibility aliases during internal renames", () => {
    const root = process.cwd();
    const toolkitPath = resolve(root, "sdk/gui/toolkit.ts");
    const fixturePath = resolve(root, "sdk", "gui", "internal", "widgets", "fixture.ts");
    const toolkit = [
      'export { RWidget } from "./widgets/fixture.ts";',
      'export { RBox } from "./widgets/fixture.ts";',
      'export { RButton as Button } from "./widgets/fixture.ts";',
      'export { type RButton as ButtonType } from "./widgets/fixture.ts";',
      'export { rAccent as accentColor } from "./widgets/fixture.ts";',
    ].join("\n");
    const fixture = [
      "export class RWidget {}",
      "export class RBox extends RWidget {}",
      "export class RButton extends RBox {}",
      'export const rAccent = () => ({ token: "accent" });',
    ].join("\n");
    const result = migrateWidgetInternalsSources(
      new Map([
        [toolkitPath, toolkit],
        [fixturePath, fixture],
      ]),
    );
    expect(result.get(toolkitPath).text).toBe(
      [
        'export { Widget as RWidget } from "./widgets/fixture.ts";',
        'export { Box as RBox } from "./widgets/fixture.ts";',
        'export { Button } from "./widgets/fixture.ts";',
        'export { type Button as ButtonType } from "./widgets/fixture.ts";',
        'export { accentColor } from "./widgets/fixture.ts";',
      ].join("\n"),
    );
  });

  test("removes redundant natural type aliases before renaming", () => {
    const source = [
      "export interface RThing { value: string; }",
      "export type Thing = RThing;",
      'const value: RThing = { value: "ok" };',
    ].join("\n");
    expect(
      migrateSource("sdk/gui/internal/widgets/fixture.ts", source, { renameWidgetInternals: true })
        .text,
    ).toBe(
      [
        "export interface Thing { value: string; }",
        "",
        'const value: Thing = { value: "ok" };',
      ].join("\n"),
    );
  });

  test("renames the exact kernel terminology map through TS symbols", () => {
    const source = [
      'export type RetainedLifecycle = "detached";',
      'export type RetainedEventPhase = "capture";',
      "export type RetainedEvent = { type: string };",
      "export type RetainedEventResponse = { type: string };",
      "export type RetainedEventSink = (event: RetainedEvent) => void;",
      "export type RetainedState = { value: number };",
      "export type RetainedSnapshot = { state: RetainedState };",
      "export type RetainedRenderer<T, R> = (snapshot: RetainedSnapshot) => R;",
      "export type RetainedEventHandler = (event: RetainedEvent) => RetainedEventResponse;",
      "export class RetainedNode { state!: RetainedState; }",
      "export class RetainedKeyedChildren<T, K> {}",
      "export class MountedTree<T, R> { render!: RetainedRenderer<T, R>; }",
      "export function resetRetainedIdsForTest(): void {}",
      "export class DomRetainedRenderer {}",
      "export function setRetainedGlyphProvider(): void {}",
      "export function use(node: RetainedNode, handler: RetainedEventHandler): MountedTree<RetainedNode, RetainedSnapshot> {",
      "  resetRetainedIdsForTest(); setRetainedGlyphProvider();",
      "  return new MountedTree();",
      "}",
      "// RetainedNode bindRetained retainedEach mountRetained mountRetainedRoot",
      'const text = "RetainedNode";',
    ].join("\n");
    const result = migrateKernelTerminologySources(new Map([["kernel.ts", source]]), {
      tracked: false,
    });
    const output = result.get(resolve("kernel.ts")).text;
    const expected = [
      "WidgetLifecycle",
      "WidgetEventPhase",
      "WidgetEvent",
      "WidgetEventResponse",
      "WidgetEventSink",
      "WidgetState",
      "RenderSnapshot",
      "WidgetRenderer",
      "WidgetEventHandler",
      "WidgetNode",
      "KeyedChildren",
      "MountedWidgetTree",
      "resetWidgetIdsForTest",
      "DomWidgetRenderer",
      "setWidgetGlyphProvider",
    ];
    for (const name of expected) expect(output).toContain(name);
    expect(output).toContain(
      "// RetainedNode bindRetained retainedEach mountRetained mountRetainedRoot",
    );
    expect(output).toContain('const text = "RetainedNode";');
    expect(result.get(resolve("kernel.ts")).changes).toHaveLength(30);
    expect(
      migrateKernelTerminologySources(new Map([["kernel.ts", output]]), { tracked: false }).get(
        resolve("kernel.ts"),
      ).text,
    ).toBe(output);
  });

  test("updates type-only imports, re-exports, and JavaScript dynamic imports", () => {
    const sources = new Map([
      ["kernel.ts", "export class RetainedNode {}"],
      [
        "consumer.ts",
        [
          'import type { RetainedNode as Node } from "./kernel.ts";',
          "export { Node };",
          "export const value: Node = null as unknown as Node;",
        ].join("\n"),
      ],
      [
        "consumer.mjs",
        [
          'const { RetainedNode } = await import("./kernel.ts");',
          "const value = new RetainedNode();",
        ].join("\n"),
      ],
    ]);
    const results = migrateKernelTerminologySources(sources, { tracked: false });
    expect(results.get(resolve("consumer.ts")).text).toContain(
      'import type { WidgetNode as Node } from "./kernel.ts";',
    );
    expect(results.get(resolve("consumer.mjs")).text).toContain("const { WidgetNode }");
  });

  // The only whole-project case, but no longer a whole-project PARSE: a
  // rename location is always a literal occurrence of the renamed
  // identifier's text, and a rewritten relative import specifier always
  // contains the moved module's basename — so migrateKernelTerminologySources
  // scans every tracked file's raw text for those substrings and only builds
  // the TypeScript program over files that could possibly match (here: the
  // codemod's own source + test file, whose old names live in string
  // literals, plus vendor/codemirror.mjs's unrelated `MountedTree` class, plus
  // the handful of files each rename's declaration lives in). That cut this
  // from "parse+bind ~2400 tracked files" to "parse ~6".
  //
  // Measured on an M-series laptop, isolated test run (`bun test … -t
  // "idempotent against an already-migrated"`): 15.3-16.5 s whole-project
  // before the redundant pre-parse was removed, 9.6-10.1 s after. Scoping
  // the program's root files (below): 2.0-3.8 s at load average 25-101
  // (other agents on a shared machine; no idle machine was available).
  // CI's `check (checks, xs)` job was timing out at the prior 60 s even
  // after the pre-parse fix (measured 60-63 s there), which is why this had
  // to shrink rather than just get a longer budget.
  test("is idempotent against an already-migrated tracked project", () => {
    const results = migrateKernelTerminologySources();
    const changes = [...results.values()].flatMap((result) => result.changes);
    expect(changes).toHaveLength(0);
  });

  // The idempotence test above only exercises the zero-rename path, where
  // findRenameLocations never runs. Prove the scoped root set still finds a
  // REAL cross-file rename: override the kernel declaration file with
  // RetainedNode reverted to its pre-migration name, add a synthetic
  // consumer that imports and uses it, and confirm both get renamed exactly
  // as they would with an unscoped (every-tracked-file) program.
  test("renames a real declaration and its cross-file reference under a scoped tracked program", () => {
    const overrides = new Map([
      [
        "sdk/gui/widget-kernel.ts",
        [
          "export class RetainedNode {}",
          "export class WidgetLifecycle {}",
          "export class WidgetEventPhase {}",
          "export class WidgetEventHandler {}",
          "export class KeyedChildren {}",
          "export class MountedWidgetTree {}",
          "export function resetWidgetIdsForTest(): void {}",
        ].join("\n"),
      ],
      [
        "apps/__migrate_rename_probe__.ts",
        [
          'import { RetainedNode } from "../sdk/gui/widget-kernel.ts";',
          "export function useProbe(node: RetainedNode): RetainedNode { return node; }",
        ].join("\n"),
      ],
    ]);
    const results = migrateKernelTerminologySources(overrides, { tracked: true });
    const kernel = results.get(resolve("sdk/gui/widget-kernel.ts"));
    const probe = results.get(resolve("apps/__migrate_rename_probe__.ts"));
    expect(kernel.text).toContain("export class WidgetNode {}");
    expect(kernel.text).not.toContain("RetainedNode");
    expect(probe.text).toBe(
      [
        'import { WidgetNode } from "../sdk/gui/widget-kernel.ts";',
        "export function useProbe(node: WidgetNode): WidgetNode { return node; }",
      ].join("\n"),
    );
  });

  test("rejects unresolved shapes and collisions", () => {
    expect(() =>
      migrateKernelTerminologySources(
        new Map([["kernel.ts", "export const value = { RetainedNode: true };\n"]]),
        { tracked: false },
      ),
    ).toThrow("unknown or out-of-scope symbol shape");
    expect(() =>
      migrateKernelTerminologySources(
        new Map([["kernel.ts", "export class RetainedNode {}\nconst WidgetNode = 1;\n"]]),
        { tracked: false },
      ),
    ).toThrow("local binding WidgetNode collides");
  });

  test("renames reactive helpers through toolkit and direct compiler-resolved imports", () => {
    const sources = new Map([
      ["sdk/gui/bind-retained.ts", "export function bindRetained() { return null as any; }"],
      ["sdk/gui/each.ts", "export function each() { return null as any; }"],
      [
        "sdk/gui/toolkit.ts",
        [
          'export { bindRetained } from "./bind-retained.ts";',
          'export { each as retainedEach } from "./each.ts";',
        ].join("\n"),
      ],
      [
        "fixture.ts",
        [
          'import { bindRetained, bindRetained as bindWidget, retainedEach as list } from "./sdk/gui/toolkit.ts";',
          'import { retainedEach as list } from "./sdk/gui/toolkit.ts";',
          'import { each as retainedEach } from "./sdk/gui/each.ts";',
          'import { bindRetained as bindWidget } from "./sdk/gui/bind-retained.ts";',
          "const x = bindRetained();",
          "const y = list();",
          "const q = list();",
          "const z = retainedEach();",
        ].join("\n"),
      ],
    ]);
    const results = migrateReactiveHelpersSources(sources);
    expect(results.get(resolve("sdk/gui/bind-retained.ts")).text).toContain(
      "export function bindWidget",
    );
    expect(results.get(resolve("sdk/gui/toolkit.ts")).text).toBe(
      [
        'export { bindWidget } from "./bind-retained.ts";',
        'export { each } from "./each.ts";',
      ].join("\n"),
    );
    expect(results.get(resolve("fixture.ts")).text).toBe(
      [
        'import { bindWidget, each as list } from "./sdk/gui/toolkit.ts";',
        'import { each } from "./sdk/gui/each.ts";',
        'import { bindWidget } from "./sdk/gui/bind-retained.ts";',
        "const x = bindWidget();",
        "const y = list();",
        "const q = list();",
        "const z = each();",
      ].join("\n"),
    );
    expect(
      migrateReactiveHelpersSources(
        new Map([...results].map(([path, result]) => [path, result.text])),
      ).get(resolve("fixture.ts")).changes,
    ).toHaveLength(0);
  });

  test("rejects reactive helper collisions and unsupported namespace properties", () => {
    expect(() =>
      migrateReactiveHelpersSources(
        new Map([
          ["sdk/gui/each.ts", "export function each() { return null as any; }"],
          [
            "fixture.ts",
            [
              'import { each as retainedEach } from "./sdk/gui/each.ts";',
              "const each = customEach;",
              "retainedEach();",
            ].join("\n"),
          ],
        ]),
      ),
    ).toThrow("local binding each collides");
    expect(() =>
      migrateReactiveHelpersSources(
        new Map([
          [
            "fixture.ts",
            ['import * as toolkit from "./sdk/gui/toolkit.ts";', "toolkit.bindRetained();"].join(
              "\n",
            ),
          ],
        ]),
      ),
    ).toThrow("unsupported form");
  });

  test("renames the mount API map and its TypeScript module literals", () => {
    const renameMap = new Map([
      ["mountRetainedRoot", "mountWidgetRoot"],
      ["mountRetained", "mountWidget"],
      ["mountRetainedToDocumentBody", "mountWidgetToDocumentBody"],
      ["mountRetainedPreviewStamp", "mountWidgetPreviewStamp"],
      ["mountRetainedDesktopIconLabel", "mountWidgetDesktopIconLabel"],
      ["RetainedSelectionMarqueeMount", "SelectionMarqueeMount"],
      ["mountRetainedSelectionMarquee", "mountWidgetSelectionMarquee"],
    ]);
    const declarationPaths = new Map([
      ["mountRetainedRoot", "sdk/gui/toolkit.ts"],
      ["mountRetained", "sdk/gui/window-chrome.ts"],
      ["mountRetainedToDocumentBody", "sdk/platform/retained-portal.ts"],
      ["mountRetainedPreviewStamp", "sdk/platform/retained-preview-stamp.ts"],
      ["mountRetainedDesktopIconLabel", "sdk/platform/retained-desktop-icon.ts"],
      ["RetainedSelectionMarqueeMount", "sdk/platform/retained-selection-marquee.ts"],
      ["mountRetainedSelectionMarquee", "sdk/platform/retained-selection-marquee.ts"],
    ]);
    const moduleRenames = new Map([
      [resolve("sdk/gui/retained.ts"), resolve("sdk/gui/widget-kernel.ts")],
      [resolve("sdk/platform/retained-portal.ts"), resolve("sdk/platform/widget-portal.ts")],
      [
        resolve("sdk/platform/retained-preview-stamp.ts"),
        resolve("sdk", "platform", "renderer", "dom", "widget-preview-stamp.ts"),
      ],
      [
        resolve("sdk/platform/retained-desktop-icon.ts"),
        resolve("sdk/platform/widget-desktop-icon.ts"),
      ],
      [
        resolve("sdk/platform/retained-selection-marquee.ts"),
        resolve("sdk/platform/widget-selection-marquee.ts"),
      ],
    ]);
    const sources = new Map([
      ["sdk/gui/toolkit.ts", "export class Widget { mountRetainedRoot(root: unknown) {} }"],
      [
        "sdk/gui/window-chrome.ts",
        "export interface WindowChrome { mountRetained(root: unknown): void }",
      ],
      [
        "sdk/platform/retained-portal.ts",
        "export function mountRetainedToDocumentBody(root: unknown) {}",
      ],
      [
        "sdk/platform/retained-preview-stamp.ts",
        "export function mountRetainedPreviewStamp(root: unknown) {}",
      ],
      [
        "sdk/platform/retained-desktop-icon.ts",
        "export function mountRetainedDesktopIconLabel(root: unknown) {}",
      ],
      [
        "sdk/platform/retained-selection-marquee.ts",
        [
          "export interface RetainedSelectionMarqueeMount {}",
          "export function mountRetainedSelectionMarquee(): RetainedSelectionMarqueeMount { return {}; }",
        ].join("\n"),
      ],
      [
        "consumer.ts",
        [
          'import { Widget } from "./sdk/gui/toolkit.ts";',
          'import type { WindowChrome } from "./sdk/gui/window-chrome.ts";',
          'import { mountRetainedToDocumentBody } from "./sdk/platform/retained-portal.ts";',
          "const chrome: WindowChrome = { mountRetained: () => {} };",
          "const root = new Widget(); root.mountRetainedRoot(null);",
          "mountRetainedToDocumentBody(null);",
          'const dynamic = await import("./sdk/platform/retained-preview-stamp.ts");',
          "dynamic.mountRetainedPreviewStamp(null);",
        ].join("\n"),
      ],
    ]);
    const migrated = migrateKernelTerminologySources(sources, {
      tracked: false,
      renameMap,
      declarationPaths,
      moduleRenames,
    });
    expect(migrated.get(resolve("consumer.ts")).text).toContain("mountWidgetRoot");
    expect(migrated.get(resolve("consumer.ts")).text).toContain("mountWidgetToDocumentBody");
    expect(migrated.get(resolve("consumer.ts")).text).toContain(
      '"./sdk/platform/renderer/dom/widget-preview-stamp.ts"',
    );
    for (const [path, result] of migrated) {
      expect(
        migrateKernelTerminologySources(new Map([[path, result.text]]), {
          tracked: false,
          renameMap,
          declarationPaths,
          moduleRenames,
        }).get(path).changes,
      ).toHaveLength(0);
    }
  });

  test("rejects a mount API target collision", () => {
    expect(() =>
      migrateKernelTerminologySources(
        new Map([
          [
            "sdk/gui/toolkit.ts",
            "export class Widget { mountRetainedRoot() {} mountWidgetRoot() {} }",
          ],
        ]),
        {
          tracked: false,
          renameMap: new Map([["mountRetainedRoot", "mountWidgetRoot"]]),
          declarationPaths: new Map([["mountRetainedRoot", "sdk/gui/toolkit.ts"]]),
        },
      ),
    ).toThrow("local binding mountWidgetRoot collides");
  });

  test("accepts only explicit source paths and --write", () => {
    expect(parseArgs(["--write", "--helpers-only", "js/example.tsx"])).toEqual({
      help: false,
      write: true,
      helpersOnly: true,
      renameWidgetExports: false,
      renameWidgetInternals: false,
      renameKernelTerminology: false,
      renameReactiveHelpers: false,
      renameMountApi: false,
      routeLegacyWidgets: false,
      typedColorsOnly: false,
      paths: ["js/example.tsx"],
    });
    expect(parseArgs(["--typed-colors-only", "js/example.ts"])).toEqual({
      help: false,
      write: false,
      helpersOnly: false,
      renameWidgetExports: false,
      renameWidgetInternals: false,
      renameKernelTerminology: false,
      renameReactiveHelpers: false,
      renameMountApi: false,
      routeLegacyWidgets: false,
      typedColorsOnly: true,
      paths: ["js/example.ts"],
    });
    expect(parseArgs(["--rename-typed-colors", "js/example.ts"]).typedColorsOnly).toBe(true);
    expect(parseArgs(["--rename-widget-exports", "js/example.ts"]).renameWidgetExports).toBe(true);
    expect(
      parseArgs(["--rename-widget-internals", "sdk/gui/toolkit.ts"]).renameWidgetInternals,
    ).toBe(true);
    expect(parseArgs(["--rename-kernel-terminology"]).renameKernelTerminology).toBe(true);
    expect(parseArgs(["--rename-reactive-helpers"]).renameReactiveHelpers).toBe(true);
    expect(parseArgs(["--rename-mount-api"]).renameMountApi).toBe(true);
    expect(parseArgs(["--route-legacy-widgets"]).routeLegacyWidgets).toBe(true);
    expect(() => parseArgs(["--nope", "js/example.ts"])).toThrow("unknown argument");
    expect(() => parseArgs(["--helpers-only", "--typed-colors-only", "js/example.ts"])).toThrow(
      "cannot be combined",
    );
    expect(() =>
      parseArgs(["--rename-widget-exports", "--typed-colors-only", "js/example.ts"]),
    ).toThrow("cannot be combined");
    expect(() =>
      parseArgs(["--rename-widget-internals", "--rename-widget-exports", "sdk/gui/toolkit.ts"]),
    ).toThrow("cannot be combined");
    expect(() => parseArgs([])).toThrow("at least one");
  });
});
