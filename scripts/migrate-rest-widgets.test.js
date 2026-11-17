import { describe, expect, test } from "bun:test";
import { migrateFile } from "./migrate-rest-widgets.mjs";

/** @param {string} src */
const code = (src) => migrateFile("apps/x/view.ts", src).source;

describe("migrate-rest-widgets", () => {
  test("constructors become the merged widget plus its setting", () => {
    const before = [
      'import { Dot, Img, Tabs, ViewToggle, ComboBox, GroupBox, Fieldset, Panel, Line } from "../../sdk/gui/toolkit.ts";',
      "const a = new Dot(8);",
      "const b = new Img().w(16);",
      "const c = new Tabs(opts, { subtle: true });",
      "const d = new ViewToggle(views);",
      'const e = new ComboBox(["S", "M"]);',
      'const f = new GroupBox("Options");',
      "const g = new Fieldset();",
      'const h = new Panel("Storage");',
      'const i = new Line("down");',
      "",
    ].join("\n");
    const out = code(before);
    expect(out).toContain("new Badge().dot(8)");
    expect(out).toContain("new Image().lazy().fill().pixelated().w(16)");
    expect(out).toContain('new Segmented(opts, { variant: "subtle" })');
    expect(out).toContain('new Segmented(views, { variant: "icons" })');
    expect(out).toContain('new Select().options(["S", "M"])');
    expect(out).toContain('new Frame("Options")');
    expect(out).toContain("new Frame()");
    expect(out).toContain('new Frame("Storage").look("panel")');
    expect(out).toContain('new Shape("diagonalDown")');
  });

  test("a .wrench Line control becomes a Shape with its figure", () => {
    const before = [
      "      - id: c_v1",
      "        type: Line",
      "        name: gridV1",
      "        props:",
      "          direction: vertical",
      "",
    ].join("\n");
    const out = migrateFile("apps/wrench/samples/x.wrench", before).source;
    expect(out).toContain("type: Shape");
    expect(out).toContain("figure: verticalLine");
    expect(out).not.toContain("direction:");
  });
});
