import { requiredProperty as requiredFixtureProperty } from "../../../std/testing/required.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
// Every Toolbox control is its toolkit widget (G1.3c-2b): each type builds
// from its defaults in both modes, every Properties row the widget answers
// reads back what was stored, every event names a real hook, and a widget a
// program made is recognized as its type. The generated designer metadata
// (sdk/wren/generated/designer/) is the one source; nothing is hand-listed.

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./registry.ts";
import {
  BUILTIN_DESIGNS,
  CONTAINER_DESIGN,
  containerDesign,
  containerNames,
  toolboxDesigns,
} from "./catalog.ts";
import { designTypeOf, widgetControlType } from "./widget-control.ts";
import type { ClassDesc } from "../../bindings/define.ts";
import { controlTypes } from "./registry.ts";
import { GENERATED_MODULES } from "../../generated/index.ts";
import { DESIGNER_CONTROLS } from "../../generated/designer/index.ts";
import { colorThemeValue } from "../../../platform/renderer/color-value.ts";
import { Checkbox, Color, Spacer, Text, type Widget } from "../../../gui/toolkit.ts";
import { DataTable } from "../../../gui/lists.ts";
import { iconAsset } from "../../../platform/renderer/icon-assets.ts";
import { widgetDesignMode } from "../../../gui/internal/widgets/widget.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import type { PropValue } from "../form-model.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

/** A value for a row other than its default, of the row's kind. */
function another(
  kind: string,
  current: PropValue,
  options?: readonly string[],
): PropValue | undefined {
  if (kind === "boolean") return !current;
  if (kind === "number") return typeof current === "number" ? current + 1 : 7;
  if (kind === "enum" && options?.length) return options.find((o) => o !== current);
  if (kind === "text" || kind === "multiline") return "Changed";
  return undefined;
}

describe("the Toolbox's controls are the toolkit widgets", () => {
  test("TerminalSurface is inert with a steady cursor only in the designer", () => {
    const type = BUILTIN_CONTROLS.type("TerminalSurface");
    const props = type.defaultProps("terminal1");
    const designed = type.build("design", props);
    const running = type.build("run", props);
    try {
      expect(widgetDesignMode(designed.widget)).toBe(true);
      expect(designed.widget.snapshot().state.semantics.inert).toBe(true);
      expect(designed.widget.snapshot().state.content.terminalSurface).toEqual({
        mode: "interactive",
        cursorBlink: false,
      });
      expect(widgetDesignMode(running.widget)).toBe(false);
      expect(running.widget.snapshot().state.semantics.inert).toBeUndefined();
      expect(running.widget.snapshot().state.content.terminalSurface).toEqual({
        mode: "interactive",
      });
    } finally {
      designed.dispose();
      running.dispose();
    }
  });

  test("every type builds from its defaults, in the designer and at run time", () => {
    expect(controlTypes().length).toBeGreaterThanOrEqual(19);
    for (const kind of controlTypes()) {
      const props = kind.defaultProps(
        `${kind.namePrefix[0].toLowerCase()}${kind.namePrefix.slice(1)}1`,
      );
      for (const mode of ["design", "run"] as const) {
        const instance = kind.build(mode, props);
        expect(designTypeOf(instance.widget)).toBe(kind.type);
        instance.dispose();
      }
    }
  });

  test("a row set on the control reads back as stored", () => {
    const skipped: string[] = [];
    for (const kind of controlTypes()) {
      for (const spec of kind.props) {
        if (spec.key === "name" || ["left", "top", "width", "height"].includes(spec.key)) continue;
        // A fresh control per row: a range's min would clamp its value.
        const instance = kind.build("run", kind.defaultProps("x1"));
        const current = instance.get(spec.key);
        // Row Sizes takes shares, not any text.
        const next =
          spec.key === "gridRowSizes"
            ? "1 2"
            : another(
                spec.kind,
                current,
                "options" in spec ? spec.options.map((o) => o.value) : undefined,
              );
        // A formula row stores a binding, not a value of its own.
        if (spec.kind === "formula") {
          instance.dispose();
          continue;
        }
        if (next === undefined) skipped.push(`${kind.type}.${spec.key}`);
        else {
          instance.set(spec.key, next);
          expect([kind.type, spec.key, instance.get(spec.key)]).toEqual([
            kind.type,
            spec.key,
            next,
          ]);
        }
        instance.dispose();
      }
    }
    // Colours, fonts, lists, paths and sizing are exercised by their own
    // tests (props.test.ts, the samples); nothing else is left out.
    expect(skipped.every((s) => !/\.(text|value|checked|enabled|tag)$/.test(s))).toBe(true);
  }, 15_000);

  test("a Button and a Text have a Selected row (default off) that round-trips; others do not", () => {
    // A Text's Selected row turns its Selected look on (Clock's today).
    for (const type of ["Button", "Text"]) {
      const kind = BUILTIN_CONTROLS.type(type);
      const row = kind.props.find((spec) => spec.key === "selected");
      expect(row).toMatchObject({ label: "Selected", kind: "boolean" });
      expect(kind.defaultProps("control1").selected).toBe(false);
      const control = kind.build("run", kind.defaultProps("control1"));
      try {
        expect(control.get("selected")).toBe(false);
        control.set("selected", true);
        expect(control.get("selected")).toBe(true);
        expect(control.widget.isSelected()).toBe(true);
        control.set("selected", false);
        expect(control.get("selected")).toBe(false);
      } finally {
        control.dispose();
      }
    }
    for (const other of ["Checkbox", "Box"])
      expect(BUILTIN_CONTROLS.type(other).props.some((spec) => spec.key === "selected")).toBe(
        false,
      );
  });

  test("a Button has a Focus On Press row (default on) that reaches the press policy", () => {
    const kind = BUILTIN_CONTROLS.type("Button");
    const row = kind.props.find((spec) => spec.key === "focusOnPress");
    expect(row).toMatchObject({ label: "Focus On Press", kind: "boolean" });
    expect(kind.defaultProps("button1").focusOnPress).toBe(true);
    const button = kind.build("run", { ...kind.defaultProps("button1"), focusOnPress: false });
    try {
      expect(button.get("focusOnPress")).toBe(false);
      expect(widgetKernel(button.widget).state.control.pressFocus).toBe("keep");
      button.set("focusOnPress", true);
      expect(button.get("focusOnPress")).toBe(true);
      expect(widgetKernel(button.widget).state.control.pressFocus).toBeUndefined();
    } finally {
      button.dispose();
    }
    for (const other of ["Text", "Checkbox", "Box"])
      expect(BUILTIN_CONTROLS.type(other).props.some((spec) => spec.key === "focusOnPress")).toBe(
        false,
      );
  });

  test("every event a control lists is one it can raise", () => {
    for (const kind of controlTypes()) {
      const instance = kind.build("run", kind.defaultProps("x1"));
      for (const event of kind.events)
        expect(() => {
          instance.on(event.name, () => {});
        }).not.toThrow();
      instance.dispose();
    }
  });

  test("the name stem is the widget's: button1, input1, listView1", () => {
    const stems = Object.fromEntries(controlTypes().map((k) => [k.type, k.namePrefix]));
    expect(stems.Button).toBe("Button");
    expect(BUILTIN_CONTROLS.type("Input").events[0]?.name).toBe("Input");
    expect(BUILTIN_CONTROLS.type("ListView").events[0]?.name).toBe("Change");
    expect(BUILTIN_CONTROLS.type("Button").events[0]?.name).toBe("Click");
  });

  test("a Label's Format Markdown formats its text; Text reads back as written", () => {
    const kind = BUILTIN_CONTROLS.type("Text");
    const label = kind.build("run", {
      ...kind.defaultProps("text1"),
      text: "Saved **report.txt** & `3` warnings",
      format: "markdown",
    });
    const shown = () => label.widget.state.content.text;
    // The widget shows it formatted (no ** or backticks); no access key.
    expect(shown()).toBe("Saved report.txt & 3 warnings");
    expect(label.get("text")).toBe("Saved **report.txt** & `3` warnings");
    // Plain again: shown as written.
    label.set("format", "plain");
    expect(shown()).toBe("Saved **report.txt** & `3` warnings");
    expect(label.get("text")).toBe("Saved **report.txt** & `3` warnings");
    label.set("format", "markdown");
    label.set("useMnemonic", false);
    expect(shown()).toBe("Saved report.txt & 3 warnings");
    // Code setting the text is read the same way, and reads back as set.
    (label.widget as Text).text("**Done**");
    expect(shown()).toBe("Done");
    expect(label.get("text")).toBe("**Done**");
    label.dispose();
  });
});

// The G1.5 gate: every public widget has designer metadata. Specialized
// controls may remain loadable from existing forms while hidden from the
// Toolbox's new-placement list.
describe("every public widget has designer metadata", () => {
  interface Desc {
    readonly name: string;
    readonly kind?: string;
    readonly extends?: Desc;
    readonly constructors?: Record<string, unknown>;
  }
  const lineage = (d: Desc | undefined): string[] => (d ? [d.name, ...lineage(d.extends)] : []);
  const placeable = GENERATED_MODULES.flatMap((m) => m.descriptors as readonly Desc[]).filter(
    (d) =>
      d.kind === "class" &&
      d.name !== "Widget" &&
      Object.keys(d.constructors ?? {}).length > 0 &&
      lineage(d).includes("Widget") &&
      !lineage(d).includes("Window") &&
      // A floating surface is a root a program opens, not a form control.
      !lineage(d).includes("Surface") &&
      !lineage(d).includes("Popover"),
  );

  test("each placeable widget has designer metadata; visible ones have a Toolbox tool", () => {
    expect(placeable.length).toBeGreaterThanOrEqual(28);
    const designed = new Set(DESIGNER_CONTROLS.filter((c) => !c.tray).map((c) => c.widget));
    const visible = new Set(
      DESIGNER_CONTROLS.filter((c) => !c.tray && c.toolbox !== "hidden").map((c) => c.widget),
    );
    const inToolbox = new Set(controlTypes().map((k) => k.type));
    expect(placeable.map((d) => d.name).filter((n) => !designed.has(n))).toEqual([]);
    expect([...visible].filter((n) => !inToolbox.has(n))).toEqual([]);
    expect([...inToolbox].filter((n) => !visible.has(n))).toEqual([]);
  });

  test("hidden controls remain supported for existing forms and Wren code", () => {
    const hidden = DESIGNER_CONTROLS.filter((c) => c.toolbox === "hidden").map((c) => c.widget);
    expect(hidden).toEqual(["ColorPickerPanel", "TileGrid"]);
    for (const type of hidden) {
      expect(controlTypes().some((control) => control.type === type)).toBe(false);
      expect(BUILTIN_CONTROLS.has(type)).toBe(true);
      expect(BUILTIN_CONTROLS.type(type).type).toBe(type);
    }
  });

  test("each tool has a glyph of its own and a size", () => {
    const icons = controlTypes().map((k) => k.icon);
    expect(icons.filter((icon) => !iconAsset(icon))).toEqual([]);
    expect(icons.filter((icon, i) => icons.indexOf(icon) !== i)).toEqual([]);
    for (const k of controlTypes()) {
      expect(k.defaultSize.width).toBeGreaterThan(0);
      expect(k.defaultSize.height).toBeGreaterThan(0);
    }
  });
});

describe("effective-value rows", () => {
  test("a stored padding of 0 sides is applied, not skipped as unchanged (a Button reads 3 16)", () => {
    const kind = BUILTIN_CONTROLS.type("Button");
    const control = kind.build("run", { ...kind.defaultProps("button1"), padding: "3 0" });
    expect(control.widget.state.layout.paddingLeft).toBe(0);
    expect(control.widget.state.layout.paddingRight).toBe(0);
    expect(control.get("padding")).toBe("3 0");
    control.dispose();
  });

  test("Corner Radius and the padding rows are on Box, Button and Text", () => {
    const rows = (type: string) => BUILTIN_CONTROLS.type(type).props.map((p) => p.key);
    for (const type of ["Box", "Button", "Text"]) {
      expect(rows(type)).toContain("rounded");
      expect(rows(type)).toContain("padding");
    }
    expect(rows("Input")).not.toContain("padding");
    expect(rows("Input")).not.toContain("rounded");
  });
});

describe("Text's Line Height and No Wrap rows", () => {
  const kind = BUILTIN_CONTROLS.type("Text");

  test("Text has both rows; no other control does", () => {
    const has = (type: string, key: string) =>
      BUILTIN_CONTROLS.type(type).props.some((p) => p.key === key);
    for (const key of ["lineHeight", "nowrap"]) {
      expect(has("Text", key)).toBe(true);
      for (const type of ["Box", "Button", "Input", "Checkbox"]) expect(has(type, key)).toBe(false);
    }
  });

  test("a new Text reads Line Height 1.2 (what a form's label is given) and wraps", () => {
    const control = kind.build("run", kind.defaultProps("label1"));
    expect(kind.defaultProps("label1")).toMatchObject({ lineHeight: 1.2, nowrap: false });
    expect(control.get("lineHeight")).toBe(1.2);
    expect(control.get("nowrap")).toBe(false);
    expect(control.widget.getLineHeight()).toBe(1.2);
    control.dispose();
  });

  test("stored values reach the widget; turning No Wrap off puts back the wrapping", () => {
    const control = kind.build("run", {
      ...kind.defaultProps("label1"),
      text: "a\nb",
      lineHeight: 1.05,
      nowrap: true,
    });
    expect(control.widget.getLineHeight()).toBe(1.05);
    expect(control.widget.isNowrap()).toBe(true);
    // Its typed line breaks and spaces stay, without wrapping.
    expect(control.widget.getText()).toBe("a\nb");
    expect(control.widget.state.paint.typography).toMatchObject({ pre: true, preWrap: false });
    control.set("nowrap", false);
    expect(control.widget.isNowrap()).toBe(false);
    expect(control.widget.state.paint.typography?.preWrap).toBe(true);
    expect(control.widget.state.paint.typography?.pre).toBeFalsy();
    control.set("lineHeight", 0);
    expect(control.widget.getLineHeight()).toBe(0);
    expect(control.widget.state.paint.typography?.lineHeight).toBe("normal");
    control.dispose();
  });
});

describe("Accessible Name", () => {
  const label = (type: string, props: Record<string, string | number | boolean | null>) => {
    const kind = BUILTIN_CONTROLS.type(type);
    const control = kind.build("run", props);
    const out = control.widget.state.semantics.label;
    control.dispose();
    return out;
  };

  test("every control has a derived Accessible Name row; a new one stores none", () => {
    for (const kind of controlTypes()) {
      const row = kind.design.rows.find((r) => r.key === "ariaLabel");
      expect([kind.type, row?.label, row?.derived]).toEqual([kind.type, "Accessible Name", true]);
      expect("ariaLabel" in kind.defaultProps("x1")).toBe(false);
    }
  });

  test("a stored name reaches a Button's semantics; clearing it takes it back", () => {
    const kind = BUILTIN_CONTROLS.type("Button");
    const control = kind.build("run", { ...kind.defaultProps("button1"), ariaLabel: "Divide" });
    expect(control.widget.state.semantics.label).toBe("Divide");
    expect(control.widget.getAriaLabel()).toBe("Divide");
    control.set("ariaLabel", "");
    expect(control.widget.state.semantics.label).toBeUndefined();
    expect(control.widget.getAriaLabel()).toBe("");
    control.dispose();
  });

  test("an icon Button's explicit name beats its caption, in either key order", () => {
    const icon = { look: "icon", iconName: "close" };
    expect(label("Button", { ...icon, text: "Save" })).toBe("Save");
    expect(label("Button", { ...icon, text: "Save", ariaLabel: "Divide" })).toBe("Divide");
    expect(label("Button", { ...icon, ariaLabel: "Divide", text: "Save" })).toBe("Divide");
    // An empty explicit name falls back to the caption.
    expect(label("Button", { ...icon, ariaLabel: "", text: "Save" })).toBe("Save");
    expect(label("Button", { ...icon, text: "Save", ariaLabel: "" })).toBe("Save");
  });

  test("setting the caption later keeps an explicit name", () => {
    const kind = BUILTIN_CONTROLS.type("Button");
    const control = kind.build("run", { look: "icon", iconName: "close", ariaLabel: "Divide" });
    control.set("text", "Save");
    expect(control.widget.getAriaLabel()).toBe("Divide");
    control.set("ariaLabel", "");
    expect(control.widget.getAriaLabel()).toBe("Save");
    control.dispose();
  });

  test("a titled Frame's explicit name beats its title, in either key order", () => {
    expect(label("Frame", { title: "Box" })).toBe("Box");
    expect(label("Frame", { title: "Box", ariaLabel: "Region" })).toBe("Region");
    expect(label("Frame", { ariaLabel: "Region", title: "Box" })).toBe("Region");
    expect(label("Frame", { ariaLabel: "", title: "Box" })).toBe("Box");
    expect(label("Frame", { title: "Box", ariaLabel: "" })).toBe("Box");
  });

  test("the default shown is the name the widget gives itself", () => {
    const button = BUILTIN_CONTROLS.type("Button");
    const icon = { look: "icon", iconName: "close", text: "Save" };
    expect(
      requiredFixtureProperty(
        button,
        "propDefaults",
        "Missing test capability: propDefaults",
      ).propDefaults(icon, "b1").ariaLabel,
    ).toBe("Save");
    expect(
      requiredFixtureProperty(
        button,
        "propDefaults",
        "Missing test capability: propDefaults",
      ).propDefaults({ text: "Save" }, "b1").ariaLabel,
    ).toBe("");
    expect(
      requiredFixtureProperty(
        BUILTIN_CONTROLS.type("Frame"),
        "propDefaults",
        "Missing test capability: propDefaults",
      ).propDefaults({ title: "Box" }, "f1").ariaLabel,
    ).toBe("Box");
    expect(
      requiredFixtureProperty(
        BUILTIN_CONTROLS.type("ToolPalette"),
        "propDefaults",
        "Missing test capability: propDefaults",
      ).propDefaults({}, "t1").ariaLabel,
    ).toBe("Tools");
    expect(label("ToolPalette", {})).toBe("Tools");
    expect(label("ToolPalette", { ariaLabel: "Toolbox" })).toBe("Toolbox");
    expect(label("ToolPalette", { ariaLabel: "" })).toBe("Tools");
  });
});

// Padding and corner radius are DERIVED rows (`@wren-default auto`): their
// default is what the widget reads given its other rows, not one static value.
describe("derived rows (@wren-default auto)", () => {
  const kind = BUILTIN_CONTROLS.type("Button");
  test("omitted fonts follow the button look; explicit fonts survive loading and replay", () => {
    for (const mode of ["design", "run"] as const) {
      for (const [props, expected] of [
        [{}, "default 15px"],
        [{ look: "tool" }, "default 14px"],
        [{ font: "default 14px" }, "default 14px"],
        [{ font: "default 18px bold" }, "default 18px bold"],
      ] as const) {
        const stored = { ...kind.defaultProps("button1"), ...props };
        const control = kind.build(mode, stored);
        expect(control.get("font")).toBe(expected);
        for (const [key, value] of Object.entries(stored)) control.set(key, value);
        expect(control.get("font")).toBe(expected);
        control.dispose();
      }
    }
  });
  const faces = [
    { look: "standard" },
    { look: "ghost" },
    { look: "tool" },
    { look: "tool", iconName: "play" },
    { look: "icon", iconName: "close" },
    { look: "iconLabel", iconName: "close" },
  ];
  const snapshot = (props: Record<string, string | number | boolean | null>) => {
    const control = kind.build("run", props);
    const state = control.widget.state;
    const out = JSON.stringify({ layout: state.layout, radius: state.paint.radius });
    control.dispose();
    return out;
  };

  test("font, padding, rounding and the accessible name are derived, and a new control stores none of them", () => {
    const derived = kind.design.rows.filter((r) => r.derived).map((r) => r.key);
    expect(derived.sort()).toEqual(["ariaLabel", "font", "padding", "rounded"]);
    const stored = kind.defaultProps("button1");
    for (const key of derived) expect(key in stored).toBe(false);
  });

  test("replaying a new control's defaults changes no look's layout", () => {
    for (const face of faces)
      expect([face, snapshot({ ...kind.defaultProps("b"), ...face })]).toEqual([
        face,
        snapshot({ text: "b", ...face }),
      ]);
  });

  test("a derived default follows the look and glyph (tool + icon has no padding)", () => {
    const at = (props: Record<string, string>) =>
      requiredFixtureProperty(
        kind,
        "propDefaults",
        "Missing test capability: propDefaults",
      ).propDefaults(props, "b");
    expect(at({})).toMatchObject({ font: "default 15px", padding: "3 16", rounded: 0 });
    expect(at({ look: "tool", iconName: "play" })).toMatchObject({ padding: "0" });
    expect(at({ look: "iconLabel" })).toMatchObject({ padding: "5 8", rounded: 4 });
    // The derived rows' own stored values never feed their default.
    expect(
      requiredFixtureProperty(
        kind,
        "propDefaults",
        "Missing test capability: propDefaults",
      ).propDefaults({ look: "tool", iconName: "play", padding: "0 12" }, "b").padding,
    ).toBe("0");
  });

  test("an explicit value is applied whatever order the rows come in", () => {
    for (const props of [
      { padding: "0 12", look: "tool", iconName: "play" },
      { look: "tool", iconName: "play", padding: "0 12" },
    ]) {
      const control = kind.build("run", props);
      expect(control.get("padding")).toBe("0 12");
      expect(control.widget.getPadX()).toBe(12);
      control.dispose();
    }
    const zero = kind.build("run", { padding: "0" });
    expect(zero.get("padding")).toBe("0");
    zero.dispose();
  });
});

describe("a stored value its setter refuses", () => {
  test("warns once, naming the control, row, value and error, and the control still builds", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const box = BUILTIN_CONTROLS.type("Box");
      const props = { flow: "grid", gridRowSizes: "no such rows", bordered: true };
      for (let i = 0; i < 3; i++) {
        const control = box.build("design", props);
        expect(control.get("bordered")).toBe(true);
        control.dispose();
      }
      expect(warn).toHaveBeenCalledTimes(1);
      const text = warn.mock.calls[0].map(String).join(" ");
      expect(text).toContain("Box");
      expect(text).toContain("gridRowSizes");
      expect(text).toContain("no such rows");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("slots (@wren-slot)", () => {
  test("split controls keep their pane layout when designer defaults are replayed", () => {
    for (const type of ["SplitView", "ListDetail"]) {
      const kind = requireFixture(
        controlTypes().find((k) => k.type === type),
        "widget-control.test.ts:470: expected controlTypes().find((k) => k.type === type)",
      );
      const props = kind.defaultProps("split1");
      expect(props.flow).toBeUndefined();
      expect(props.gridColumns).toBeUndefined();
      for (const mode of ["design", "run"] as const) {
        const instance = kind.build(mode, props);
        for (const [key, value] of Object.entries(props)) instance.set(key, value);
        expect(instance.widget.state.layout.mode).toBe("row");
        instance.dispose();
      }
    }
  });

  test("every slot is a container inside its control's widget, in both modes", () => {
    const slotted = controlTypes().filter((k) => k.slots?.length);
    expect(slotted.map((k) => k.type).sort()).toEqual([
      "Artboard",
      "DockLayout",
      "DocumentLayout",
      "ListDetail",
      "SplitView",
    ]);
    for (const kind of slotted)
      for (const mode of ["design", "run"] as const) {
        const instance = kind.build(mode, kind.defaultProps("x"));
        for (const { name } of requireFixture(
          kind.slots,
          "widget-control.test.ts:495: expected kind.slots",
        )) {
          const box = instance.slot?.(name);
          expect(box, `${kind.type}.${name}`).toBeTruthy();
          let up = requireFixture(box, "widget-control.test.ts:498: expected box").parent;
          while (up && up !== instance.widget) up = up.parent;
          expect(up, `${kind.type}.${name} is inside the widget`).toBe(instance.widget);
        }
        if (kind.type !== "DockLayout") expect(instance.slot?.("nowhere")).toBeNull();
        instance.dispose();
      }
  });

  test("a setter's slot fills the box its widget sizes; a constructor's is its widget's part", async () => {
    const { RecordingRenderer } = await import("../../../gui/widget-kernel.ts");
    const layout = (type: string, slot: string) => {
      const kind = requireFixture(
        controlTypes().find((k) => k.type === type),
        "widget-control.test.ts:510: expected controlTypes().find((k) => k.type === type)",
      );
      const instance = kind.build("run", kind.defaultProps("x"));
      instance.widget.mount(new RecordingRenderer(), "root");
      return requireFixture(
        requiredFixtureProperty(instance, "slot", "Missing test capability: slot").slot(slot),
        "widget-control.test.ts:513: expected instance.slot!(slot)",
      ).state.layout;
    };
    // An Artboard's surface is a block box of the page's size (G7.6): its
    // slot fills it, or a Canvas placed there has no room and no hits.
    expect(layout("Artboard", "surface")).toMatchObject({
      width: { unit: "fill" },
      height: { unit: "fill" },
    });
    // A SplitView's panes are its own flex parts: the split sizes them.
    expect(layout("SplitView", "b")).toMatchObject({ grow: 1 });
  });

  test("a TabbedPane has one slot per tab: its Tabs row names them", () => {
    const kind = requireFixture(
      controlTypes().find((k) => k.type === "TabbedPane"),
      'widget-control.test.ts:526: expected controlTypes().find((k) => k.type === "TabbedPane")',
    );
    expect(kind.slotList).toBe("tabLabels");
    expect(kind.container).toBe(true);
    const instance = kind.build("run", { ...kind.defaultProps("tabs1"), tabLabels: "A\nB" });
    const page = requireFixture(
      requiredFixtureProperty(instance, "slot", "Missing test capability: slot").slot("B"),
      'widget-control.test.ts:530: expected instance.slot!("B")',
    );
    expect(
      requiredFixtureProperty(instance, "slot", "Missing test capability: slot").slot("B"),
    ).toBe(page);
    let up = page.parent;
    while (up && up !== instance.widget) up = up.parent;
    expect(up).toBe(instance.widget);
    instance.dispose();
  });

  test("a container whose widget lays out its own children says so", () => {
    const own = controlTypes()
      .filter((k) => k.ownFlow)
      .map((k) => k.type);
    expect(own.sort()).toEqual(["StatusBar", "Toolbar"]);
    for (const type of own) {
      const kind = requireFixture(
        controlTypes().find((k) => k.type === type),
        "widget-control.test.ts:542: expected controlTypes().find((k) => k.type === type)",
      );
      expect(kind.flow).toBe("row");
      expect(kind.props.some((p) => p.key === "flow")).toBe(false);
      expect(kind.defaultProps("bar1")).not.toHaveProperty("flow");
      const design = kind.build("design", kind.defaultProps("bar1"));
      expect(design.widget.state.layout.mode).toBe("row");
      design.dispose();
    }
  });
});

// Box's Flow and Columns rows lay out a generic box's children. A
// widget that builds its own insides (a StatusBar, a Select, a SplitView)
// must not have them: Wrench stores every row's default and the designer
// replays it, so an inherited Flow "free" turned a StatusBar into a block
// that hid its items (Porthole's Panels button), as it had a SplitView and
// a Toolbar before. Such widgets extend Widget, never Box.
describe("only Box lays out a box's children", () => {
  const BOX_ROWS = ["flow", "gridColumns", "gridRowSizes"];

  test("no control but Box has Box's layout rows", () => {
    const leaking = DESIGNER_CONTROLS.filter((d) => d.widget !== "Box").flatMap((d) =>
      d.rows.filter((r) => BOX_ROWS.includes(r.key)).map((r) => `${d.widget}.${r.key}`),
    );
    expect(leaking).toEqual([]);
    expect(
      DESIGNER_CONTROLS.filter((d) => d.rows.some((r) => r.key === "bordered")).map(
        (d) => d.widget,
      ),
    ).toEqual(["Box", "ListView", "WebView"]);
  });

  test("no generated class but Box is a Box", () => {
    interface Desc {
      readonly name: string;
      readonly kind?: string;
      readonly extends?: Desc;
    }
    const boxes = GENERATED_MODULES.flatMap((m) => m.descriptors as readonly Desc[])
      .filter((d) => d.kind === "class" && d.extends?.name === "Box")
      .map((d) => d.name);
    expect(boxes).toEqual([]);
  });

  test("replaying a control's defaults leaves it as it was built", () => {
    for (const kind of controlTypes()) {
      const props = kind.defaultProps("control1");
      const instance = kind.build("design", props);
      const built = JSON.stringify(instance.widget.state.layout);
      for (const [key, value] of Object.entries(props)) instance.set(key, value);
      expect(`${kind.type} ${JSON.stringify(instance.widget.state.layout)}`).toBe(
        `${kind.type} ${built}`,
      );
      instance.dispose();
    }
  });
});

describe("state looks on a control's widget", () => {
  const accent = (opacity: number) =>
    colorThemeValue(
      requireFixture(
        Color.parse(`accent@${String(opacity)}`),
        "widget-control.test.ts:596: expected Color.parse(`accent@${String(opacity)}`)",
      ),
    );
  const hoverOf = (control: { widget: Widget }) => control.widget.state.paint.states?.hover;
  const iconButton = (mode: "design" | "run") =>
    BUILTIN_CONTROLS.type("Button").build(mode, { look: "icon", iconName: "close" });

  test("a Hover look keeps the face's own hover wash; clearing it restores the face exactly", () => {
    const control = iconButton("run");
    const own = hoverOf(control);
    expect(own?.overlay).toBeDefined();
    control.setStates({ hover: { foreground: "accent" } });
    expect(hoverOf(control)).toEqual({
      ...own,
      foreground: colorThemeValue(
        requireFixture(
          Color.parse("accent"),
          'widget-control.test.ts:608: expected Color.parse("accent")',
        ),
      ),
    });
    control.setStates({});
    expect(hoverOf(control)).toEqual(own);
    expect(control.widget.state.paint.states).toEqual({
      hover: own,
      pressed: control.widget.state.paint.states?.pressed,
    });
    control.dispose();
  });

  test("a Hover background replaces the face's wash, and clearing brings it back", () => {
    const control = iconButton("run");
    const own = hoverOf(control);
    control.setStates({ hover: { background: "accent@0.4" } });
    expect(hoverOf(control)).toEqual({ background: accent(0.4) });
    control.setStates({});
    expect(hoverOf(control)).toEqual(own);
    control.dispose();
  });

  test("setStates is idempotent", () => {
    const control = iconButton("run");
    control.setStates({ pressed: { opacity: 0.5 } });
    const once = control.widget.state.paint.states;
    control.setStates({ pressed: { opacity: 0.5 } });
    expect(control.widget.state.paint.states).toEqual(once);
    control.dispose();
  });

  test("setStates with looks equal to the ones shown paints nothing (the designer re-pushes on every tick)", () => {
    const control = BUILTIN_CONTROLS.type("Text").build("design", {});
    const paint = spyOn(widgetKernel(control.widget), "setStateOverrides");
    control.setStates({});
    expect(paint).toHaveBeenCalledTimes(0);
    control.setStates({ hover: { foreground: "accent", underline: true } });
    expect(paint).toHaveBeenCalledTimes(1);
    // A fresh object with the same looks, fields in another order.
    control.setStates({ hover: { underline: true, foreground: "accent" } });
    expect(paint).toHaveBeenCalledTimes(1);
    control.setStates({ hover: { foreground: "accent", underline: false } });
    expect(paint).toHaveBeenCalledTimes(2);
    control.setStates({});
    expect(paint).toHaveBeenCalledTimes(3);
    control.setStates({});
    expect(paint).toHaveBeenCalledTimes(3);
    paint.mockRestore();
    control.dispose();
  });

  test("a widget with no states of its own gets none back from setStates({})", () => {
    const control = BUILTIN_CONTROLS.type("Text").build("run", {});
    control.setStates({ focus: { border: "accent" } });
    expect(control.widget.state.paint.states?.focus?.border).toBeDefined();
    control.setStates({});
    expect(control.widget.state.paint.states).toBeUndefined();
    control.dispose();
  });

  test("in the designer, changing the face keeps the looks and takes the new face's own hover", () => {
    const control = BUILTIN_CONTROLS.type("Button").build("design", { look: "standard" });
    expect(hoverOf(control)).toBeUndefined();
    control.setStates({ hover: { foreground: "accent" } });
    control.set("look", "icon");
    control.set("iconName", "close");
    const face = iconButton("run");
    expect(hoverOf(control)).toEqual({
      ...hoverOf(face),
      foreground: colorThemeValue(
        requireFixture(
          Color.parse("accent"),
          'widget-control.test.ts:676: expected Color.parse("accent")',
        ),
      ),
    });
    // Back to a face with no states of its own: only the look is left, not a
    // stale copy of the icon face's wash.
    control.set("look", "standard");
    expect(hoverOf(control)?.overlay).toBeUndefined();
    expect(hoverOf(control)?.foreground).toBeDefined();
    control.setStates({});
    expect(hoverOf(control)?.foreground).toBeUndefined();
    control.dispose();
    face.dispose();
  });

  test("at run time, code changing the face keeps the looks too", () => {
    const control = BUILTIN_CONTROLS.type("Button").build("run", { look: "standard" });
    control.setStates({ hover: { background: "accent@0.4" }, pressed: { opacity: 0.5 } });
    control.set("look", "icon");
    expect(hoverOf(control)).toEqual({ background: accent(0.4) });
    expect(control.widget.state.paint.states?.pressed?.opacity).toBe(0.5);
    expect(control.widget.state.paint.states?.pressed?.overlay).toBeDefined();
    control.dispose();
  });

  test("previewState paints the widget in a state, and null puts it back", () => {
    const control = BUILTIN_CONTROLS.type("Button").build("design", {});
    expect(control.widget.state.paint.previewState).toBeUndefined();
    control.previewState("selected");
    expect(control.widget.state.paint.previewState).toBe("selected");
    // The looks are separate: showing a state does not change them.
    control.setStates({ selected: { opacity: 0.5 } });
    expect(control.widget.state.paint.previewState).toBe("selected");
    control.previewState(null);
    expect(control.widget.state.paint.previewState).toBeUndefined();
    expect(control.widget.state.paint.states?.selected).toBeDefined();
    control.dispose();
  });
});

test("a designer sketches rows in a list control through its instance, by declared template only", () => {
  for (const d of DESIGNER_CONTROLS) {
    if (!BUILTIN_CONTROLS.has(d.widget)) continue;
    const design = BUILTIN_CONTROLS.type(d.widget).build("design", {});
    const run = BUILTIN_CONTROLS.type(d.widget).build("run", {});
    expect(typeof design.designRows === "function").toBe(d.template !== undefined);
    expect(run.designRows === undefined).toBe(true);
    design.dispose();
    run.dispose();
  }
  const list = BUILTIN_CONTROLS.type("ListView").build("design", {});
  requiredFixtureProperty(list, "designRows", "Missing test capability: designRows").designRows({
    kind: "default",
    labels: ["Item 1", "Item 2"],
  });
  const texts: string[] = [];
  const visit = (w: Widget) => {
    if (typeof w.state.content.text === "string" && w.state.content.text)
      texts.push(w.state.content.text);
    for (const c of w.childNodes) visit(c as Widget);
  };
  visit(list.widget);
  expect(texts).toEqual(["Item 1", "Item 2"]);
  list.dispose();
});

test("the designer draws a template list at the run's face: a replayed default row is not put", () => {
  // Every stored row is replayed on each edit, defaults included. Font's
  // default is the fresh list's 16px face; once the list's rows are a
  // template it takes its window's size, as at run time, and the replayed
  // default must not pin 16px back on it. A Font the user did set still is.
  const kind = BUILTIN_CONTROLS.type("ListView");
  const props = kind.propDefaults({}, "list1");
  const list = kind.build("design", props);
  const rows = requiredFixtureProperty(list, "designRows", "Missing test capability: designRows");
  rows.designRows({ kind: "template", rows: [new Text("slot")] });
  for (const [key, value] of Object.entries(props)) list.set(key, value);
  expect(list.widget.state.paint.typography?.size).toBe("inherit");
  list.set("font", "default 20px");
  expect(list.widget.state.paint.typography?.size).toBe(20);
  list.dispose();
});

describe("designer capabilities come from the declaration, not the widget's name", () => {
  /** A generated class's descriptor, by name. */
  const descOf = (name: string) =>
    GENERATED_MODULES.flatMap((m) => m.descriptors).find(
      (d) => d.kind !== "topic" && d.name === name,
    ) as ClassDesc;
  const designOf = (name: string) =>
    requireFixture(
      DESIGNER_CONTROLS.find((d) => d.widget === name),
      "widget-control.test.ts:853: expected DESIGNER_CONTROLS.find((d) => d.widget === name)",
    );

  test("a control that declares an exclusive group joins its form's set, and one of its own in the designer", () => {
    /** A check control under another name, with a set of its own. */
    class Choice extends Checkbox {
      #set = "";
      join(name: string): this {
        this.#set = name;
        return this;
      }
      joined(): string {
        return this.#set;
      }
    }
    const declared = { ...designOf("Checkbox"), widget: "Choice", exclusiveGroup: "join" };
    const type = widgetControlType(declared, Choice, descOf("Checkbox"));
    const run = type.build("run", {}, { group: "wrench-Window1-c_frame" });
    expect((run.widget as Choice).joined()).toBe("wrench-Window1-c_frame");
    const a = type.build("design", {});
    const b = type.build("design", {});
    expect((a.widget as Choice).joined()).toMatch(/^wrench-design-/);
    expect((a.widget as Choice).joined()).not.toBe((b.widget as Choice).joined());
    // Without the declaration it joins nothing.
    const plain = widgetControlType(
      { ...designOf("Checkbox"), widget: "Choice" },
      Choice,
      descOf("Checkbox"),
    ).build("run", {}, { group: "x" });
    expect((plain.widget as Choice).joined()).toBe("");
    // The toolkit's Radio is grouped the same way, by its declaration.
    const radio = BUILTIN_CONTROLS.type("Radio").build("run", {}, { group: "wrench-Window1-form" });
    expect(radio.widget.state.control.group).toBe("wrench-Window1-form");
    for (const c of [run, a, b, plain, radio]) c.dispose();
  });

  /** Empty space under another name, with a light of its own. */
  class Lamp extends Spacer {
    #lit = false;
    light(on: boolean): this {
      this.#lit = on;
      return this;
    }
    isLit(): boolean {
      return this.#lit;
    }
  }
  const dashed = (w: Widget) => {
    const outline = widgetKernel(w).state.paint.outline;
    return typeof outline === "object" && outline.pattern === "dashed";
  };

  test("a control that declares placed calls gets them in its box, in the designer, at run time and in its Wren", () => {
    const declared = {
      ...designOf("Spacer"),
      widget: "Lamp",
      placed: [["minW", 0], ["overflow", "hidden"], ["nowrap"]] as const,
    };
    const type = widgetControlType(declared, Lamp, descOf("Spacer"));
    for (const mode of ["design", "run"] as const) {
      const c = type.build(mode, {});
      const layout = widgetKernel(c.widget).state.layout;
      expect(layout.minWidth).toEqual({ unit: "px", value: 0 });
      expect(layout.overflowX).toBe("hidden");
      c.dispose();
    }
    expect(
      requiredFixtureProperty(
        type,
        "sourceCalls",
        "Missing test capability: sourceCalls",
      ).sourceCalls({}, { color: "C", font: "F" }),
    ).toEqual([".minW(0)", '.overflow("hidden")', ".nowrap()"]);
    // Without the declaration it gets none.
    const plain = widgetControlType(
      { ...designOf("Spacer"), widget: "Lamp" },
      Lamp,
      descOf("Spacer"),
    );
    expect(
      requiredFixtureProperty(
        plain,
        "sourceCalls",
        "Missing test capability: sourceCalls",
      ).sourceCalls({}, { color: "C", font: "F" }),
    ).toEqual([]);
    // The toolkit's own are their declarations: a Button's dialog min-width is undone.
    expect(
      requiredFixtureProperty(
        BUILTIN_CONTROLS.type("Button"),
        "sourceCalls",
        "Missing test capability: sourceCalls",
      ).sourceCalls({}, { color: "C", font: "F" }),
    ).toEqual<unknown>(
      expect.arrayContaining([".minW(0)", ".minH(0)", '.overflow("hidden")', ".nowrap()"]),
    );
  });

  test("a control that declares a design outline is outlined while its reader is falsy", () => {
    const declared = { ...designOf("Spacer"), widget: "Lamp", designOutline: "isLit" };
    const type = widgetControlType(declared, Lamp, descOf("Spacer"));
    const dark = type.build("design", {});
    expect(dashed(dark.widget)).toBe(true);
    (dark.widget as Lamp).light(true);
    dark.set("tag", "lit");
    expect(dashed(dark.widget)).toBe(false);
    // Never at run time.
    const running = type.build("run", {});
    expect(dashed(running.widget)).toBe(false);
    for (const c of [dark, running]) c.dispose();
  });

  test("the toolkit's Box and Image are outlined by their declarations; other controls when they paint nothing", () => {
    const outlined = (type: string, props: Record<string, PropValue>, child = false) => {
      const c = BUILTIN_CONTROLS.type(type).build("design", props);
      if (child) {
        c.widget.child(new Text("inside"));
        c.set("tag", "again");
      }
      const out = dashed(c.widget);
      c.dispose();
      return out;
    };
    // A Box that lays its children out shows itself only by its border,
    // with children or a background or not.
    for (const flow of ["row", "column", "grid"]) {
      expect(outlined("Box", { flow })).toBe(true);
      expect(outlined("Box", { flow }, true)).toBe(true);
      expect(outlined("Box", { flow, background: "accent" })).toBe(true);
      expect(outlined("Box", { flow, background: "accent" }, true)).toBe(true);
      expect(outlined("Box", { flow, bordered: true })).toBe(false);
      expect(outlined("Box", { flow, bordered: true }, true)).toBe(false);
    }
    // A Box whose children sit where they were placed also shows itself by
    // anything it paints: its children, a background.
    expect(outlined("Box", {})).toBe(true);
    expect(outlined("Box", { bordered: true })).toBe(false);
    expect(outlined("Box", { background: "accent" })).toBe(false);
    expect(outlined("Box", {}, true)).toBe(false);
    expect(outlined("Box", { background: "accent", bordered: true }, true)).toBe(false);
    // An Image by its picture alone, a background or not.
    expect(outlined("Image", {})).toBe(true);
    expect(outlined("Image", { background: "accent" })).toBe(true);
    expect(outlined("Image", { file: "/System/Pictures/x.png" })).toBe(false);
    expect(outlined("Image", { file: "/System/Pictures/x.png", background: "accent" })).toBe(false);
    // Anything else when it paints nothing at all.
    expect(outlined("Spacer", {})).toBe(true);
    expect(outlined("Text", { text: "Hello" })).toBe(false);
  });

  test("the plain container is the control that declares @wren-role container", () => {
    const { role: _, ...plainBox } = designOf("Box");
    const crate = { ...designOf("Frame"), widget: "Crate", role: "container" as const };
    expect(containerDesign([plainBox, crate]).widget).toBe("Crate");
    expect(() => containerDesign([plainBox])).toThrow(/@wren-role container/);
    expect(CONTAINER_DESIGN.widget).toBe("Box");
    // What the runtime makes as a plain container is that control's widget:
    // a missing type's stand-in, a slot's box.
    const missing = BUILTIN_CONTROLS.type("NoSuchControl").build("design", {});
    expect(designTypeOf(missing.widget)).toBe(CONTAINER_DESIGN.widget);
    const split = BUILTIN_CONTROLS.type("SplitView").build("design", {});
    expect(
      designTypeOf(
        requireFixture(
          requiredFixtureProperty(split, "slot", "Missing test capability: slot").slot("a"),
          'widget-control.test.ts:999: expected split.slot!("a")',
        ),
      ),
    ).toBe(CONTAINER_DESIGN.widget);
    for (const c of [missing, split]) c.dispose();
  });

  test("the Toolbox lists controls by their declared order, then by group and name", () => {
    const at = (widget: string, order?: number) => ({
      ...designOf("Spacer"),
      widget,
      category: "Layout",
      ...(order !== undefined ? { order } : {}),
    });
    expect(
      toolboxDesigns([at("Zed"), at("Second", 20), at("Alpha"), at("First", 10)]).map(
        (d) => d.widget,
      ),
    ).toEqual(["First", "Second", "Alpha", "Zed"]);
    // The toolkit's classic controls come first, as they always have.
    expect(BUILTIN_DESIGNS.slice(0, 17).map((d) => d.widget)).toEqual([
      "Canvas",
      "Text",
      "Input",
      "TextArea",
      "Frame",
      "Button",
      "Checkbox",
      "Radio",
      "Select",
      "ListView",
      "Slider",
      "Image",
      "Progress",
      "FolderList",
      "FileList",
      "Shape",
      "Box",
    ]);
  });

  test("the containers an error names are the controls marked @wren-container", () => {
    const { order: _a, ...frame } = designOf("Frame");
    const crate = { ...frame, widget: "Crate", order: 1 };
    const pane = { ...designOf("SplitView"), widget: "Pane" };
    const feed = { ...designOf("Repeater"), widget: "Feed" };
    const lamp = { ...designOf("Spacer"), widget: "Lamp" };
    const hidden = { ...frame, widget: "Shelf", toolbox: "hidden" as const };
    const designs = [lamp, feed, pane, hidden, crate];
    // Any container a control can be placed in (a row template is none).
    expect(containerNames(designs)).toEqual(["Crate", "Pane"]);
    // Only one that takes placed controls itself: no slots, no flow.
    expect(containerNames(designs, { placedItself: true })).toEqual(["Crate"]);
    // The toolkit's: Frame and Box first, by their Toolbox order.
    expect(containerNames(DESIGNER_CONTROLS, { placedItself: true }).slice(0, 2)).toEqual([
      "Frame",
      "Box",
    ]);
    expect(containerNames(DESIGNER_CONTROLS)).not.toContain("ListView");
  });

  test("a control that declares specs and value rows gets them in the designer, not by its name", () => {
    /** A table under another name. */
    class Ledger extends DataTable {}
    const declared = { ...designOf("DataTable"), widget: "Ledger" };
    const type = widgetControlType(declared, Ledger, descOf("DataTable"));
    const design = type.build("design", {});
    const value = {
      source: "static",
      columns: [{ id: "who", header: "Who", cell: "", width: 80, align: "left", sortable: true }],
      rows: [{ id: "ada", cells: { who: "Ada" } }],
    };
    // Its specs reach the widget: a static table's own rows show.
    requiredFixtureProperty(
      design,
      "designSpecs",
      "Missing test capability: designSpecs",
    ).designSpecs({ columns: value }, false);
    expect((design.widget as Ledger).visibleRowIds()).toEqual(["ada"]);
    // Items bound: rows sketched from its formulas, the copies dimmed
    // through the declared field.
    const items = {
      ...value,
      source: "items",
      columns: [{ ...value.columns[0], cell: "item.name" }],
    };
    requiredFixtureProperty(
      design,
      "designSpecs",
      "Missing test capability: designSpecs",
    ).designSpecs({ columns: items }, true);
    expect((design.widget as Ledger).visibleRowIds()).toEqual(["sketch1", "sketch2", "sketch3"]);
    const rows = design.widget.childNodes[0].childNodes[1].childNodes;
    expect(rows.map((r) => (r as Widget).state.paint.opacity ?? 1)).toEqual([1, 0.55, 0.55]);
    // Without the declarations it has none.
    const { specs: _s, rowValues: _r, ...plain } = declared;
    const bare = widgetControlType(plain, Ledger, descOf("DataTable")).build("design", {});
    expect(bare.designSpecs === undefined).toBe(true);
    for (const c of [design, bare]) c.dispose();
  });
});
