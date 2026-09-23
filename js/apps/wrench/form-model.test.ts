import { describe, expect, test } from "bun:test";
import {
  FORM_MIN,
  applyRects,
  bringToFront,
  sendToBack,
  FormParseError,
  addControl,
  blankForm,
  controlById,
  deleteControls,
  moveControls,
  nextName,
  documentFromRead,
  parseForm,
  pathLabel,
  renameControl,
  resizeControl,
  selectionLabel,
  serializeForm,
  setCode,
  setFormProp,
  setProp,
  validateName,
  type FormDoc,
  setTabIndex,
  tabOrder,
  isLocked,
  outlineTree,
  placeInStack,
  setDesignFlag,
  type OutlineEntry,
  absoluteRect,
  adoptIntoFrames,
  parentOf,
  reparentControls,
  withDescendants,
  isFlowed,
  flowOfControl,
  handlerOf,
  setHandler,
} from "./form-model.ts";
import { CONTROL_TYPES, controlType } from "./controls/registry.ts";

function twoControls(): FormDoc {
  const a = addControl(blankForm(), "button", { rect: { x: 40, y: 60 }, id: "c_a" });
  const b = addControl(a.doc, "label", {
    rect: { x: 200, y: 100, width: 80, height: 40 },
    id: "c_b",
  });
  return b.doc;
}

describe("blankForm / parse / serialize", () => {
  test("a blank form is Form1 480×320 with the class shell", () => {
    const doc = blankForm();
    expect(doc.form).toEqual({
      name: "Form1",
      caption: "Form1",
      width: 480,
      height: 320,
      borderStyle: "sizable",
      controlBox: true,
      minButton: true,
      maxButton: true,
      backColor: null,
      locked: false,
      startPosition: "center",
      left: 0,
      top: 0,
      allowDrop: false,
    });
    expect(doc.controls).toEqual([]);
    expect(doc.code).toBe("class Form1 is Form {\n}\n");
  });

  test("an empty body parses to the blank form (the manifest's defaultRecord starts empty)", () => {
    expect(parseForm("")).toEqual(blankForm());
    expect(parseForm("  \n")).toEqual(blankForm());
  });

  test("a failed read is not a blank project", () => {
    const failed = documentFromRead({ ok: false, error: new Error("disk gone") });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.message).toBe("disk gone");
    const empty = documentFromRead({ ok: true, text: "" });
    expect(empty.ok).toBe(true);
    if (empty.ok) expect(empty.doc).toEqual(blankForm());
    const garbage = documentFromRead({ ok: true, text: "{" });
    expect(garbage.ok).toBe(false);
  });

  test("serialize → parse round-trips byte-identically", () => {
    const doc = twoControls();
    const text = serializeForm(doc);
    expect(parseForm(text)).toEqual(doc);
    expect(serializeForm(parseForm(text))).toBe(text);
  });

  test("serialization has a stable key order and a trailing newline", () => {
    const text = serializeForm(twoControls());
    expect(text.endsWith("}\n")).toBe(true);
    const keys = Object.keys(JSON.parse(text));
    expect(keys).toEqual(["version", "form", "controls", "menus", "code"]);
    const control = JSON.parse(text).controls[0];
    expect(Object.keys(control)).toEqual([
      "id",
      "type",
      "name",
      "x",
      "y",
      "width",
      "height",
      "tabIndex",
      "props",
    ]);
    expect(Object.keys(control.props)).toEqual([
      "caption",
      "enabled",
      "visible",
      "toolTip",
      "tag",
      "group",
      "foreColor",
      "backColor",
      "fontName",
      "fontSize",
      "fontBold",
      "fontItalic",
      "fontUnderline",
      "allowDrop",
      "cancel",
      "default",
      "draggable",
    ]);
  });

  test("props serialize in a fixed order regardless of insertion order", () => {
    const doc = twoControls();
    const reordered = setProp(setProp(doc, "c_a", "visible", false), "c_a", "caption", "Go");
    expect(Object.keys(JSON.parse(serializeForm(reordered)).controls[0].props).slice(0, 3)).toEqual(
      ["caption", "enabled", "visible"],
    );
  });

  test("unknown control types are rejected with a readable error", () => {
    const text = serializeForm(twoControls()).replace('"type": "label"', '"type": "gizmo"');
    expect(() => parseForm(text)).toThrow(FormParseError);
    expect(() => parseForm(text)).toThrow(/Unknown control type "gizmo"/);
  });

  test("bad JSON, non-objects, and foreign versions are rejected", () => {
    expect(() => parseForm("{nope")).toThrow(/Not a Wrench project/);
    expect(() => parseForm("[1]")).toThrow(/not an object/);
    expect(() => parseForm('{"version": 3, "form": {}}')).toThrow(/version 3/);
    expect(() => parseForm('{"version": 1, "form": {"name": "form1"}}')).toThrow(
      /not a valid name/,
    );
    expect(() => parseForm('{"version": 1, "form": {}, "controls": {}}')).toThrow(
      /must be an array/,
    );
  });

  test("missing optional fields take defaults; unknown props survive", () => {
    const doc = parseForm(
      JSON.stringify({
        version: 1,
        form: { width: 300, height: 200 },
        controls: [
          {
            id: "x",
            type: "button",
            name: "Go",
            x: 1,
            y: 2,
            width: 50,
            height: 25,
            props: { extra: "keep" },
          },
        ],
      }),
    );
    expect(doc.form.name).toBe("Form1");
    expect(doc.form.borderStyle).toBe("sizable");
    expect(doc.form.controlBox).toBe(true);
    expect(doc.code).toBe("class Form1 is Form {\n}\n");
    expect(doc.controls[0]?.tabIndex).toBe(0);
    expect(doc.controls[0]?.props).toMatchObject({
      caption: "Go",
      enabled: true,
      visible: true,
      fontSize: 14,
      backColor: null,
      extra: "keep",
    });
  });

  test("duplicate control ids are rejected; form size floors at FORM_MIN", () => {
    const dup = JSON.stringify({
      version: 1,
      form: {},
      controls: [
        { id: "x", type: "button", name: "A", x: 0, y: 0, width: 50, height: 25 },
        { id: "x", type: "button", name: "B", x: 0, y: 0, width: 50, height: 25 },
      ],
    });
    expect(() => parseForm(dup)).toThrow(/Duplicate control id/);
    const tiny = parseForm(JSON.stringify({ version: 1, form: { width: 1, height: 1 } }));
    expect(tiny.form.width).toBe(FORM_MIN.width);
    expect(tiny.form.height).toBe(FORM_MIN.height);
    const foreign = parseForm(
      JSON.stringify({ version: 1, form: { backColor: "red" }, controls: [] }),
    );
    expect(foreign.form.backColor).toBeNull();
    const painted = parseForm(
      JSON.stringify({ version: 1, form: { backColor: "#112233" }, controls: [] }),
    );
    expect(painted.form.backColor).toBe("#112233");
  });

  test("a pre-BorderStyle file's resizable flag becomes the border; bad styles fall back", () => {
    const load = (form: object) => parseForm(JSON.stringify({ version: 1, form })).form;
    expect(load({ resizable: false }).borderStyle).toBe("fixed");
    expect(load({ resizable: true }).borderStyle).toBe("sizable");
    expect(load({ borderStyle: "dialog", resizable: true }).borderStyle).toBe("dialog");
    expect(load({ borderStyle: "wobbly" }).borderStyle).toBe("sizable");
    expect(load({ controlBox: false, maxButton: false })).toMatchObject({
      controlBox: false,
      minButton: true,
      maxButton: false,
    });
    const saved = JSON.parse(
      serializeForm(parseForm(JSON.stringify({ version: 1, form: { resizable: false } }))),
    );
    expect(saved.version).toBe(2);
    expect(saved.form.resizable).toBeUndefined();
    expect(saved.form.borderStyle).toBe("fixed");
  });
});

describe("naming", () => {
  test("nextName counts per prefix and skips taken ordinals", () => {
    const doc = twoControls();
    expect(nextName("button", doc.controls)).toBe("Button2");
    expect(nextName("label", doc.controls)).toBe("Label2");
    const renamed = renameControl(doc, "c_a", "Button3");
    expect(nextName("button", renamed.controls)).toBe("Button1");
  });

  test("validateName enforces the Wren-capitalization rule and uniqueness", () => {
    const doc = twoControls();
    expect(validateName("Ok_1", doc.controls)).toBeNull();
    expect(validateName("ok", doc.controls)).toMatch(/capital letter/);
    expect(validateName("1Up", doc.controls)).toMatch(/capital letter/);
    expect(validateName("My Button", doc.controls)).toMatch(/capital letter/);
    expect(validateName("Button1", doc.controls, "c_b")).toMatch(/already a control/);
    expect(validateName("Button1", doc.controls, "c_a")).toBeNull();
    expect(validateName("Form1", doc.controls, null, "Form1")).toMatch(/form's name/);
  });

  test("renameControl throws the same readable reason", () => {
    expect(() => renameControl(twoControls(), "c_b", "Button1")).toThrow(/already a control/);
    const same = twoControls();
    expect(renameControl(same, "c_a", "Button1")).toBe(same);
  });
});

describe("edit operations", () => {
  test("addControl names, sizes, and clamps a click-to-place; the registry's size is the default", () => {
    const { doc, control } = addControl(blankForm(), "button", { rect: { x: 40, y: 60 } });
    expect(control.name).toBe("Button1");
    expect(control).toMatchObject({ x: 40, y: 60, width: 100, height: 30, tabIndex: 0 });
    expect(control.props).toMatchObject({ caption: "Button1", enabled: true, visible: true });
    expect(doc.controls).toEqual([control]);
    expect(controlType("button").defaultSize).toEqual({ width: 100, height: 30 });
  });

  test("addControl keeps a draw-to-size rect, clamped to the form and the type's minimum", () => {
    const drawn = addControl(blankForm(), "label", {
      rect: { x: 450, y: 300, width: 200, height: 2 },
    });
    expect(drawn.control).toMatchObject({ x: 280, y: 300, width: 200, height: 10 });
    const edge = addControl(blankForm(), "button", { rect: { x: 470, y: 310 } });
    expect(edge.control).toMatchObject({ x: 380, y: 290, width: 100, height: 30 });
  });

  test("moveControls keeps untouched controls by reference and clamps to the form", () => {
    const doc = twoControls();
    const moved = moveControls(doc, ["c_a"], 10, -100);
    expect(controlById(moved, "c_a")).toMatchObject({ x: 50, y: 0 });
    expect(controlById(moved, "c_b")).toBe(controlById(doc, "c_b")!);
    expect(moveControls(doc, ["c_a"], 0, 0)).toBe(doc);
    expect(moveControls(doc, ["nope"], 5, 5)).toBe(doc);
  });

  test("resizeControl clamps to the minimum size and the form; no-op returns the same doc", () => {
    const doc = twoControls();
    const resized = resizeControl(doc, "c_a", { x: 40, y: 60, width: 5, height: 5 });
    expect(controlById(resized, "c_a")).toMatchObject({ width: 20, height: 20 });
    const wide = resizeControl(doc, "c_a", { x: 400, y: 60, width: 200, height: 30 });
    expect(controlById(wide, "c_a")).toMatchObject({ x: 280, width: 200 });
    expect(resizeControl(doc, "c_a", { x: 40, y: 60, width: 100, height: 30 })).toBe(doc);
  });

  test("deleteControls drops ids and keeps tabIndex dense", () => {
    const doc = twoControls();
    const gone = deleteControls(doc, ["c_a"]);
    expect(gone.controls.map((c) => c.id)).toEqual(["c_b"]);
    expect(gone.controls[0]?.tabIndex).toBe(0);
    expect(deleteControls(doc, ["nope"])).toBe(doc);
  });

  test("setProp / setCode / setFormProp are identity-preserving no-ops when unchanged", () => {
    const doc = twoControls();
    expect(setProp(doc, "c_a", "caption", "Button1")).toBe(doc);
    expect(setProp(doc, "c_a", "caption", "Go").controls[0]?.props.caption).toBe("Go");
    expect(setCode(doc, doc.code)).toBe(doc);
    expect(setCode(doc, "x").code).toBe("x");
    expect(setFormProp(doc, "caption", "Form1")).toBe(doc);
    expect(setFormProp(doc, "caption", "Hello").form.caption).toBe("Hello");
  });

  test("shrinking the form floors at FORM_MIN and pulls controls back inside", () => {
    const doc = twoControls();
    const small = setFormProp(setFormProp(doc, "width", 150), "height", 10);
    expect(small.form).toMatchObject({ width: 150, height: FORM_MIN.height });
    expect(controlById(small, "c_a")).toMatchObject({ x: 40, y: 30, width: 100, height: 30 });
    expect(controlById(small, "c_b")).toMatchObject({ x: 70, y: 20, width: 80, height: 40 });
    // Growing never touches a control.
    const big = setFormProp(doc, "width", 800);
    expect(controlById(big, "c_a")).toBe(controlById(doc, "c_a")!);
  });
});

describe("z-order, rects, lock", () => {
  test("bring to front / send to back reorder only, keeping tabIndex and relative order", () => {
    let doc = twoControls();
    doc = addControl(doc, "button", { rect: { x: 0, y: 0 }, id: "c_c" }).doc;
    const front = bringToFront(doc, ["c_a", "c_b"]);
    expect(front.controls.map((c) => c.id)).toEqual(["c_c", "c_a", "c_b"]);
    expect(front.controls.map((c) => c.tabIndex)).toEqual([2, 0, 1]);
    expect(front.controls[1]).toBe(doc.controls[0]!);
    expect(sendToBack(front, ["c_b"]).controls.map((c) => c.id)).toEqual(["c_b", "c_c", "c_a"]);
    expect(bringToFront(doc, ["c_c"])).toBe(doc); // already on top
    expect(sendToBack(doc, ["nope"])).toBe(doc);
  });

  test("applyRects rounds, clamps, and keeps untouched identity", () => {
    const doc = twoControls();
    const next = applyRects(doc, [{ id: "c_a", x: 12.4, y: -5, width: 900, height: 29.6 }]);
    expect(next.controls[0]).toMatchObject({ x: 0, y: 0, width: 480, height: 30 });
    expect(next.controls[1]).toBe(doc.controls[1]!);
    expect(applyRects(doc, [{ ...doc.controls[0]! }])).toBe(doc);
  });

  test("locked round-trips and old files load unlocked", () => {
    const doc = setFormProp(blankForm(), "locked", true);
    expect(parseForm(serializeForm(doc)).form.locked).toBe(true);
    const old = serializeForm(blankForm()).replace(',\n    "locked": false', "");
    expect(old).not.toContain("locked");
    expect(parseForm(old).form.locked).toBe(false);
  });
});

describe("F3 controls", () => {
  test("each type adds with its default name, size and props, and round-trips", () => {
    let doc = blankForm();
    for (const kind of CONTROL_TYPES)
      doc = addControl(doc, kind.type, { rect: { x: 0, y: 0 } }).doc;
    expect(doc.controls.map((c) => c.name)).toEqual([
      "Picture1",
      "Label1",
      "Text1",
      "Group1",
      "Button1",
      "Check1",
      "Radio1",
      "Combo1",
      "List1",
      "HSlider1",
      "VSlider1",
      "Image1",
      "Progress1",
      "Timer1",
      "Dir1",
      "File1",
      "Shape1",
      "Line1",
      "Row1",
      "Column1",
      "CommonDialog1",
    ]);
    for (const c of doc.controls) {
      const kind = controlType(c.type);
      expect([c.width, c.height]).toEqual([kind.defaultSize.width, kind.defaultSize.height]);
      // Every prop the Properties window can edit has a stored default
      // (geometry, name and tabIndex live on the spec; Font on its five keys).
      for (const spec of kind.props) {
        if (["name", "left", "top", "width", "height", "tabIndex", "font"].includes(spec.key))
          continue;
        expect(c.props).toHaveProperty(spec.key);
      }
      expect(kind.props.every((p) => p.description)).toBe(true);
    }
    expect(parseForm(serializeForm(doc))).toEqual(doc);
  });

  test("every control builds a design widget and takes every prop without throwing", () => {
    for (const kind of CONTROL_TYPES) {
      const instance = kind.build("design", kind.defaultProps(`${kind.namePrefix}1`));
      for (const [key, value] of Object.entries(kind.defaultProps("X"))) instance.set(key, value);
      instance.set("fontName", "code");
      instance.set("fontItalic", true);
      instance.set("backColor", "#336699");
      expect(instance.get("fontName")).toBe("code");
      instance.dispose();
    }
  });
});

describe("presentation", () => {
  test("selectionLabel narrates the form, one control, or a count", () => {
    const doc = twoControls();
    expect(selectionLabel(doc, [])).toBe("Form1 — 480 × 320");
    expect(selectionLabel(doc, ["c_a"])).toBe("Button1 — 40, 60 × 100 × 30");
    expect(selectionLabel(doc, ["c_a", "c_b"])).toBe("2 controls selected");
    expect(selectionLabel(doc, ["gone"])).toBe("Form1 — 480 × 320");
  });

  test("pathLabel is the basename", () => {
    expect(pathLabel("/Home/Documents/Wrench/Hello.wrench")).toBe("Hello.wrench");
    expect(pathLabel(null)).toBe("Untitled.wrench");
  });

  test("the registry ships the F1 + F3 controls in VB6's Toolbox order", () => {
    expect(CONTROL_TYPES.map((k) => k.type)).toEqual([
      "picturebox",
      "label",
      "textbox",
      "groupbox",
      "button",
      "checkbox",
      "radio",
      "combobox",
      "listbox",
      "hslider",
      "vslider",
      "image",
      "progressbar",
      "timer",
      "dirlist",
      "filelist",
      "shape",
      "line",
      "row",
      "column",
      "commondialog",
    ]);
    // The default (double-click) event is VB6's for each control.
    const defaults: Record<string, string | undefined> = {
      textbox: "Change",
      combobox: "Change",
      hslider: "Change",
      vslider: "Change",
      timer: "Timer",
      commondialog: undefined,
      dirlist: "Change",
      shape: undefined,
      line: undefined,
    };
    for (const kind of CONTROL_TYPES) {
      const expected = kind.type in defaults ? defaults[kind.type] : "Click";
      expect(kind.events[0]?.name).toBe(expected);
      expect(kind.minSize.width).toBeLessThanOrEqual(kind.defaultSize.width);
      expect(kind.minSize.height).toBeLessThanOrEqual(kind.defaultSize.height);
    }
    expect(() => controlType("gizmo")).toThrow(/Unknown control type/);
  });
});

describe("F5 names and tab order", () => {
  test("names the scripting system's app classes are refused when reserved", () => {
    const doc = addControl(blankForm(), "button", { rect: { x: 0, y: 0 } }).doc;
    const id = doc.controls[0]!.id;
    expect(() => renameControl(doc, id, "Mail", new Set(["Mail"]))).toThrow("scripting class");
    expect(() => renameControl(doc, id, "Keys")).toThrow("already a name");
    expect(renameControl(doc, id, "Mailer", new Set(["Mail"])).controls[0]!.name).toBe("Mailer");
  });

  test("setTabIndex renumbers every control around the new place (VB6)", () => {
    let doc = blankForm();
    for (let i = 0; i < 3; i++) doc = addControl(doc, "button", { rect: { x: i * 10, y: 0 } }).doc;
    const [a, b, c] = doc.controls.map((ctl) => ctl.id);
    doc = setTabIndex(doc, c!, 0);
    expect(tabOrder(doc).map((ctl) => ctl.id)).toEqual([c, a, b]);
    expect(doc.controls.map((ctl) => ctl.tabIndex)).toEqual([1, 2, 0]);
    expect(setTabIndex(doc, c!, 0)).toBe(doc);
    expect(tabOrder(setTabIndex(doc, c!, 99)).at(-1)!.id).toBe(c);
  });
});

describe("outline, stack placement, design-time flags", () => {
  function three(): FormDoc {
    return addControl(twoControls(), "button", { rect: { x: 0, y: 0 }, id: "c_c" }).doc;
  }

  test("placeInStack moves to an index among the others, keeping tabIndex", () => {
    const doc = three();
    const mid = placeInStack(doc, ["c_c"], 1);
    expect(mid.controls.map((c) => c.id)).toEqual(["c_a", "c_c", "c_b"]);
    expect(mid.controls.map((c) => c.tabIndex)).toEqual([0, 2, 1]);
    expect(mid.controls[0]).toBe(doc.controls[0]!);
    expect(placeInStack(doc, ["c_a"], 99).controls.map((c) => c.id)).toEqual(["c_b", "c_c", "c_a"]);
    expect(placeInStack(doc, ["c_c"], -4).controls.map((c) => c.id)).toEqual(["c_c", "c_a", "c_b"]);
    expect(placeInStack(doc, ["c_b"], 1)).toBe(doc); // already there
    expect(placeInStack(doc, ["nope"], 0)).toBe(doc);
  });

  test("outlineTree is z-order at every level and nests through parentOf", () => {
    const doc = three();
    const flat = outlineTree(doc.controls);
    expect(flat.map((e) => e.control.id)).toEqual(["c_a", "c_b", "c_c"]);
    expect(flat.every((e) => e.children.length === 0)).toBe(true);
    expect(flat[0]!.control).toBe(doc.controls[0]!);
    // F8 containers: c_a holds c_c; the child keeps its own stack order.
    const nested = outlineTree(doc.controls, (c) => (c.id === "c_c" ? "c_a" : null));
    expect(nested.map((e) => e.control.id)).toEqual(["c_a", "c_b"]);
    expect(nested[0]!.children.map((e) => e.control.id)).toEqual(["c_c"]);
  });

  test("outlineTree lifts unknown parents, self-parents and cycles to the top", () => {
    const doc = three();
    const parents: Record<string, string> = { c_a: "c_b", c_b: "c_a", c_c: "gone" };
    const tree = outlineTree(doc.controls, (c) => parents[c.id] ?? null);
    const ids = (entries: readonly OutlineEntry[]): string[] =>
      entries.flatMap((e) => [e.control.id, ...ids(e.children)]);
    expect(ids(tree).sort()).toEqual(["c_a", "c_b", "c_c"]);
    expect(tree.map((e) => e.control.id)).toContain("c_c");
    expect(outlineTree(doc.controls, (c) => c.id).map((e) => e.control.id)).toEqual([
      "c_a",
      "c_b",
      "c_c",
    ]);
  });

  test("lock and hide are per control, round-trip, and are omitted when off", () => {
    const doc = twoControls();
    const locked = setDesignFlag(doc, "c_a", "locked", true);
    expect(locked.controls[0]!.locked).toBe(true);
    expect(locked.controls[1]).toBe(doc.controls[1]!);
    expect(setDesignFlag(locked, "c_a", "locked", true)).toBe(locked);
    expect(isLocked(locked, locked.controls[0]!)).toBe(true);
    expect(isLocked(locked, locked.controls[1]!)).toBe(false);
    expect(isLocked(setFormProp(doc, "locked", true), doc.controls[1]!)).toBe(true);
    const hidden = setDesignFlag(locked, "c_b", "hidden", true);
    const text = serializeForm(hidden);
    expect(parseForm(text).controls.map((c) => [c.locked, c.hidden])).toEqual([
      [true, undefined],
      [undefined, true],
    ]);
    const cleared = setDesignFlag(
      setDesignFlag(hidden, "c_a", "locked", false),
      "c_b",
      "hidden",
      false,
    );
    expect("locked" in cleared.controls[0]!).toBe(false);
    expect(serializeForm(cleared)).toBe(serializeForm(doc));
    expect(serializeForm(doc)).not.toMatch(/"(locked|hidden)": (true|false),\n\s+"props"/);
  });
});

describe("containers (F8)", () => {
  function framed(): FormDoc {
    let doc = addControl(blankForm(), "groupbox", {
      rect: { x: 100, y: 50, width: 200, height: 150 },
      id: "c_f",
    }).doc;
    doc = addControl(doc, "radio", {
      rect: { x: 10, y: 20, width: 100, height: 24 },
      id: "c_r",
      parent: "c_f",
    }).doc;
    doc = addControl(doc, "button", { rect: { x: 350, y: 10 }, id: "c_b" }).doc;
    return doc;
  }

  test("a control drawn into a container keeps a container-relative rect", () => {
    const doc = framed();
    expect(controlById(doc, "c_r")).toMatchObject({ parent: "c_f", x: 10, y: 20 });
    expect(absoluteRect(doc, "c_r")).toEqual({ x: 110, y: 70, width: 100, height: 24 });
    expect(parentOf(doc, "c_r")).toBe("c_f");
    // Drawing into something that is not a container lands on the form.
    const onButton = addControl(doc, "label", { rect: { x: 0, y: 0 }, parent: "c_b" });
    expect(onButton.control.parent).toBeUndefined();
  });

  test("moves and resizes clamp to the container; a shrinking container pulls children in", () => {
    let doc = moveControls(framed(), ["c_r"], 500, 0);
    expect(controlById(doc, "c_r")!.x).toBe(100);
    doc = resizeControl(doc, "c_f", { x: 100, y: 50, width: 120, height: 150 });
    expect(controlById(doc, "c_r")!.x).toBe(20);
    // A form resize leaves children in their frame alone.
    doc = setFormProp(doc, "width", 200);
    expect(controlById(doc, "c_f")!.x).toBe(80);
    expect(controlById(doc, "c_r")!.x).toBe(20);
  });

  test("reparent moves into and out of containers, refusing cycles", () => {
    let doc = reparentControls(framed(), ["c_b"], "c_f", -340, 30);
    expect(controlById(doc, "c_b")).toMatchObject({ parent: "c_f", x: 10, y: 40 });
    // It lands on top of the container's other children.
    expect(doc.controls.map((c) => c.id)).toEqual(["c_f", "c_r", "c_b"]);
    doc = reparentControls(doc, ["c_r"], null, 110, 50);
    expect(controlById(doc, "c_r")!.parent).toBeUndefined();
    expect(controlById(doc, "c_r")).toMatchObject({ x: 120, y: 70 });
    // A container cannot go inside itself or its child.
    expect(reparentControls(doc, ["c_f"], "c_f")).toBe(doc);
    expect(reparentControls(doc, ["c_f"], "c_b")).toBe(doc);
  });

  test("deleting a container deletes what is inside it", () => {
    const doc = deleteControls(framed(), ["c_f"]);
    expect(doc.controls.map((c) => c.id)).toEqual(["c_b"]);
  });

  test("z-order is per container", () => {
    let doc = addControl(framed(), "label", {
      rect: { x: 0, y: 0 },
      id: "c_l",
      parent: "c_f",
    }).doc;
    // [f, r, b, l]; within f: [r, l].
    doc = sendToBack(doc, ["c_l"]);
    expect(doc.controls.map((c) => c.id)).toEqual(["c_f", "c_l", "c_r", "c_b"]);
    doc = bringToFront(doc, ["c_l", "c_f"]);
    const order = doc.controls.map((c) => c.id);
    expect(order.indexOf("c_f")).toBeGreaterThan(order.indexOf("c_b"));
    expect(order.indexOf("c_l")).toBeGreaterThan(order.indexOf("c_r"));
    expect(
      placeInStack(doc, ["c_r"], 5)
        .controls.filter((c) => c.parent)
        .map((c) => c.id),
    ).toEqual(["c_l", "c_r"]);
  });

  test("outline nests by parent; withDescendants walks every depth", () => {
    const doc = framed();
    const tree = outlineTree(doc.controls, (c) => parentOf(doc, c.id));
    expect(tree.map((e) => e.control.id)).toEqual(["c_f", "c_b"]);
    expect(tree[0]!.children.map((e) => e.control.id)).toEqual(["c_r"]);
    expect(withDescendants(doc.controls, ["c_f"])).toEqual(["c_f", "c_r"]);
  });

  test("parent round-trips and bad parents are dropped at parse", () => {
    const doc = framed();
    const text = serializeForm(doc);
    expect(text).toContain('"parent": "c_f"');
    expect(parseForm(text).controls[1]!.parent).toBe("c_f");
    const bad = JSON.parse(text);
    bad.controls[1].parent = "c_b"; // a Button is not a container
    expect(parseForm(JSON.stringify(bad)).controls[1]!.parent).toBeUndefined();
  });

  test("an old file adopts the controls drawn over a GroupBox", () => {
    let doc = addControl(blankForm(), "groupbox", {
      rect: { x: 100, y: 50, width: 200, height: 150 },
      id: "g",
    }).doc;
    doc = addControl(doc, "radio", {
      rect: { x: 110, y: 70, width: 100, height: 24 },
      id: "in",
    }).doc;
    doc = addControl(doc, "radio", {
      rect: { x: 10, y: 10, width: 100, height: 24 },
      id: "out",
    }).doc;
    // Straddling the edge: not adopted.
    doc = addControl(doc, "label", {
      rect: { x: 250, y: 60, width: 100, height: 20 },
      id: "edge",
    }).doc;
    const adopted = adoptIntoFrames(doc);
    expect(controlById(adopted, "in")).toMatchObject({ parent: "g", x: 10, y: 20 });
    expect(controlById(adopted, "out")!.parent).toBeUndefined();
    expect(controlById(adopted, "edge")!.parent).toBeUndefined();
    expect(adoptIntoFrames(adopted)).toBe(adopted);
  });
});

test("a RadioButton dropped into a set that has a choice lets go of its own", () => {
  let doc = addControl(blankForm(), "groupbox", {
    rect: { x: 0, y: 0, width: 200, height: 150 },
    id: "g",
  }).doc;
  doc = addControl(doc, "radio", { rect: { x: 10, y: 20 }, id: "in", parent: "g" }).doc;
  doc = addControl(doc, "radio", { rect: { x: 300, y: 20 }, id: "out" }).doc;
  doc = setProp(setProp(doc, "in", "value", true), "out", "value", true);
  const moved = reparentControls(doc, ["out"], "g", -290, 40);
  expect(controlById(moved, "out")!.props.value).toBe(false);
  expect(controlById(moved, "in")!.props.value).toBe(true);
  // Into a container with no choice yet, it keeps it.
  const alone = reparentControls(setProp(doc, "in", "value", false), ["out"], "g", -290, 40);
  expect(controlById(alone, "out")!.props.value).toBe(true);
});

describe("layout containers and anchors (F8)", () => {
  test("resizing the form moves anchored controls, and the contents of anchored containers", () => {
    let doc = addControl(blankForm(), "button", {
      rect: { x: 380, y: 280, width: 90, height: 30 },
      id: "ok",
    }).doc;
    doc = setProp(doc, "ok", "anchor", "bottom right");
    doc = addControl(doc, "groupbox", {
      rect: { x: 10, y: 10, width: 200, height: 100 },
      id: "g",
    }).doc;
    doc = setProp(doc, "g", "anchor", "top left right");
    doc = addControl(doc, "label", {
      rect: { x: 150, y: 20, width: 40, height: 20 },
      id: "l",
      parent: "g",
    }).doc;
    doc = setProp(doc, "l", "anchor", "top right");
    const wider = setFormProp(setFormProp(doc, "width", 580), "height", 420);
    expect(controlById(wider, "ok")).toMatchObject({ x: 480, y: 380 });
    expect(controlById(wider, "g")).toMatchObject({ x: 10, width: 300 });
    expect(controlById(wider, "l")).toMatchObject({ x: 250, y: 20 });
    // Resizing the GroupBox itself carries its anchored label too.
    const narrower = resizeControl(wider, "g", { x: 10, y: 10, width: 250, height: 100 });
    expect(controlById(narrower, "l")!.x).toBe(200);
  });

  test("a control in a Row is flowed; the Row's children do not anchor", () => {
    let doc = addControl(blankForm(), "row", {
      rect: { x: 0, y: 0, width: 300, height: 40 },
      id: "r",
    }).doc;
    doc = addControl(doc, "button", { rect: { x: 0, y: 0 }, id: "b", parent: "r" }).doc;
    expect(isFlowed(doc, "b")).toBe(true);
    expect(isFlowed(doc, "r")).toBe(false);
    expect(flowOfControl(controlById(doc, "r"))?.direction).toBe("row");
    const wider = resizeControl(doc, "r", { x: 0, y: 0, width: 400, height: 40 });
    expect(controlById(wider, "b")).toEqual(controlById(doc, "b"));
  });
});

describe("shared handlers", () => {
  function three(): FormDoc {
    let doc = blankForm();
    doc = addControl(doc, "button", { rect: { x: 0, y: 0 }, id: "b1" }).doc;
    doc = addControl(doc, "label", { rect: { x: 100, y: 0 }, id: "l1" }).doc;
    return addControl(doc, "timer", { rect: { x: 200, y: 0 }, id: "t1" }).doc;
  }

  test("controls of different types share one handler; the default is <Name>_<Event>", () => {
    const doc = setHandler(three(), ["b1", "l1", "t1"], "Click", "digitClick");
    expect(handlerOf(controlById(doc, "b1")!, "Click")).toEqual({
      method: "digitClick",
      shared: true,
    });
    expect(handlerOf(controlById(doc, "l1")!, "Click")).toEqual({
      method: "digitClick",
      shared: true,
    });
    // A Timer has no Click: left alone.
    expect(controlById(doc, "t1")!.handlers).toBeUndefined();
    expect(handlerOf(controlById(doc, "b1")!, "GotFocus")).toEqual({
      method: "Button1_GotFocus",
      shared: false,
    });
    // Back to the default: the field goes away entirely.
    const back = setHandler(doc, ["b1"], "Click", null);
    expect(controlById(back, "b1")!.handlers).toBeUndefined();
    expect(setHandler(back, ["b1"], "Click", null)).toBe(back);
    expect(() => setHandler(doc, ["b1"], "Click", "no good")).toThrow("method name");
  });

  test("handlers round-trip through the form record; a bad one is refused", () => {
    const doc = setHandler(three(), ["b1"], "Click", "digitClick");
    expect(parseForm(serializeForm(doc))).toEqual(doc);
    const bad = JSON.parse(serializeForm(doc));
    bad.controls[0].handlers.Click = "1x";
    expect(() => parseForm(JSON.stringify(bad))).toThrow("method name");
  });
});
