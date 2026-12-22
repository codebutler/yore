import { required as requireFixture } from "../../std/testing/required.ts";
// The designer metadata the generator wrote (sdk/wren/generated/designer/)
// against the widgets and the generated Wren classes: every @wren-control
// widget builds; each Properties row's setter takes its default and its
// reader gives it back; and every row is a property of the generated class,
// so a Properties row can never edit something the Wren class lacks.

import { describe, expect, test } from "bun:test";
import { lineage, type ClassDesc } from "../bindings/define.ts";
import type { DesignValue } from "../bindings/designer.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { GENERATED_MODULES } from "../generated/index.ts";
import * as Toolkit from "../../gui/toolkit.ts";
import { Color } from "../../std/color.ts";
import { Font } from "../../std/font.ts";
import { Insets } from "../../std/insets.ts";
import { storedValue } from "./designer.ts";

type AnyWidget = Record<string, (value?: unknown) => unknown> & { dispose(): void };

/** A stored value as its setter takes it. */
function live(kind: string, value: DesignValue): unknown {
  if (value === null) return null;
  if (kind === "color") return Color.parse(String(value));
  if (kind === "font") return Font.parse(String(value));
  if (kind === "insets") return Insets.parse(String(value));
  if (kind === "list") return String(value) === "" ? [] : String(value).split("\n");
  return value;
}

describe("designer metadata", () => {
  test("covers every control Wrench's Toolbox offers", () => {
    expect(DESIGNER_CONTROLS.map((c) => c.widget)).toEqual([
      "AddressField",
      "Artboard",
      "AssistantCharacter",
      "AudioPlayer",
      "Badge",
      "Box",
      "Button",
      "Canvas",
      "Checkbox",
      "CodeEditor",
      "ColorPicker",
      "ColorPickerPanel",
      "ColumnBrowser",
      "Console",
      "DataTable",
      "DockLayout",
      "DocumentLayout",
      "EmptyState",
      "EngineSurface",
      "FileList",
      "FolderList",
      "FormRow",
      "Frame",
      "Icon",
      "IconGrid",
      "Image",
      "Input",
      "Link",
      "ListDetail",
      "ListView",
      "MarkdownView",
      "MediaControls",
      "MeshView",
      "Notice",
      "PdfPages",
      "Preview",
      "Progress",
      "PropertyGrid",
      "Radio",
      "Repeater",
      "RichTextEditor",
      "SearchField",
      "Segmented",
      "Select",
      "Shape",
      "ShareStatus",
      "Sheet",
      "Sidebar",
      "Slide",
      "Slider",
      "Spacer",
      "SplitView",
      "StatTile",
      "StatusBar",
      "StatusToggle",
      "TabbedPane",
      "Table",
      "TerminalSurface",
      "Text",
      "TextArea",
      "Throbber",
      "TileGrid",
      "Timer",
      "Toolbar",
      "ToolbarSeparator",
      "ToolPalette",
      "Tree",
      "VectorCanvas",
      "VideoPlayer",
      "WebView",
    ]);
  });

  test("@wren-default auto marks a row derived: padding, radius and the accessible name, on the controls that list them", () => {
    const derived = (widget: string) =>
      requireFixture(
        DESIGNER_CONTROLS.find((c) => c.widget === widget),
        "designer.test.ts:105: expected DESIGNER_CONTROLS.find((c) => c.widget === widget)",
      )
        .rows.filter((r) => r.derived)
        .map((r) => r.key)
        .sort();
    // Every control's Accessible Name is derived: its default is the name the widget gives itself.
    expect(derived("Button")).toEqual(["ariaLabel", "font", "padding", "rounded"]);
    expect(derived("Text")).toEqual(["ariaLabel", "padding", "rounded"]);
    expect(derived("Box")).toEqual(["ariaLabel", "padding", "rounded"]);
    expect(derived("Input")).toEqual(["ariaLabel"]);
  });

  test("a placed container's flow rows and a text row's format are declarations", () => {
    const flowing = DESIGNER_CONTROLS.filter((c) => c.flowBy).map((c) => [c.widget, c.flowBy]);
    expect(flowing).toEqual([
      ["Box", { direction: "flow", columns: "gridColumns", rowSizes: "gridRowSizes" }],
    ]);
    const formatted = DESIGNER_CONTROLS.flatMap((c) =>
      c.rows.flatMap((r) => (r.format ? [`${c.widget}.${r.key}:${r.format}`] : [])),
    ).sort();
    expect(formatted).toEqual([
      "Box.gridRowSizes:tracks",
      "Button.iconName:icon",
      "ColorPicker.iconName:icon",
      "Icon.iconName:icon",
      "StatusToggle.iconName:icon",
    ]);
  });

  // A tray kind (Timer) is made at run time from its rows, not built here.
  for (const control of DESIGNER_CONTROLS.filter((c) => !c.tray))
    test(`${control.widget}: builds, and every row round-trips its default`, () => {
      const Widget = (Toolkit as unknown as Record<string, new () => AnyWidget>)[control.widget];
      const widget = new Widget();
      for (const row of control.rows) {
        expect(typeof widget[row.setter]).toBe("function");
        expect(typeof widget[row.reader]).toBe("function");
        // A formula row holds no stored value to round-trip.
        if (row.kind === "formula") continue;
        // A NAME default (`{ name: true }`) is the control's name.
        const stored =
          row.default !== null && typeof row.default === "object" ? "name1" : row.default;
        widget[row.setter].call(widget, live(row.kind, stored as DesignValue));
        expect([row.key, storedValue(widget[row.reader].call(widget))]).toEqual([row.key, stored]);
      }
      widget.dispose();
    });

  for (const control of DESIGNER_CONTROLS)
    test(`${control.widget}: every row and event is a member of the generated class`, () => {
      const desc = GENERATED_MODULES.flatMap((m) => m.descriptors).find(
        (d) => d.kind !== "topic" && d.name === control.widget,
      ) as ClassDesc;
      const props = new Set(lineage(desc).flatMap((c) => Object.keys(c.props)));
      const events = new Set(lineage(desc).flatMap((c) => Object.keys(c.events)));
      for (const row of control.rows)
        expect([row.key, props.has(row.key)]).toEqual([row.key, true]);
      for (const event of control.events)
        expect([event.name, events.has(event.name)]).toEqual([event.name, true]);
    });
});
