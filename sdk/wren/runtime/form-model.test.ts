import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import {
  FORM_MIN,
  applyRects,
  bringToFront,
  sendToBack,
  addControl,
  blankForm,
  controlById,
  deleteControls,
  moveControls,
  nextName,
  parseFormRecord,
  pathLabel,
  renameControl,
  renameForm,
  resizeControl,
  selectionLabel,
  serializeForm,
  setCode,
  setFormProp,
  setProp,
  validateClassName,
  validateControlName,
  type WindowDoc,
  setTabIndex,
  tabOrder,
  isLocked,
  outlineTree,
  placeInStack,
  setDesignFlag,
  type OutlineEntry,
  absoluteRect,
  parentOf,
  reparentControls,
  withDescendants,
  isFlowed,
  flowOfControl,
  handlerOf,
  setFormHandler,
  setHandler,
  changedProps,
  setStateLook,
  setStateValue,
  stateLooksOf,
  withMobileOverrides,
  setMobileOverride,
} from "./form-model.ts";
import { controlTypes } from "./controls/registry.ts";
import { writeYaml, type YamlRecord } from "./project-yaml.ts";
import { lowerStateLook } from "./state-looks.ts";
import { readFixtureYaml as readFile, yamlRecord, yamlRecords } from "./testing/yaml-values.ts";

/** One form record's text back into a form (a project's `forms` entry). */
function parseForm(text: string): WindowDoc {
  return parseFormRecord(readFile(text));
}

test("new buttons hug height while saved fixed buttons keep their geometry across saves", () => {
  const doc = addControl(blankForm(), "Button", { rect: { x: 10, y: 10 } }).doc;
  expect(requireFixture(doc.controls[0], "expected doc.controls[0]").props.heightSizing).toBe(
    "hug",
  );
  const saved = serializeForm(doc);
  expect(
    requireFixture(parseForm(saved).controls[0], "expected parseForm(saved).controls[0]").props
      .heightSizing,
  ).toBe("hug");
  const oldFile = readFile(saved);
  const oldControl = requireFixture(yamlRecords(oldFile.controls)[0], "expected saved control");
  delete yamlRecord(oldControl.props).heightSizing;
  oldControl.height = 52;
  const old = parseFormRecord(oldFile);
  expect(requireFixture(old.controls[0], "expected old.controls[0]").props.heightSizing).toBe(
    "fixed",
  );
  const again = parseForm(serializeForm(old));
  expect(requireFixture(again.controls[0], "expected again.controls[0]").props.heightSizing).toBe(
    "fixed",
  );
  expect(requireFixture(again.controls[0], "expected again.controls[0]").height).toBe(52);
});

function twoControls(): WindowDoc {
  const a = addControl(blankForm(), "Button", { rect: { x: 40, y: 60 }, id: "c_a" });
  const b = addControl(a.doc, "Text", {
    rect: { x: 200, y: 100, width: 80, height: 40 },
    id: "c_b",
  });
  return b.doc;
}

describe("blankForm / parse / serialize", () => {
  test("a blank form is Window1 480×320 with the class shell", () => {
    const doc = blankForm();
    expect(doc.form).toEqual({
      name: "Window1",
      text: "Window1",
      width: 480,
      height: 320,
      resizable: true,
      titlebar: true,
      closable: true,
      minimizable: true,
      maximizable: true,
      utility: false,
      backColor: null,
      locked: false,
      startPosition: "center",
      allowDrop: false,
      initialFocus: null,
    });
    expect(doc.controls).toEqual([]);
    expect(doc.code).toBe(`import "gui/toolkit" for Window\n\nclass Window1 is Window {\n}\n`);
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
    const keys = Object.keys(readFile(text));
    expect(keys).toEqual(["window", "controls", "commands", "code"]);
    const control = yamlRecords(readFile(text).controls)[0];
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
    // Non-fixed sizing is explicit in files, even when it is the Toolbox default.
    expect(control.props).toEqual({ heightSizing: "hug" });
  });

  test("props serialize in a fixed order regardless of insertion order", () => {
    const doc = twoControls();
    let reordered = setProp(setProp(doc, "c_a", "visible", false), "c_a", "text", "Go");
    reordered = setProp(setProp(reordered, "c_a", "draggable", true), "c_a", "enabled", false);
    expect(
      Object.keys(yamlRecord(yamlRecords(readFile(serializeForm(reordered)).controls)[0].props)),
    ).toEqual(["text", "enabled", "visible", "draggable", "heightSizing"]);
  });

  test("every control type: a default is omitted and parses back equal", () => {
    // A form not named Window1, so a Text left out as "the name" reads back as
    // THIS form's name, not the blank form's.
    let doc = renameForm(blankForm(), "Main");
    doc = { ...doc, form: { ...doc.form, text: "Main" } };
    for (const [i, kind] of controlTypes().entries())
      doc = addControl(doc, kind.type, {
        rect: { x: 10, y: 10 + i * 20 },
        id: `c_${String(i)}`,
      }).doc;
    // One renamed control still titled by its old name: that Text is no
    // longer the default, so it is written.
    doc = renameControl(doc, "c_0", "renamed");
    const record = readFile(serializeForm(doc));
    expect(record.window).toEqual({ name: "Main", width: 480, height: 320 });
    for (const [i, c] of yamlRecords(record.controls).entries()) {
      const wanted: Record<string, unknown> =
        i === 0 && "text" in requireFixture(doc.controls[0], "first control").props
          ? { text: requireFixture(doc.controls[0], "first control").props.text }
          : {};
      for (const key of ["widthSizing", "heightSizing"])
        if (requireFixture(doc.controls[i], "control").props[key] !== "fixed")
          wanted[key] = requireFixture(doc.controls[i], "control").props[key];
      expect([c.type, c.props]).toEqual([
        requireFixture(controlTypes()[i], "control type").type,
        wanted,
      ]);
    }
    expect(parseForm(serializeForm(doc))).toEqual(doc);
  });

  test("a changed prop is written; set back to its default it is gone", () => {
    const doc = twoControls();
    const changed = setFormProp(
      setProp(doc, "c_b", "font", "default 20px"),
      "backColor",
      "#336699",
    );
    const record = readFile(serializeForm(changed));
    expect(yamlRecords(record.controls)[1].props).toEqual({ font: "default 20px" });
    expect(yamlRecord(record.window).backColor).toBe("#336699");
    const reset = setFormProp(setProp(changed, "c_b", "font", "default 14px"), "backColor", null);
    expect(serializeForm(reset)).toBe(serializeForm(doc));
    expect(yamlRecords(readFile(serializeForm(reset)).controls)[1].props).toEqual({});
  });

  test("a control's colour pair is a { light, dark } mapping in the file", () => {
    const doc = setProp(
      setProp(twoControls(), "c_b", "background", "#336699/#88aadd"),
      "c_b",
      "foreground",
      "accent",
    );
    const record = readFile(serializeForm(doc));
    expect(yamlRecords(record.controls)[1].props).toEqual({
      background: { light: "#336699", dark: "#88aadd" },
      foreground: "accent",
    });
    expect(parseForm(serializeForm(doc))).toEqual(doc);
  });

  test("an adaptive colour's opacity is an `opacity` key in the file, for props and the form", () => {
    const doc = setFormProp(
      setProp(twoControls(), "c_b", "background", "#336699/#88aadd@0.5"),
      "backColor",
      "#336699/#88aadd@0.25",
    );
    const record = readFile(serializeForm(doc));
    expect(yamlRecord(yamlRecords(record.controls)[1].props).background).toEqual({
      light: "#336699",
      dark: "#88aadd",
      opacity: 0.5,
    });
    expect(yamlRecord(record.window).backColor).toEqual({
      light: "#336699",
      dark: "#88aadd",
      opacity: 0.25,
    });
    expect(parseForm(serializeForm(doc))).toEqual(doc);
    // A bad opacity is a bad colour: kept, and written back as it was.
    const written = { light: "#336699", dark: "#88AADD", opacity: 3 };
    const bad = parseForm(writeYaml({ window: { backColor: written } }));
    expect(bad.form.backColor).toBe(JSON.stringify(written));
    expect(yamlRecord(readFile(serializeForm(bad)).window).backColor).toEqual(written);
  });

  test("text that is no colour, font or padding survives a save, and draws as not set", () => {
    const doc = twoControls();
    const misspelt = {
      ...doc,
      form: { ...doc.form, backColor: "acent", mobile: { backColor: "#12" } },
      controls: doc.controls.map((c) =>
        c.id === "c_b"
          ? {
              ...c,
              props: { ...c.props, background: "acent", font: "default bold 16px", padding: "4,8" },
              mobile: { background: "#33669", foreground: "accent" },
              states: { hover: { background: "acent" } },
            }
          : c,
      ),
    };
    const text = serializeForm(misspelt);
    const read = parseForm(text);
    expect(read).toEqual(misspelt);
    expect(serializeForm(read)).toBe(text);
    // A mobile value that cannot be read leaves the desktop's.
    const mobile = withMobileOverrides(read);
    expect(mobile.form.backColor).toBe("acent");
    expect(controlById(mobile, "c_b")?.props).toMatchObject({
      background: "acent",
      foreground: "accent",
    });
    expect(lowerStateLook({ background: "acent" })).toEqual({});
  });

  test("a form's Text left out is its name; a Text that differs is written", () => {
    const doc = renameForm(blankForm(), "Main");
    // blankForm's Text is "Window1": after the rename it differs from the name.
    expect(yamlRecord(readFile(serializeForm(doc)).window).text).toBe("Window1");
    expect(parseForm(serializeForm(doc)).form.text).toBe("Window1");
    const titled = setFormProp(doc, "text", "Main");
    expect(yamlRecord(readFile(serializeForm(titled)).window).text).toBeUndefined();
    expect(parseForm(serializeForm(titled)).form.text).toBe("Main");
  });

  test("a type no Toolbox control has is kept as it is (F15.1)", () => {
    // A UserControl, or one a library provides that has not resolved: the
    // file still opens, its props stay exactly as stored, and it writes back
    // byte for byte.
    const base = twoControls();
    const text = serializeForm({
      ...base,
      controls: base.controls.map((c) =>
        c.type === "Text" ? { ...c, type: "Gizmo", props: { stars: 4 } } : c,
      ),
    });
    const doc = parseForm(text);
    const gizmo = requireFixture(
      doc.controls.find((c) => c.type === "Gizmo"),
      'form-model.test.ts:225: expected doc.controls.find((c) => c.type === "Gizmo")',
    );
    expect(gizmo.props).toEqual({ stars: 4 });
    expect(serializeForm(doc)).toBe(text);
    // A shape that is not a class name is still refused.
    expect(() => parseForm(text.replace("type: Gizmo", "type: gizmo"))).toThrow(
      /is not a control type name/,
    );
  });

  test("bad names and shapes are rejected", () => {
    expect(() => parseForm('{"controls": []}')).toThrow(/window must be an object/);
    expect(() => parseForm('{"window": {"name": "form1"}}')).toThrow(/not a valid name/);
    expect(() => parseForm('{"window": {}, "controls": {}}')).toThrow(/must be an array/);
  });

  test("missing optional fields take defaults; unknown props survive", () => {
    const doc = parseForm(
      writeYaml({
        window: { width: 300, height: 200 },
        controls: [
          {
            id: "x",
            type: "Button",
            name: "go",
            x: 1,
            y: 2,
            width: 50,
            height: 25,
            props: { extra: "keep" },
          },
        ],
      }),
    );
    expect(doc.form.name).toBe("Window1");
    expect(doc.form.resizable).toBe(true);
    expect(doc.form.titlebar).toBe(true);
    expect(doc.code).toBe(`import "gui/toolkit" for Window\n\nclass Window1 is Window {\n}\n`);
    expect(doc.controls[0]?.tabIndex).toBe(0);
    expect(doc.controls[0]?.props).toMatchObject({
      text: "go",
      enabled: true,
      visible: true,
      background: null,
      extra: "keep",
    });
    expect(doc.controls[0]?.props.font).toBeUndefined(); // The button look supplies its font.
  });

  test("duplicate control ids are rejected; form size floors at FORM_MIN", () => {
    const dup = writeYaml({
      window: {},
      controls: [
        { id: "x", type: "Button", name: "a", x: 0, y: 0, width: 50, height: 25 },
        { id: "x", type: "Button", name: "b", x: 0, y: 0, width: 50, height: 25 },
      ],
    });
    expect(() => parseForm(dup)).toThrow(/Duplicate control id/);
    const tiny = parseForm(writeYaml({ window: { width: 1, height: 1 } }));
    expect(tiny.form.width).toBe(FORM_MIN.width);
    expect(tiny.form.height).toBe(FORM_MIN.height);
    const foreign = parseForm(writeYaml({ window: { backColor: "red" }, controls: [] }));
    expect(foreign.form.backColor).toBe("red");
    const painted = parseForm(writeYaml({ window: { backColor: "#112233" }, controls: [] }));
    expect(painted.form.backColor).toBe("#112233");
    // Theme colours and light/dark pairs survive the round trip as written.
    // A theme colour is its name; a pair is a { light, dark } mapping in the
    // file and its text in memory. The slash form is read, never written.
    const accent = serializeForm(parseForm(writeYaml({ window: { backColor: "accent" } })));
    expect(accent).toContain("backColor: accent");
    const pair = parseForm(
      writeYaml({ window: { backColor: { light: "#336699", dark: "#88AADD" } }, controls: [] }),
    );
    expect(pair.form.backColor).toBe("#336699/#88aadd");
    const written = serializeForm(pair);
    expect(written).toContain("light:");
    expect(written).not.toContain("#336699/#88aadd");
    expect(parseForm(written).form.backColor).toBe("#336699/#88aadd");
    const slash = parseForm(writeYaml({ window: { backColor: "#336699/#88aadd" }, controls: [] }));
    expect(serializeForm(slash)).toBe(written);
  });

  test("the window switches default on; a bad start position is Center", () => {
    const load = (window: YamlRecord) => parseForm(writeYaml({ window })).form;
    expect(load({ resizable: false, maximizable: false })).toMatchObject({
      resizable: false,
      titlebar: true,
      closable: true,
      minimizable: true,
      maximizable: false,
    });
    expect(load({ startPosition: "remember" }).startPosition).toBe("remember");
    expect(load({ startPosition: "manual" }).startPosition).toBe("center");
  });
});

describe("naming", () => {
  test("nextName counts per stem, lowercase-first, and skips what the form uses", () => {
    const doc = twoControls();
    expect(nextName("Button", doc)).toBe("button2");
    expect(nextName("Text", doc)).toBe("text2");
    expect(nextName("Slider", doc)).toBe("slider1");
    const renamed = renameControl(doc, "c_a", "button3");
    expect(nextName("Button", renamed)).toBe("button1");
    // A member the form's code declares is taken too.
    const coded = setCode(doc, "class Window1 is Window {\n  button2() {}\n}\n");
    expect(nextName("Button", coded)).toBe("button3");
  });

  test("validateControlName: lowercase-first, per form, not a Form member or a keyword", () => {
    const doc = twoControls();
    expect(validateControlName(doc, "ok_1")).toBeNull();
    expect(validateControlName(doc, "Ok")).toMatch(/lowercase letter/);
    expect(validateControlName(doc, "1up")).toMatch(/lowercase letter/);
    expect(validateControlName(doc, "my button")).toMatch(/lowercase letter/);
    expect(validateControlName(doc, "helper_")).toMatch(/not ending in one/);
    expect(validateControlName(doc, "button1", "c_b")).toMatch(/already a control named/);
    expect(validateControlName(doc, "button1", "c_a")).toBeNull();
    expect(validateControlName(doc, "text")).toMatch(/member of every form/);
    expect(validateControlName(doc, "while")).toMatch(/Wren reserves/);
    const coded = setCode(doc, "class Window1 is Window {\n  total { 1 }\n}\n");
    expect(validateControlName(coded, "total")).toMatch(/code already declares/);
  });

  test("form names are classes: capitalised, project-wide", () => {
    expect(validateClassName("Main")).toBeNull();
    expect(validateClassName("main")).toMatch(/capital letter/);
    expect(validateClassName("Window")).toMatch(/already a name in Wren/);
    expect(validateClassName("Store", new Set(), new Map([["Store", "the module Store"]]))).toMatch(
      /the module Store/,
    );
    expect(() => renameForm(twoControls(), "button1")).toThrow(/capital letter/);
  });

  test("renameControl throws the same readable reason", () => {
    expect(() => renameControl(twoControls(), "c_b", "button1")).toThrow(/already a control/);
    const same = twoControls();
    expect(renameControl(same, "c_a", "button1")).toBe(same);
  });
});

describe("edit operations", () => {
  test("addControl names, sizes, and clamps a click-to-place; the registry's size is the default", () => {
    const { doc, control } = addControl(blankForm(), "Button", { rect: { x: 40, y: 60 } });
    expect(control.name).toBe("button1");
    expect(control).toMatchObject({ x: 40, y: 60, width: 100, height: 30, tabIndex: 0 });
    expect(control.props).toMatchObject({ text: "button1", enabled: true, visible: true });
    expect(doc.controls).toEqual([control]);
    expect(BUILTIN_CONTROLS.type("Button").defaultSize).toEqual({ width: 100, height: 30 });
  });

  test("addControl keeps a draw-to-size rect, clamped to the form and the type's minimum", () => {
    const drawn = addControl(blankForm(), "Text", {
      rect: { x: 450, y: 300, width: 200, height: 2 },
    });
    expect(drawn.control).toMatchObject({ x: 280, y: 300, width: 200, height: 10 });
    const edge = addControl(blankForm(), "Button", { rect: { x: 470, y: 310 } });
    expect(edge.control).toMatchObject({ x: 380, y: 290, width: 100, height: 30 });
  });

  test("moveControls keeps untouched controls by reference and clamps to the form", () => {
    const doc = twoControls();
    const moved = moveControls(doc, ["c_a"], 10, -100);
    expect(controlById(moved, "c_a")).toMatchObject({ x: 50, y: 0 });
    expect(controlById(moved, "c_b")).toBe(controlById(doc, "c_b"));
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
    expect(setProp(doc, "c_a", "text", "button1")).toBe(doc);
    expect(setProp(doc, "c_a", "text", "Go").controls[0]?.props.text).toBe("Go");
    expect(setCode(doc, doc.code)).toBe(doc);
    expect(setCode(doc, "x").code).toBe("x");
    expect(setFormProp(doc, "text", "Window1")).toBe(doc);
    expect(setFormProp(doc, "text", "Hello").form.text).toBe("Hello");
  });

  test("setProp rejects a row the built-in control type does not have", () => {
    const doc = twoControls();
    expect(() => setProp(doc, "c_a", "default", true)).toThrow(/Button.*default/);
    expect(setProp(doc, "c_a", "defaultButton", true).controls[0]?.props.defaultButton).toBe(true);
  });

  test("shrinking the form floors at FORM_MIN and pulls controls back inside", () => {
    const doc = twoControls();
    const small = setFormProp(setFormProp(doc, "width", 150), "height", 10);
    expect(small.form).toMatchObject({ width: 150, height: FORM_MIN.height });
    expect(controlById(small, "c_a")).toMatchObject({ x: 40, y: 30, width: 100, height: 30 });
    expect(controlById(small, "c_b")).toMatchObject({ x: 70, y: 20, width: 80, height: 40 });
    // Growing never touches a control.
    const big = setFormProp(doc, "width", 800);
    expect(controlById(big, "c_a")).toBe(controlById(doc, "c_a"));
  });
});

describe("z-order, rects, lock", () => {
  test("bring to front / send to back reorder only, keeping tabIndex and relative order", () => {
    let doc = twoControls();
    doc = addControl(doc, "Button", { rect: { x: 0, y: 0 }, id: "c_c" }).doc;
    const front = bringToFront(doc, ["c_a", "c_b"]);
    expect(front.controls.map((c) => c.id)).toEqual(["c_c", "c_a", "c_b"]);
    expect(front.controls.map((c) => c.tabIndex)).toEqual([2, 0, 1]);
    expect(front.controls[1]).toBe(doc.controls[0]);
    expect(sendToBack(front, ["c_b"]).controls.map((c) => c.id)).toEqual(["c_b", "c_c", "c_a"]);
    expect(bringToFront(doc, ["c_c"])).toBe(doc); // already on top
    expect(sendToBack(doc, ["nope"])).toBe(doc);
  });

  test("applyRects rounds, clamps, and keeps untouched identity", () => {
    const doc = twoControls();
    const next = applyRects(doc, [{ id: "c_a", x: 12.4, y: -5, width: 900, height: 29.6 }]);
    expect(next.controls[0]).toMatchObject({ x: 0, y: 0, width: 480, height: 30 });
    expect(next.controls[1]).toBe(doc.controls[1]);
    expect(applyRects(doc, [{ ...doc.controls[0] }])).toBe(doc);
  });

  test("locked round-trips; a record without it is unlocked", () => {
    const doc = setFormProp(blankForm(), "locked", true);
    expect(parseForm(serializeForm(doc)).form.locked).toBe(true);
    expect(parseForm('{"window": {}}').form.locked).toBe(false);
  });
});

describe("F3 controls", () => {
  test("each type adds with its default name, size and props, and round-trips", () => {
    let doc = blankForm();
    for (const kind of controlTypes())
      doc = addControl(doc, kind.type, { rect: { x: 0, y: 0 } }).doc;
    expect(doc.controls.map((c) => c.name)).toEqual([
      "canvas1",
      "text1",
      "input1",
      "textArea1",
      "frame1",
      "button1",
      "checkbox1",
      "radio1",
      "select1",
      "listView1",
      "slider1",
      "image1",
      "progress1",
      "folderList1",
      "fileList1",
      "shape1",
      "box1",
      "segmented1",
      "statusBar1",
      "statusToggle1",
      "toolbar1",
      "toolbarSeparator1",
      "toolPalette1",
      "addressField1",
      "searchField1",
      "audioPlayer1",
      "codeEditor1",
      "console1",
      "markdownView1",
      "mediaControls1",
      "pdfPages1",
      "preview1",
      "richTextEditor1",
      "slide1",
      "videoPlayer1",
      "webView1",
      "engineSurface1",
      "terminalSurface1",
      "artboard1",
      "dockLayout1",
      "documentLayout1",
      "formRow1",
      "listDetail1",
      "spacer1",
      "splitView1",
      "tabbedPane1",
      "columnBrowser1",
      "dataTable1",
      "iconGrid1",
      "propertyGrid1",
      "repeater1",
      "sidebar1",
      "tree1",
      "assistantCharacter1",
      "icon1",
      "meshView1",
      "vectorCanvas1",
      "badge1",
      "emptyState1",
      "notice1",
      "shareStatus1",
      "statTile1",
      "sheet1",
      "table1",
      "link1",
      "colorPicker1",
    ]);
    for (const c of doc.controls) {
      const kind = BUILTIN_CONTROLS.type(c.type);
      expect([c.width, c.height]).toEqual([kind.defaultSize.width, kind.defaultSize.height]);
      // Every prop the Properties window can edit has a stored default
      // (geometry, name and tabIndex live on the spec); a derived row's
      // default depends on the other rows, so a new control stores none.
      // A formula row (a value only a formula gives) stores nothing either.
      const derived = new Set(
        kind.design.rows.filter((r) => r.derived || r.kind === "formula").map((r) => r.key),
      );
      for (const spec of kind.props) {
        if (["name", "left", "top", "width", "height", "tabIndex"].includes(spec.key)) continue;
        if (derived.has(spec.key)) expect(c.props).not.toHaveProperty(spec.key);
        else expect(c.props).toHaveProperty(spec.key);
      }
      expect(kind.props.every((p) => p.description)).toBe(true);
    }
    expect(parseForm(serializeForm(doc))).toEqual(doc);
  });

  test("every control builds a design widget and takes every prop without throwing", () => {
    for (const kind of controlTypes()) {
      const instance = kind.build("design", kind.defaultProps(`${kind.namePrefix}1`));
      for (const [key, value] of Object.entries(kind.defaultProps("X"))) instance.set(key, value);
      if (kind.props.some((p) => p.key === "font")) {
        instance.set("font", "code 14px italic");
        expect(instance.get("font")).toBe("code 14px italic");
      }
      if (kind.props.some((p) => p.key === "background")) instance.set("background", "#336699");
      instance.dispose();
    }
  });
});

describe("presentation", () => {
  test("selectionLabel narrates the form, one control, or a count", () => {
    const doc = twoControls();
    expect(selectionLabel(doc, [])).toBe("Window1 — 480 × 320");
    expect(selectionLabel(doc, ["c_a"])).toBe("button1 — 40, 60 × 100 × 30");
    expect(selectionLabel(doc, ["c_a", "c_b"])).toBe("2 controls selected");
    expect(selectionLabel(doc, ["gone"])).toBe("Window1 — 480 × 320");
  });

  test("pathLabel is the basename", () => {
    expect(pathLabel("/Home/Documents/Wrench/Hello.wrench")).toBe("Hello.wrench");
    expect(pathLabel(null)).toBe("Untitled.wrench");
  });

  test("the registry ships the Toolbox's controls in its order", () => {
    expect(controlTypes().map((k) => k.type)).toEqual([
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
      "Segmented",
      "StatusBar",
      "StatusToggle",
      "Toolbar",
      "ToolbarSeparator",
      "ToolPalette",
      "AddressField",
      "SearchField",
      "AudioPlayer",
      "CodeEditor",
      "Console",
      "MarkdownView",
      "MediaControls",
      "PdfPages",
      "Preview",
      "RichTextEditor",
      "Slide",
      "VideoPlayer",
      "WebView",
      "EngineSurface",
      "TerminalSurface",
      "Artboard",
      "DockLayout",
      "DocumentLayout",
      "FormRow",
      "ListDetail",
      "Spacer",
      "SplitView",
      "TabbedPane",
      "ColumnBrowser",
      "DataTable",
      "IconGrid",
      "PropertyGrid",
      "Repeater",
      "Sidebar",
      "Tree",
      "AssistantCharacter",
      "Icon",
      "MeshView",
      "VectorCanvas",
      "Badge",
      "EmptyState",
      "Notice",
      "ShareStatus",
      "StatTile",
      "Sheet",
      "Table",
      "Link",
      "ColorPicker",
    ]);
    // The default (double-click) event is VB6's for each control.
    const defaults: Record<string, string | undefined> = {
      Canvas: "Paint",
      Input: "Input",
      TextArea: "Input",
      ListView: "Change",
      Slider: "Input",
      FolderList: "Change",
      FileList: "Change",
      Shape: "DragStart",
      Segmented: "Change",
      StatusToggle: "Toggle",
      ToolbarSeparator: "DragStart",
      ListDetail: "DragStart",
      Spacer: "DragStart",
      SplitView: "DragStart",
      TabbedPane: "Change",
      DataTable: "RowClick",
      IconGrid: "Open",
      Select: "Change",
      Sidebar: "Change",
      Tree: "Select",
      AudioPlayer: "PlayingChange",
      CodeEditor: "Change",
      Console: "Submit",
      MarkdownView: "DragStart",
      RichTextEditor: "Input",
      VideoPlayer: "PlayingChange",
      WebView: "Load",
      ColorPicker: "Change",
      ColorPickerPanel: "Change",
      Artboard: "SurfaceResize",
      PropertyGrid: "Edit",
      ToolPalette: "Pick",
      DockLayout: "LayoutChange",
      DocumentLayout: "Activate",
      AddressField: "Submit",
      SearchField: "Input",
      MeshView: "DragStart",
      VectorCanvas: "VectorPointer",
      Sheet: "CellCommit",
      EngineSurface: "Status",
      PdfPages: "Load",
      Slide: "PlayLink",
      TerminalSurface: "Data",
      Repeater: "SelectionChange",
      ColumnBrowser: "ItemPress",
    };
    for (const kind of controlTypes()) {
      const expected = kind.type in defaults ? defaults[kind.type] : "Click";
      expect<string | undefined>(kind.events[0]?.name).toBe(expected);
      expect(kind.minSize.width).toBeLessThanOrEqual(kind.defaultSize.width);
      expect(kind.minSize.height).toBeLessThanOrEqual(kind.defaultSize.height);
    }
    // A type the project does not have is a placeholder: drawn in the
    // designer, refused when the program runs.
    const missing = BUILTIN_CONTROLS.type("Gizmo");
    expect([BUILTIN_CONTROLS.has("Gizmo"), missing.label, missing.props, missing.events]).toEqual([
      false,
      "Gizmo",
      [],
      [],
    ]);
    expect(missing.defaultProps("gizmo1")).toEqual({});
    missing.build("design", {}).dispose();
    expect(() => missing.build("run", {})).toThrow(/not a control this project has/);
    expect(BUILTIN_CONTROLS.find("listview")?.type).toBe("ListView");
  });
});

describe("F5 names and tab order", () => {
  test("a form cannot take the scripting system's app classes when reserved", () => {
    const doc = blankForm();
    expect(() => renameForm(doc, "Mail", new Set(["Mail"]))).toThrow("scripting class");
    expect(() => renameForm(doc, "Window")).toThrow("already a name");
    expect(renameForm(doc, "Mailer", new Set(["Mail"])).form.name).toBe("Mailer");
    // A control's lowercase name can never be a class: `mail` is fine.
    const one = addControl(doc, "Button", { rect: { x: 0, y: 0 } }).doc;
    expect(renameControl(one, one.controls[0].id, "mail").controls[0].name).toBe("mail");
  });

  test("setTabIndex renumbers every control around the new place (VB6)", () => {
    let doc = blankForm();
    for (let i = 0; i < 3; i++) doc = addControl(doc, "Button", { rect: { x: i * 10, y: 0 } }).doc;
    const [a, b, c] = doc.controls.map((ctl) => ctl.id);
    doc = setTabIndex(doc, c, 0);
    expect(tabOrder(doc).map((ctl) => ctl.id)).toEqual([c, a, b]);
    expect(doc.controls.map((ctl) => ctl.tabIndex)).toEqual([1, 2, 0]);
    expect(setTabIndex(doc, c, 0)).toBe(doc);
    expect(
      requireFixture(
        tabOrder(setTabIndex(doc, c, 99)).at(-1),
        "form-model.test.ts:742: expected tabOrder(setTabIndex(doc, c, 99)).at(-1)",
      ).id,
    ).toBe(c);
  });
});

describe("outline, stack placement, design-time flags", () => {
  function three(): WindowDoc {
    return addControl(twoControls(), "Button", { rect: { x: 0, y: 0 }, id: "c_c" }).doc;
  }

  test("placeInStack moves to an index among the others, keeping tabIndex", () => {
    const doc = three();
    const mid = placeInStack(doc, ["c_c"], 1);
    expect(mid.controls.map((c) => c.id)).toEqual(["c_a", "c_c", "c_b"]);
    expect(mid.controls.map((c) => c.tabIndex)).toEqual([0, 2, 1]);
    expect(mid.controls[0]).toBe(doc.controls[0]);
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
    expect(flat[0].control).toBe(doc.controls[0]);
    // F8 containers: c_a holds c_c; the child keeps its own stack order.
    const nested = outlineTree(doc.controls, (c) => (c.id === "c_c" ? "c_a" : null));
    expect(nested.map((e) => e.control.id)).toEqual(["c_a", "c_b"]);
    expect(nested[0].children.map((e) => e.control.id)).toEqual(["c_c"]);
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
    expect(locked.controls[0].locked).toBe(true);
    expect(locked.controls[1]).toBe(doc.controls[1]);
    expect(setDesignFlag(locked, "c_a", "locked", true)).toBe(locked);
    expect(isLocked(locked, locked.controls[0])).toBe(true);
    expect(isLocked(locked, locked.controls[1])).toBe(false);
    expect(isLocked(setFormProp(doc, "locked", true), doc.controls[1])).toBe(true);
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
    expect("locked" in cleared.controls[0]).toBe(false);
    expect(serializeForm(cleared)).toBe(serializeForm(doc));
    expect(serializeForm(doc)).not.toMatch(/"(locked|hidden)": (true|false),\n\s+"props"/);
  });
});

describe("containers (F8)", () => {
  function framed(): WindowDoc {
    let doc = addControl(blankForm(), "Frame", {
      rect: { x: 100, y: 50, width: 200, height: 150 },
      id: "c_f",
    }).doc;
    doc = addControl(doc, "Radio", {
      rect: { x: 10, y: 20, width: 100, height: 24 },
      id: "c_r",
      parent: "c_f",
    }).doc;
    doc = addControl(doc, "Button", { rect: { x: 350, y: 10 }, id: "c_b" }).doc;
    return doc;
  }

  test("a control drawn into a container keeps a container-relative rect", () => {
    const doc = framed();
    expect(controlById(doc, "c_r")).toMatchObject({ parent: "c_f", x: 10, y: 20 });
    expect(absoluteRect(doc, "c_r")).toEqual({ x: 110, y: 70, width: 100, height: 24 });
    expect(parentOf(doc, "c_r")).toBe("c_f");
    // Drawing into something that is not a container lands on the form.
    const onButton = addControl(doc, "Text", { rect: { x: 0, y: 0 }, parent: "c_b" });
    expect(onButton.control.parent).toBeUndefined();
  });

  test("moves and resizes clamp to the container; a shrinking container pulls children in", () => {
    let doc = moveControls(framed(), ["c_r"], 500, 0);
    expect(
      requireFixture(
        controlById(doc, "c_r"),
        'form-model.test.ts:844: expected controlById(doc, "c_r")',
      ).x,
    ).toBe(100);
    doc = resizeControl(doc, "c_f", { x: 100, y: 50, width: 120, height: 150 });
    expect(
      requireFixture(
        controlById(doc, "c_r"),
        'form-model.test.ts:846: expected controlById(doc, "c_r")',
      ).x,
    ).toBe(20);
    // A form resize leaves children in their frame alone.
    doc = setFormProp(doc, "width", 200);
    expect(
      requireFixture(
        controlById(doc, "c_f"),
        'form-model.test.ts:849: expected controlById(doc, "c_f")',
      ).x,
    ).toBe(80);
    expect(
      requireFixture(
        controlById(doc, "c_r"),
        'form-model.test.ts:850: expected controlById(doc, "c_r")',
      ).x,
    ).toBe(20);
  });

  test("reparent moves into and out of containers, refusing cycles", () => {
    let doc = reparentControls(framed(), ["c_b"], "c_f", -340, 30);
    expect(controlById(doc, "c_b")).toMatchObject({ parent: "c_f", x: 10, y: 40 });
    // It lands on top of the container's other children.
    expect(doc.controls.map((c) => c.id)).toEqual(["c_f", "c_r", "c_b"]);
    doc = reparentControls(doc, ["c_r"], null, 110, 50);
    expect(
      requireFixture(
        controlById(doc, "c_r"),
        'form-model.test.ts:859: expected controlById(doc, "c_r")',
      ).parent,
    ).toBeUndefined();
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
    let doc = addControl(framed(), "Text", {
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
    expect(tree[0].children.map((e) => e.control.id)).toEqual(["c_r"]);
    expect(withDescendants(doc.controls, ["c_f"])).toEqual(["c_f", "c_r"]);
  });

  test("parent round-trips and bad parents are dropped at parse", () => {
    const doc = framed();
    const text = serializeForm(doc);
    expect(text).toContain("parent: c_f\n");
    expect(parseForm(text).controls[1].parent).toBe("c_f");
    const bad = readFile(text);
    yamlRecords(bad.controls)[1].parent = "c_b"; // a Button is not a container
    expect(parseForm(writeYaml(bad)).controls[1].parent).toBeUndefined();
  });
});

test("a RadioButton dropped into a set that has a choice lets go of its own", () => {
  let doc = addControl(blankForm(), "Frame", {
    rect: { x: 0, y: 0, width: 200, height: 150 },
    id: "g",
  }).doc;
  doc = addControl(doc, "Radio", { rect: { x: 10, y: 20 }, id: "in", parent: "g" }).doc;
  doc = addControl(doc, "Radio", { rect: { x: 300, y: 20 }, id: "out" }).doc;
  doc = setProp(setProp(doc, "in", "checked", true), "out", "checked", true);
  const moved = reparentControls(doc, ["out"], "g", -290, 40);
  expect(
    requireFixture(
      controlById(moved, "out"),
      'form-model.test.ts:919: expected controlById(moved, "out")',
    ).props.checked,
  ).toBe(false);
  expect(
    requireFixture(
      controlById(moved, "in"),
      'form-model.test.ts:920: expected controlById(moved, "in")',
    ).props.checked,
  ).toBe(true);
  // Into a container with no choice yet, it keeps it.
  const alone = reparentControls(setProp(doc, "in", "checked", false), ["out"], "g", -290, 40);
  expect(
    requireFixture(
      controlById(alone, "out"),
      'form-model.test.ts:923: expected controlById(alone, "out")',
    ).props.checked,
  ).toBe(true);
});

describe("layout containers and anchors (F8)", () => {
  test("resizing the form moves anchored controls, and the contents of anchored containers", () => {
    let doc = addControl(blankForm(), "Button", {
      rect: { x: 380, y: 280, width: 90, height: 30 },
      id: "ok",
    }).doc;
    doc = setProp(doc, "ok", "anchor", "bottom right");
    doc = addControl(doc, "Frame", {
      rect: { x: 10, y: 10, width: 200, height: 100 },
      id: "g",
    }).doc;
    // Fill across: follows both the form's left and right edges.
    doc = setProp(doc, "g", "widthSizing", "fill");
    doc = addControl(doc, "Text", {
      rect: { x: 150, y: 20, width: 40, height: 20 },
      id: "l",
      parent: "g",
    }).doc;
    doc = setProp(doc, "l", "anchor", "top right");
    const wider = setFormProp(setFormProp(doc, "width", 580), "height", 420);
    expect(controlById(wider, "ok")).toMatchObject({ x: 480, y: 380 });
    expect(controlById(wider, "g")).toMatchObject({ x: 10, width: 300 });
    expect(controlById(wider, "l")).toMatchObject({ x: 250, y: 20 });
    // Resizing the Frame itself carries its anchored label too.
    const narrower = resizeControl(wider, "g", { x: 10, y: 10, width: 250, height: 100 });
    expect(
      requireFixture(
        controlById(narrower, "l"),
        'form-model.test.ts:951: expected controlById(narrower, "l")',
      ).x,
    ).toBe(200);
  });

  test("a control in a Row is flowed; the Row's children do not anchor", () => {
    let doc = addControl(blankForm(), "Box", {
      rect: { x: 0, y: 0, width: 300, height: 40 },
      id: "r",
    }).doc;
    doc = setProp(doc, "r", "flow", "row");
    doc = addControl(doc, "Button", { rect: { x: 0, y: 0 }, id: "b", parent: "r" }).doc;
    expect(isFlowed(doc, "b")).toBe(true);
    expect(isFlowed(doc, "r")).toBe(false);
    expect(flowOfControl(controlById(doc, "r"))?.direction).toBe("row");
    const wider = resizeControl(doc, "r", { x: 0, y: 0, width: 400, height: 40 });
    expect(controlById(wider, "b")).toEqual(controlById(doc, "b"));
  });
});

describe("shared handlers", () => {
  function three(): WindowDoc {
    let doc = blankForm();
    doc = addControl(doc, "Button", { rect: { x: 0, y: 0 }, id: "b1" }).doc;
    doc = addControl(doc, "Text", { rect: { x: 100, y: 0 }, id: "l1" }).doc;
    return addControl(doc, "Shape", { rect: { x: 200, y: 0 }, id: "t1" }).doc;
  }

  test("controls of different types share one handler; an unwired event has none", () => {
    const doc = setHandler(BUILTIN_CONTROLS, three(), ["b1", "l1", "t1"], "Click", "digitClick");
    expect(
      handlerOf(
        requireFixture(
          controlById(doc, "b1"),
          'form-model.test.ts:979: expected controlById(doc, "b1")',
        ),
        "Click",
      ),
    ).toBe("digitClick");
    expect(
      handlerOf(
        requireFixture(
          controlById(doc, "l1"),
          'form-model.test.ts:980: expected controlById(doc, "l1")',
        ),
        "Click",
      ),
    ).toBe("digitClick");
    // A Line has no Click: left alone.
    expect(
      requireFixture(
        controlById(doc, "t1"),
        'form-model.test.ts:982: expected controlById(doc, "t1")',
      ).handlers,
    ).toBeUndefined();
    // Nothing is wired by a method's name.
    expect(
      handlerOf(
        requireFixture(
          controlById(doc, "b1"),
          'form-model.test.ts:984: expected controlById(doc, "b1")',
        ),
        "GotFocus",
      ),
    ).toBeNull();
    // Unwired: the field goes away entirely.
    const back = setHandler(BUILTIN_CONTROLS, doc, ["b1"], "Click", null);
    expect(
      requireFixture(
        controlById(back, "b1"),
        'form-model.test.ts:987: expected controlById(back, "b1")',
      ).handlers,
    ).toBeUndefined();
    expect(setHandler(BUILTIN_CONTROLS, back, ["b1"], "Click", null)).toBe(back);
    expect(() => setHandler(BUILTIN_CONTROLS, doc, ["b1"], "Click", "no good")).toThrow(
      "method name",
    );
  });

  test("the form's own events are wired in its handlers; they round-trip", () => {
    const doc = setFormHandler(setFormHandler(three(), "Load", "loaded"), "Resize", "resized");
    expect(handlerOf(doc.form, "Load")).toBe("loaded");
    expect(serializeForm(doc)).toContain("handlers:\n    Load: loaded\n    Resize: resized");
    expect(parseForm(serializeForm(doc))).toEqual(doc);
    const none = setFormHandler(setFormHandler(doc, "Load", null), "Resize", null);
    expect(none.form.handlers).toBeUndefined();
    expect(() => setFormHandler(doc, "Load", "no good")).toThrow("method name");
  });

  test("handlers round-trip through the form record; a bad one is refused", () => {
    const doc = setHandler(BUILTIN_CONTROLS, three(), ["b1"], "Click", "digitClick");
    expect(parseForm(serializeForm(doc))).toEqual(doc);
    const bad = readFile(serializeForm(doc));
    yamlRecord(yamlRecords(bad.controls)[0].handlers).Click = "1x";
    expect(() => parseForm(writeYaml(bad))).toThrow("method name");
  });
});

describe("slots (@wren-slot)", () => {
  function split() {
    let doc = blankForm();
    doc = addControl(doc, "SplitView", {
      rect: { x: 0, y: 0, width: 300, height: 200 },
      id: "s",
    }).doc;
    doc = addControl(doc, "Button", { rect: { x: 4, y: 4 }, id: "a", parent: "s" }).doc;
    doc = addControl(doc, "Button", { rect: { x: 4, y: 4 }, id: "b", parent: "s", slot: "b" }).doc;
    return doc;
  }

  test("a control drawn into a container with slots sits in one: the first by default", () => {
    const doc = split();
    expect(
      requireFixture(
        controlById(doc, "a"),
        'form-model.test.ts:1027: expected controlById(doc, "a")',
      ).slot,
    ).toBe("a");
    expect(
      requireFixture(
        controlById(doc, "b"),
        'form-model.test.ts:1028: expected controlById(doc, "b")',
      ).slot,
    ).toBe("b");
  });

  test("the slot is saved and read back; one the container lacks is its first", () => {
    const doc = split();
    expect(parseForm(serializeForm(doc)).controls.map((c) => c.slot)).toEqual([
      undefined,
      "a",
      "b",
    ]);
    const bad = serializeForm(doc).replace("slot: b", "slot: nowhere");
    expect(
      requireFixture(
        controlById(parseForm(bad), "b"),
        'form-model.test.ts:1039: expected controlById(parseForm(bad), "b")',
      ).slot,
    ).toBe("a");
  });

  test("moving to the other slot, or out of the container, rewrites the slot", () => {
    const doc = reparentControls(split(), ["a"], "s", 0, 0, "b");
    expect(
      requireFixture(
        controlById(doc, "a"),
        'form-model.test.ts:1044: expected controlById(doc, "a")',
      ).slot,
    ).toBe("b");
    const out = reparentControls(doc, ["a"], null);
    expect(
      requireFixture(
        controlById(out, "a"),
        'form-model.test.ts:1046: expected controlById(out, "a")',
      ).slot,
    ).toBeUndefined();
    expect(
      requireFixture(
        controlById(out, "a"),
        'form-model.test.ts:1047: expected controlById(out, "a")',
      ).parent,
    ).toBeUndefined();
  });
});

describe("controls a container lays out (Row, Column, Toolbar)", () => {
  test("are saved without Left/Top, and read back at 0, 0 whatever the file says", () => {
    let doc = blankForm();
    doc = addControl(doc, "Toolbar", {
      rect: { x: 0, y: 0, width: 300, height: 30 },
      id: "bar",
    }).doc;
    doc = addControl(doc, "Button", { rect: { x: 40, y: 3 }, id: "b1", parent: "bar" }).doc;
    const text = serializeForm(doc);
    const record = text.slice(text.indexOf("id: b1"));
    expect(record.slice(0, record.indexOf("props"))).not.toMatch(/\n\s+[xy]: /);
    expect(controlById(parseForm(text), "b1")).toMatchObject({ x: 0, y: 0 });
    const indent = requireFixture(
      /id: b1\n(\s+)type/.exec(text),
      "form-model.test.ts:1063: expected /id: b1\\n(\\s+)type/.exec(text)",
    )[1];
    const stale = text.replace(
      "id: b1\n",
      `id: b1\n${String(indent)}x: 88\n${String(indent)}y: 7\n`,
    );
    expect(controlById(parseForm(stale), "b1")).toMatchObject({ x: 0, y: 0 });
  });
});

describe("derived rows are saved against their own default (Button padding)", () => {
  const button = (props: Record<string, string | number | boolean | null>) => {
    let doc = addControl(blankForm(), "Button", { rect: { x: 0, y: 0 }, id: "b1" }).doc;
    for (const [key, value] of Object.entries(props)) doc = setProp(doc, "b1", key, value);
    return doc;
  };
  const reloaded = (doc: WindowDoc) =>
    requireFixture(
      controlById(parseForm(serializeForm(doc)), "b1"),
      'form-model.test.ts:1075: expected controlById(parseForm(serializeForm(doc)), "b1")',
    );
  const padding = (doc: WindowDoc) => {
    const instance = BUILTIN_CONTROLS.type("Button").build(
      "run",
      requireFixture(
        controlById(doc, "b1"),
        'form-model.test.ts:1077: expected controlById(doc, "b1")',
      ).props,
    );
    const value = String(instance.get("padding"));
    instance.dispose();
    return value;
  };

  test("explicit fonts survive a save while omitted fonts follow the button look", () => {
    for (const [props, expected] of [
      [{}, "default 15px"],
      [{ look: "tool" }, "default 14px"],
      [{ font: "default 14px" }, "default 14px"],
      [{ font: "default 18px bold" }, "default 18px bold"],
    ] as const) {
      const saved = reloaded(button(props));
      const instance = BUILTIN_CONTROLS.type("Button").build("run", saved.props);
      expect(instance.get("font")).toBe(expected);
      instance.dispose();
    }
  });

  test("a new Button stores no padding, and writes none", () => {
    const doc = button({});
    expect(
      requireFixture(
        controlById(doc, "b1"),
        'form-model.test.ts:1085: expected controlById(doc, "b1")',
      ).props.padding,
    ).toBeUndefined();
    expect(
      changedProps(
        requireFixture(
          controlById(doc, "b1"),
          'form-model.test.ts:1086: expected controlById(doc, "b1")',
        ),
      ),
    ).not.toHaveProperty("padding");
    expect(padding(doc)).toBe("3 16");
  });

  test("3 12 is an explicit value on a tool Button with a glyph (it reads 0): it survives a save", () => {
    const doc = button({ look: "tool", iconName: "play", padding: "3 12" });
    expect(
      changedProps(
        requireFixture(
          controlById(doc, "b1"),
          'form-model.test.ts:1091: expected controlById(doc, "b1")',
        ),
      ),
    ).toMatchObject({ padding: "3 12" });
    expect(padding(doc)).toBe("3 12");
    expect(reloaded(doc).props.padding).toBe("3 12");
    expect(padding(parseForm(serializeForm(doc)))).toBe("3 12");
  });

  test("0 on a standard Button survives, and 3 16 there is just the default", () => {
    const zero = button({ padding: "0" });
    expect(reloaded(zero).props.padding).toBe("0");
    expect(padding(parseForm(serializeForm(zero)))).toBe("0");
    expect(
      changedProps(
        requireFixture(
          controlById(button({ padding: "3 16" }), "b1"),
          'form-model.test.ts:1101: expected controlById(button({ padding: "3 16" }), "b1")',
        ),
      ),
    ).not.toHaveProperty("padding");
    // 0 on a tool Button with a glyph IS its default: not written.
    const tool = button({ look: "tool", iconName: "play", padding: "0" });
    expect(
      changedProps(
        requireFixture(
          controlById(tool, "b1"),
          'form-model.test.ts:1104: expected controlById(tool, "b1")',
        ),
      ),
    ).not.toHaveProperty("padding");
    expect(padding(parseForm(serializeForm(tool)))).toBe("0");
  });
});

describe("state looks (the `states` map)", () => {
  /** The two-control form with `states` (YAML text) written on c_a, parsed. */
  const withStates = (states: string): WindowDoc => {
    const record = readFile(serializeForm(twoControls()));
    yamlRecords(record.controls)[0].states = readFile(states);
    return parseFormRecord(record);
  };

  test("parse → serialize round-trips, states in state order and fields sorted", () => {
    const doc = withStates(
      "selected:\n  background: accent@0.28\nhover:\n  underline: true\n  foreground: accent",
    );
    expect(
      requireFixture(
        controlById(doc, "c_a"),
        'form-model.test.ts:1123: expected controlById(doc, "c_a")',
      ).states,
    ).toEqual({
      hover: { foreground: "accent", underline: true },
      selected: { background: "accent@0.28" },
    });
    const text = serializeForm(doc);
    expect(text.indexOf("hover:")).toBeLessThan(text.indexOf("selected:"));
    expect(text.indexOf("foreground: accent")).toBeLessThan(text.indexOf("underline: true"));
    expect(parseForm(text)).toEqual(doc);
    expect(serializeForm(parseForm(text))).toBe(text);
  });

  test("every field kind round-trips; an adaptive colour is a { light, dark } map in the file", () => {
    let doc = twoControls();
    const set = (field: string, value: string | number | boolean) => {
      doc = setStateValue(doc, "c_a", "pressed", field, value);
    };
    set("background", "#336699/#88aadd");
    set("border", "accent");
    set("shadow", "accent@0.5");
    set("opacity", 0.55);
    set("weight", "bold");
    set("underline", true);
    set("cursor", "pointer");
    const text = serializeForm(doc);
    expect(text).toContain("light:");
    expect(text).toContain("dark:");
    expect(text).not.toContain("#336699/");
    expect(parseForm(text)).toEqual(doc);
  });

  test("an unknown state or field, or a wrong-typed value, is a parse error naming it", () => {
    const bad = (states: string, what: string) => {
      expect(() => withStates(states)).toThrow(new RegExp(what.replace(/\./g, "\\.")));
    };
    bad("disabled:\n  opacity: 0.5", "states.disabled");
    bad("hover:\n  sparkle: true", "states.hover.sparkle");
    bad("hover:\n  opacity: x", "states.hover.opacity");
    bad("hover:\n  opacity: 2", "states.hover.opacity");
    bad("hover:\n  weight: heavy", "states.hover.weight");
    bad("hover:\n  underline: 1", "states.hover.underline");
    bad("hover:\n  cursor: spinning", "states.hover.cursor");
    bad("hover: 3", "states.hover");
  });

  test("a bad colour is kept and the file still opens; a null value is ignored", () => {
    const doc = withStates(
      "hover:\n  background: not-a-colour\n  foreground: accent\n  border: null\nfocus:\n  shadow: 7\n  cursor: null",
    );
    expect(
      requireFixture(
        controlById(doc, "c_a"),
        'form-model.test.ts:1171: expected controlById(doc, "c_a")',
      ).states,
    ).toEqual({
      hover: { background: "not-a-colour", foreground: "accent" },
      focus: { shadow: "7" },
    });
  });

  test("setStateLook / setStateValue refuse what the file would refuse", () => {
    const doc = twoControls();
    expect(() => setStateValue(doc, "c_a", "hover", "sparkle", 1)).toThrow(/sparkle/);
    expect(() => setStateValue(doc, "c_a", "disabled" as never, "opacity", 1)).toThrow(/disabled/);
    expect(() => setStateLook(doc, "c_a", "disabled" as never, true)).toThrow(/disabled/);
    expect(() => setStateValue(doc, "c_a", "hover", "opacity", 7)).toThrow(/Opacity/);
    expect(() => setStateValue(doc, "c_a", "hover", "weight", "heavy")).toThrow(/Weight/);
    expect(() => setStateValue(doc, "c_a", "hover", "background", "not-a-colour")).toThrow(
      /Background/,
    );
    expect(() => setStateValue(doc, "c_a", "hover", "underline", "yes")).toThrow(/Underline/);
    const ok = setStateValue(doc, "c_a", "hover", "background", "#336699/#88aadd");
    expect(
      stateLooksOf(
        requireFixture(
          controlById(ok, "c_a"),
          'form-model.test.ts:1186: expected controlById(ok, "c_a")',
        ),
      ).hover,
    ).toEqual({ background: "#336699/#88aadd" });
    expect(parseForm(serializeForm(ok))).toEqual(ok);
    expect(
      stateLooksOf(
        requireFixture(
          controlById(setStateValue(ok, "c_a", "hover", "background", undefined), "c_a"),
          'form-model.test.ts:1189: expected controlById(setStateValue(ok, "c_a", "hover", "background", undefined), "c_a")',
        ),
      ),
    ).toEqual({ hover: {} });
  });

  test("a look left empty after parsing is kept: it exists once added", () => {
    const doc = withStates("hover:\n  background: not-a-colour\nfocus:\n  opacity: null");
    expect(
      requireFixture(
        controlById(doc, "c_a"),
        'form-model.test.ts:1195: expected controlById(doc, "c_a")',
      ).states,
    ).toEqual({ hover: {}, focus: {} });
  });

  test("an empty look is written as `{}` and survives save → reopen", () => {
    const added = setStateLook(twoControls(), "c_a", "hover", true);
    const text = serializeForm(added);
    expect(text).toContain("states:");
    expect(text).toMatch(/hover: \{\}/);
    const reopened = parseForm(text);
    expect(
      requireFixture(
        controlById(reopened, "c_a"),
        'form-model.test.ts:1204: expected controlById(reopened, "c_a")',
      ).states,
    ).toEqual({ hover: {} });
    expect(reopened).toEqual(added);
    expect(serializeForm(reopened)).toBe(text);
    expect(serializeForm(twoControls())).not.toContain("states");
    expect(
      requireFixture(
        controlById(withStates("hover: {}"), "c_a"),
        'form-model.test.ts:1208: expected controlById(withStates("hover: {}"), "c_a")',
      ).states,
    ).toEqual({ hover: {} });
  });

  test("an adaptive colour keeps its opacity through the file", () => {
    let doc = twoControls();
    doc = setStateValue(doc, "c_a", "hover", "background", "#336699/#88aadd@0.5");
    doc = setStateValue(doc, "c_a", "hover", "border", "#336699/#88aadd");
    const text = serializeForm(doc);
    expect(text).toContain("opacity: 0.5");
    expect(
      requireFixture(
        text.match(/opacity:/g),
        "form-model.test.ts:1217: expected text.match(/opacity:/g)",
      ).length,
    ).toBe(1);
    const back = parseForm(text);
    expect(
      requireFixture(
        controlById(back, "c_a"),
        'form-model.test.ts:1219: expected controlById(back, "c_a")',
      ).states,
    ).toEqual(
      requireFixture(
        controlById(doc, "c_a"),
        'form-model.test.ts:1219: expected controlById(doc, "c_a")',
      ).states,
    );
    expect(back).toEqual(doc);
  });

  test("withMobileOverrides passes states through untouched", () => {
    let doc = setStateValue(twoControls(), "c_a", "hover", "foreground", "accent");
    doc = setMobileOverride(doc, "c_a", "width", 99);
    const mobile = withMobileOverrides(doc);
    expect(
      requireFixture(
        controlById(mobile, "c_a"),
        'form-model.test.ts:1227: expected controlById(mobile, "c_a")',
      ).width,
    ).toBe(99);
    expect(
      requireFixture(
        controlById(mobile, "c_a"),
        'form-model.test.ts:1228: expected controlById(mobile, "c_a")',
      ).states,
    ).toBe(
      requireFixture(
        controlById(doc, "c_a"),
        'form-model.test.ts:1228: expected controlById(doc, "c_a")',
      ).states,
    );
  });

  test("setStateLook adds and removes a look; setStateValue adds, edits and removes a field", () => {
    const base = twoControls();
    const on = setStateLook(base, "c_a", "hover", true);
    expect(
      stateLooksOf(
        requireFixture(
          controlById(on, "c_a"),
          'form-model.test.ts:1234: expected controlById(on, "c_a")',
        ),
      ),
    ).toEqual({ hover: {} });
    expect(setStateLook(on, "c_a", "hover", true)).toBe(on);
    expect(controlById(on, "c_b")).toBe(controlById(base, "c_b"));
    const set = setStateValue(on, "c_a", "hover", "opacity", 0.5);
    expect(
      stateLooksOf(
        requireFixture(
          controlById(set, "c_a"),
          'form-model.test.ts:1238: expected controlById(set, "c_a")',
        ),
      ),
    ).toEqual({ hover: { opacity: 0.5 } });
    expect(setStateValue(set, "c_a", "hover", "opacity", 0.5)).toBe(set);
    const edited = setStateValue(set, "c_a", "hover", "opacity", 0.75);
    expect(
      stateLooksOf(
        requireFixture(
          controlById(edited, "c_a"),
          'form-model.test.ts:1241: expected controlById(edited, "c_a")',
        ),
      ),
    ).toEqual({ hover: { opacity: 0.75 } });
    const cleared = setStateValue(edited, "c_a", "hover", "opacity", undefined);
    expect(
      stateLooksOf(
        requireFixture(
          controlById(cleared, "c_a"),
          'form-model.test.ts:1243: expected controlById(cleared, "c_a")',
        ),
      ),
    ).toEqual({ hover: {} });
    expect(setStateValue(cleared, "c_a", "hover", "opacity", undefined)).toBe(cleared);
    // A field set on a state with no look adds the look.
    const implicit = setStateValue(base, "c_a", "selected", "underline", true);
    expect(
      stateLooksOf(
        requireFixture(
          controlById(implicit, "c_a"),
          'form-model.test.ts:1247: expected controlById(implicit, "c_a")',
        ),
      ),
    ).toEqual({ selected: { underline: true } });
    // Removing the last look leaves the control without a `states` key.
    const off = setStateLook(on, "c_a", "hover", false);
    expect(controlById(off, "c_a")).toEqual(controlById(base, "c_a"));
    expect(
      "states" in
        requireFixture(
          controlById(off, "c_a"),
          'form-model.test.ts:1251: expected controlById(off, "c_a")',
        ),
    ).toBe(false);
    expect(setStateLook(off, "c_a", "hover", false)).toBe(off);
    expect(
      stateLooksOf(
        requireFixture(
          controlById(base, "c_a"),
          'form-model.test.ts:1253: expected controlById(base, "c_a")',
        ),
      ),
    ).toEqual({});
  });
});
