import { requiredProperty as requiredFixtureProperty } from "../../std/testing/required.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// A form's designed controls are built by its own Wren (control-source.ts),
// over the generated widget classes: on the real VM, through the headless
// program host, read back as widgets — their stored rows, their places,
// their Tab order, their Radio groups — and in real geometry (the Yoga
// layout the Skia renderer uses) for a Fill control in a slot, whose size
// only the layout knows. The printed form image (print-view.ts) builds its
// own widgets; its slot rule is checked here too.

import { leadControl, modesOf } from "./layout.ts";
import { describe, expect, onTestFinished, spyOn, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import {
  addControl,
  blankForm,
  setCode,
  setFormProp,
  setProp,
  type WindowDoc,
} from "./form-model.ts";
import { surfaceImageParts } from "./print-view.ts";
import {
  addUserControl,
  blankProject,
  parseProject,
  replaceForm,
  serializeProject,
} from "./project-model.ts";
import { startTestRun } from "./test-run.ts";
import {
  buildClassSource,
  exclusiveGroupCalls,
  ownControls,
  scopeSource,
} from "./control-source.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import type { Widget } from "../../gui/toolkit.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";
import { RetainedScene } from "../../platform/renderer/retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "../../platform/renderer/scene-layout.ts";

const environment: SceneLayoutEnvironment = {
  metrics: {
    viewportWidth: 800,
    viewportHeight: 600,
    containingWidth: 800,
    containingHeight: 600,
    fontSize: 20,
    characterWidth: 10,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: 20 },
  measureText: (text, _style, width) => ({
    width: Math.min(width ?? Infinity, text.length * 10),
    height: 20,
  }),
};

/** `widget` laid out under `root`, in `frame`'s coordinates, and `frame`'s size. */
function laidOut(root: Widget, widget: Widget, frame: Widget) {
  const layout = new SceneLayout();
  try {
    layout.flush(new RetainedScene(root.snapshot()), environment);
    const r = layout.get(widget.id).rect;
    const f = layout.get(frame.id).rect;
    return {
      at: { x: r.left - f.left, y: r.top - f.top, w: r.width, h: r.height },
      frame: { w: f.width, h: f.height },
    };
  } finally {
    layout.dispose();
  }
}

/** A SplitView with a Fill-width Input in its second pane. */
function slotFillForm(): WindowDoc {
  let doc = blankForm();
  doc = addControl(doc, "SplitView", {
    rect: { x: 0, y: 0, width: 300, height: 200 },
    id: "c_split",
  }).doc;
  doc = addControl(doc, "Input", {
    rect: { x: 8, y: 8, width: 60, height: 24 },
    id: "c_in",
    parent: "c_split",
    slot: "b",
  }).doc;
  return setProp(doc, "c_in", "widthSizing", "fill");
}

const FORM1 = `import "gui/toolkit" for Window
class Window1 is Window {
}
`;

function run(doc: WindowDoc) {
  return startTestRun(replaceForm(blankProject(), "f_1", setCode(doc, FORM1)));
}

describe("the emitted source", () => {
  test("makes each control with its generated class and fluent setters; no host builds it", () => {
    let doc = blankForm();
    doc = addControl(doc, "Button", {
      rect: { x: 10, y: 20, width: 90, height: 24 },
      id: "c_ok",
    }).doc;
    doc = setProp(doc, "c_ok", "text", "100% sure");
    const source = buildClassSource({
      name: "Window1",
      kind: "form",
      controls: doc.controls,
      frame: { width: 400, height: 300 },
      backColor: null,
    });
    expect(source).toContain("class Window1__Build_ {");
    // The stored text, as a Wren string (its % escaped), on the generated class.
    expect(source).toContain(
      'WrenchWButton_.new().minW(0).minH(0).overflow("hidden").nowrap().text("100\\% sure")',
    );
    expect(source).toContain(
      '.anchored({"x": 10, "y": 20, "width": 90, "height": 24, "frameWidth": 400, "frameHeight": 300, "horizontal": "start", "vertical": "start"})',
    );
    expect(source).toContain('.controlId(("%(form.fid_)/" + "c_ok"))');
    expect(source).not.toContain("Host.");
  });

  test("a container's clip comes before its own rows, so a Box that scrolls scrolls", () => {
    let doc = blankForm();
    doc = addControl(doc, "Box", {
      rect: { x: 10, y: 20, width: 200, height: 100 },
      id: "c_box",
    }).doc;
    doc = setProp(doc, "c_box", "scrolling", "vertical");
    const source = buildClassSource({
      name: "Window1",
      kind: "form",
      controls: doc.controls,
      frame: { width: 400, height: 300 },
      backColor: null,
    });
    const line = requireFixture(
      source.split("\n").find((l) => l.includes('controlId(("%(form.fid_)/" + "c_box")')),
    );
    expect(line.indexOf('.overflow("hidden")')).toBeLessThan(
      line.indexOf('.scrolling("vertical")'),
    );
  });

  test("a list that picks by its own default washes its template row as a stored Selectable does", () => {
    // A ListView picks with no Selectable row; a Repeater only when told.
    // The row box's hover wash follows the control's own value (Telnet and
    // Tasks lost it when they moved from a Selectable Repeater to ListView).
    const rowSource = (type: string, selectable?: boolean): string => {
      let doc = blankForm();
      doc = addControl(doc, type, {
        rect: { x: 0, y: 0, width: 200, height: 120 },
        id: "c_list",
      }).doc;
      doc = addControl(doc, "Text", {
        rect: { x: 0, y: 0, width: 200, height: 22 },
        id: "c_name",
        parent: "c_list",
      }).doc;
      if (selectable !== undefined) doc = setProp(doc, "c_list", "rowsSelectable", selectable);
      const source = buildClassSource({
        name: "Window1",
        kind: "form",
        controls: doc.controls,
        frame: { width: 400, height: 300 },
        backColor: null,
      });
      return (
        source
          .split("\n")
          .find(
            (l) =>
              l.includes("var root = ") && l.includes("flexNone()") && l.includes(".height(22)"),
          ) ?? ""
      );
    };
    const wash = ".hover(";
    expect(rowSource("ListView")).toContain(wash);
    expect(rowSource("Repeater")).not.toContain(wash);
    expect(rowSource("Repeater", true)).toContain(wash);
  });

  test("a Repeater that Hugs is as long as its rows; a placed Box that Hugs keeps its fitted size", () => {
    const sized = (type: string): string => {
      let doc = addControl(blankForm(), type, {
        rect: { x: 0, y: 0, width: 200, height: 300 },
        id: "c_list",
      }).doc;
      doc = setProp(doc, "c_list", "heightSizing", "hug");
      const source = buildClassSource({
        name: "Window1",
        kind: "form",
        controls: doc.controls,
        frame: { width: 400, height: 300 },
        backColor: null,
      });
      return source.split("\n").find((l) => l.includes("var w0 = ")) ?? "";
    };
    expect(sized("Repeater")).toContain('.heightSizing({"mode": "hug"})');
    expect(sized("Box")).toContain('.heightSizing({"mode": "fixed", "size": 300})');
  });

  test("a Repeater whose rows fill shares its length: its row box is Fill, not the template's size", () => {
    const rowRoot = (fill: boolean): string => {
      let doc = blankForm();
      doc = addControl(doc, "Repeater", {
        rect: { x: 0, y: 0, width: 200, height: 300 },
        id: "c_weeks",
      }).doc;
      doc = addControl(doc, "Text", {
        rect: { x: 0, y: 0, width: 200, height: 40 },
        id: "c_week",
        parent: "c_weeks",
      }).doc;
      if (fill) doc = setProp(doc, "c_weeks", "rowsFill", true);
      const source = buildClassSource({
        name: "Window1",
        kind: "form",
        controls: doc.controls,
        frame: { width: 400, height: 300 },
        backColor: null,
      });
      return (
        source
          .split("\n")
          .find((l) => l.includes("var root = ") && l.includes(".minW(0).minH(0).clip()")) ?? ""
      );
    };
    expect(rowRoot(false)).toContain(".flexNone()");
    expect(rowRoot(false)).toContain(".height(40)");
    expect(rowRoot(true)).toContain('.widthSizing("fill").heightSizing("fill")');
    expect(rowRoot(true)).not.toContain(".flexNone()");
  });

  test("goes in Tab order; the z-index carries the document's order", () => {
    let doc = blankForm();
    doc = addControl(doc, "Button", { rect: { x: 0, y: 0 }, id: "c_a" }).doc;
    doc = addControl(doc, "Button", { rect: { x: 0, y: 40 }, id: "c_b" }).doc;
    const controls = doc.controls.map((c) => ({ ...c, tabIndex: c.id === "c_a" ? 1 : 0 }));
    const lines = scopeSource({
      controls: ownControls(controls),
      frame: { width: 400, height: 300 },
      root: "root",
      formName: "Window1",
      controlId: (id) => `"${id}"`,
      made: "made",
      self: "form",
    });
    const children = lines.filter((l) => l.includes(".child("));
    expect(children).toEqual(["    root.child(w1)", "    root.child(w0)"]);
    expect(lines.find((l) => l.startsWith("    var w0 "))).toContain(".z(0)");
    expect(lines.find((l) => l.startsWith("    var w1 "))).toContain(".z(1)");
  });
});

describe("on the VM", () => {
  test("its widgets carry the stored rows, their places and one Radio group per container", async () => {
    let doc = blankForm();
    doc = addControl(doc, "Button", {
      rect: { x: 10, y: 20, width: 90, height: 24 },
      id: "c_ok",
    }).doc;
    doc = setProp(doc, "c_ok", "text", "Go");
    doc = addControl(doc, "Radio", { rect: { x: 10, y: 60 }, id: "c_r1" }).doc;
    doc = addControl(doc, "Radio", { rect: { x: 10, y: 90 }, id: "c_r2" }).doc;
    const sample = await run(doc);
    try {
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.get("c_ok", "text")).toBe("Go");
      expect([sample.get("c_ok", "left"), sample.get("c_ok", "top")]).toEqual([10, 20]);
      const r1 = sample.widget("c_r1");
      const r2 = sample.widget("c_r2");
      expect(r1.state.control.group).toBe("wrench-Window1-form");
      expect(r2.state.control.group).toBe(r1.state.control.group);
      // Built by the form's Wren, in Tab order.
      expect(sample.controls("Window1")).toEqual(["c_ok", "c_r1", "c_r2"]);
    } finally {
      await sample.vm.dispose();
    }
  });

  test("a Radio's set is its container's: two in a Frame are one set, one outside another", async () => {
    let doc = blankForm();
    doc = addControl(doc, "Frame", {
      rect: { x: 10, y: 10, width: 200, height: 120 },
      id: "c_frame",
    }).doc;
    doc = addControl(doc, "Radio", { rect: { x: 10, y: 20 }, id: "c_r1", parent: "c_frame" }).doc;
    doc = addControl(doc, "Radio", { rect: { x: 10, y: 50 }, id: "c_r2", parent: "c_frame" }).doc;
    doc = addControl(doc, "Radio", { rect: { x: 10, y: 150 }, id: "c_r3" }).doc;
    const sample = await run(doc);
    try {
      expect(sample.vm.errors()).toEqual([]);
      const group = (id: string) => sample.widget(id).state.control.group;
      expect(group("c_r1")).toBe("wrench-Window1-c_frame");
      expect(group("c_r2")).toBe(group("c_r1"));
      expect(group("c_r3")).toBe("wrench-Window1-form");
    } finally {
      await sample.vm.dispose();
    }
  });

  test("a Fill control in a slot keeps its designed width until the slot has a size, then fills it inside its inset", async () => {
    const sample = await run(slotFillForm());
    try {
      expect(sample.vm.errors()).toEqual([]);
      const box = sample.formBox("Window1");
      const input = sample.widget("c_in");
      const pane = input.parent as Widget;
      // No slot size yet: at its rectangle, Fixed at its width — not
      // stretched against a frame of no size.
      const before = laidOut(box, input, pane);
      expect(before.at).toEqual({ x: 8, y: 8, w: 60, h: 24 });
      const width = before.frame.w;
      expect(width).toBeGreaterThan(68);
      // The slot reports its first size: a slot has no designed size, so the
      // gap the rectangle leaves in that first size means nothing (it is
      // whatever size the window opened at). The Fill axis keeps its leading
      // inset at the far edge too; the Fixed axis stays where it was.
      await sample.emit({ type: "resize", id: pane.id, width, height: before.frame.h });
      expect(input.state.layout.right).toEqual({ unit: "px", value: 8 });
      expect(laidOut(box, input, pane).at).toEqual({ x: 8, y: 8, w: width - 16, h: 24 });
      // The slot grows: the Fill control grows by as much.
      sample.widget("c_split").width(400);
      const after = laidOut(box, input, pane);
      expect(after.frame.w).toBeGreaterThan(width);
      expect(after.at).toEqual({ x: 8, y: 8, w: after.frame.w - 16, h: 24 });
    } finally {
      await sample.vm.dispose();
    }
  });
});

describe("a set of exclusive options is a declaration", () => {
  test("a control under another name that declares @wren-exclusive-group is put in its set", () => {
    const radio = requireFixture(
      DESIGNER_CONTROLS.find((d) => d.widget === "Radio"),
      'control-source.test.ts:227: expected DESIGNER_CONTROLS.find((d) => d.widget === "Radio")',
    );
    const choice = { ...radio, widget: "Choice", exclusiveGroup: "join" };
    expect(exclusiveGroupCalls(choice, "wrench-Window1-c_frame")).toEqual([
      '.join("wrench-Window1-c_frame")',
    ]);
    const { exclusiveGroup: _, ...plain } = radio;
    expect(exclusiveGroupCalls(plain, "wrench-Window1-form")).toEqual([]);
  });
});

describe("a file's values are values, never source", () => {
  // A project may come from anyone (a YoreLink share, a downloaded app): what
  // it stores reaches the generated Wren only as Wren literals.
  const HOSTILE = ['a"); Fiber.abort("x', "%(1+1)", "\\n} System.print(1) {"];

  test("a hostile caption, tag and id round-trip as their own text and run nothing", async () => {
    let doc = blankForm();
    HOSTILE.forEach((text, i) => {
      // addControl takes any id: the file's parse is what refuses one (below).
      doc = addControl(doc, "Button", { rect: { x: 10, y: 30 * i }, id: `c_${String(i)}` }).doc;
      doc = setProp(doc, `c_${String(i)}`, "text", text);
      doc = setProp(doc, `c_${String(i)}`, "tag", text);
    });
    doc = addControl(doc, "Text", { rect: { x: 10, y: 120 }, id: "%(1+1)" }).doc;
    const sample = await run(doc);
    try {
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.vm.output()).toBe("");
      HOSTILE.forEach((text, i) => {
        expect(sample.get(`c_${String(i)}`, "text")).toBe(text);
        expect(sample.get(`c_${String(i)}`, "tag")).toBe(text);
      });
      // Its id is its own text: not interpolated into the one it is spelled in.
      expect(sample.widget("%(1+1)").getControlId()).toBe("f_1/%(1+1)");
    } finally {
      await sample.vm.dispose();
    }
  });

  test("hostile prop keys, list items, colours and state looks run nothing; the form builds", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => {
      warn.mockRestore();
    });
    let doc = blankForm();
    doc = addControl(doc, "Button", { rect: { x: 10, y: 10 }, id: "c_k" }).doc;
    doc = addControl(doc, "Segmented", {
      rect: { x: 10, y: 50, width: 120, height: 80 },
      id: "c_list",
    }).doc;
    doc = setProp(doc, "c_list", "segmentLabels", HOSTILE.join("\n"));
    const [quote, interpolation, brace] = HOSTILE as [string, string, string];
    // What a hand-edited file may hold, past what the editor writes.
    doc = {
      ...doc,
      controls: doc.controls.map((c) =>
        c.id === "c_k"
          ? {
              ...c,
              props: {
                ...c.props,
                [quote]: 1,
                [interpolation]: brace,
                [brace]: quote,
                background: quote,
                foreground: interpolation,
              },
              states: {
                hover: { background: quote, foreground: interpolation, cursor: brace },
                selected: { opacity: interpolation, border: brace },
              },
            }
          : c,
      ),
    };
    const sample = await run(doc);
    try {
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.vm.output()).toBe("");
      expect(sample.widget("c_k").getControlId()).toBe("f_1/c_k");
      expect(sample.get("c_list", "segmentLabels")).toBe(HOSTILE.join("\n"));
    } finally {
      await sample.vm.dispose();
    }
  });

  test("a UserControl whose exposed name or raised event is not a name is refused at parse", () => {
    const { project, id } = addUserControl(blankProject());
    for (const [key, value] of [
      ["exposed", [{ name: 'x { Fiber.abort("y") }', control: "c_1", prop: "text" }]],
      ["raises", [{ name: 'Changed { Fiber.abort("y") }', params: [] }]],
    ] as const) {
      const doc = setFormProp(project.userControls[0].doc, key, value as never);
      const text = serializeProject({ ...project, userControls: [{ id, doc }] });
      expect(() => parseProject(text)).toThrow(/is not (a|an event) name/);
    }
  });

  test("a hostile exposed control id stays a string: the forwarded property names it gone", async () => {
    const { project, id } = addUserControl(blankProject());
    const unit = setFormProp(project.userControls[0].doc, "exposed", [
      { name: "caption", control: 'c_1"); Fiber.abort("x', prop: "text" },
    ]);
    let doc = blankForm();
    doc = addControl(doc, "UserControl1", { rect: { x: 0, y: 0 }, id: "c_uc", name: "part" }).doc;
    const p = replaceForm(
      { ...project, userControls: [{ id, doc: unit }] },
      "f_1",
      setCode(doc, FORM1),
    );
    const sample = await startTestRun(p);
    try {
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.vm.output()).toBe("");
      expect(await sample.vm.interpret("System.print(Windows.Window1.part.caption)")).toBe(2);
      expect(
        sample.vm
          .errors()
          .map((e) => e.message)
          .join("\n"),
      ).toContain("caption is not a property any more");
    } finally {
      await sample.vm.dispose();
    }
  });

  test("a file whose control id is not an id is refused, naming it", () => {
    const project = blankProject();
    const doc = addControl(project.forms[0].doc, "Button", {
      rect: { x: 0, y: 0 },
      id: 'c_1"); Fiber.abort("x',
    }).doc;
    const text = serializeProject(replaceForm(project, "f_1", doc));
    expect(() => parseProject(text)).toThrow('c_1\\"); Fiber.abort(\\"x');
  });
});

describe("the printed form image", () => {
  test("draws a list's template as one row of the list", () => {
    let doc = addControl(blankForm(), "ListView", {
      rect: { x: 0, y: 0, width: 200, height: 100 },
      id: "c_list",
    }).doc;
    doc = addControl(doc, "Text", {
      rect: { x: 4, y: 4, width: 100, height: 20 },
      id: "c_row",
      parent: "c_list",
    }).doc;
    const { box, instances } = surfaceImageParts(BUILTIN_CONTROLS, doc);
    try {
      const list = requireFixture(instances.get("c_list"), "the list's instance").widget;
      const text = requireFixture(instances.get("c_row"), "the template's instance").widget;
      const above = new Set<unknown>();
      for (let up: WidgetNode | null = text.parent; up; up = up.parent) above.add(up);
      expect(above.has(list)).toBe(true);
    } finally {
      box.dispose();
    }
  });

  test("keeps a Fill control in a slot at its designed width", () => {
    const { box, instances } = surfaceImageParts(BUILTIN_CONTROLS, slotFillForm());
    const input = requireFixture(
      instances.get("c_in"),
      'control-source.test.ts:322: expected instances.get("c_in")',
    ).widget;
    const pane = requireFixture(
      requiredFixtureProperty(
        requireFixture(
          instances.get("c_split"),
          'control-source.test.ts:323: expected instances.get("c_split")',
        ),
        "slot",
        "Missing test capability: slot",
      ).slot("b"),
      'control-source.test.ts:323: expected instances.get("c_split")!.slot!("b")',
    );
    expect(laidOut(box, input, pane).at).toEqual({ x: 8, y: 8, w: 60, h: 24 });
    box.dispose();
  });
});

describe("a surface with one control that hugs", () => {
  const at = { x: 0, y: 0, width: 200, height: 40 };
  const top = (props: Record<string, string>, where: Partial<typeof at> = {}) => ({
    ...at,
    ...where,
    props,
  });
  const lead = (...controls: ReturnType<typeof top>[]) =>
    leadControl(controls, { width: 200, height: 40 }, (c) => modesOf(c.props));

  test("takes its size from it, when it sits in the corner and is as wide as the surface", () => {
    const card = top({ widthSizing: "fill", heightSizing: "hug" });
    expect(lead(card)).toBe(card);
    // Fixed both ways, off the corner, held to another edge, or narrower
    // than the surface it fills: placed, as any other control.
    expect(lead(top({}))).toBeNull();
    expect(lead(top({ heightSizing: "hug" }, { y: 4 }))).toBeNull();
    expect(lead(top({ heightSizing: "hug", anchor: "bottom left" }))).toBeNull();
    expect(lead(top({ widthSizing: "fill", heightSizing: "hug" }, { width: 100 }))).toBeNull();
    // Two controls: neither.
    expect(lead(card, top({ heightSizing: "hug" }))).toBeNull();
  });

  test("a list's row whose one control hugs is as tall as it, not as the template", () => {
    const rowRoot = (hug: boolean): string => {
      let doc = addControl(blankForm(), "ListView", {
        rect: { x: 0, y: 0, width: 200, height: 120 },
        id: "c_list",
      }).doc;
      doc = addControl(doc, "Text", {
        rect: { x: 0, y: 0, width: 200, height: 22 },
        id: "c_name",
        parent: "c_list",
      }).doc;
      if (hug) doc = setProp(doc, "c_name", "heightSizing", "hug");
      const source = buildClassSource({
        name: "Window1",
        kind: "form",
        controls: doc.controls,
        frame: { width: 400, height: 300 },
        backColor: null,
      });
      const row = source.slice(source.indexOf("(form, item, index) {"));
      return row.split("\n").find((l) => l.includes("var root = ")) ?? "";
    };
    expect(rowRoot(false)).toContain(".height(22)");
    expect(rowRoot(true)).toContain('.heightSizing("hug")');
    expect(rowRoot(true)).not.toContain(".height(22)");
  });
});
