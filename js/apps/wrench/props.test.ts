import { describe, expect, test } from "bun:test";
import {
  addControl,
  blankForm,
  controlById,
  setCode,
  setFormProp,
  type FormDoc,
} from "../../../sdk/wren/runtime/form-model.ts";
import { CONTROL_TYPES } from "../../../sdk/wren/runtime/controls/registry.ts";
import {
  FORM_PROPS,
  NEW_HANDLER,
  PropertyEditError,
  applyPropertyEdit,
  defaultsFor,
  sectionsFor,
  sectionsSignature,
  specsFor,
  typeToEditKey,
  valuesFor,
} from "./props.ts";

function doc(): FormDoc {
  const a = addControl(blankForm(), "button", { rect: { x: 40, y: 60 }, id: "c_a" });
  const b = addControl(a.doc, "label", { rect: { x: 200, y: 100 }, id: "c_b" });
  const c = addControl(b.doc, "button", { rect: { x: 10, y: 10 }, id: "c_c" });
  return c.doc;
}

describe("specsFor / sections", () => {
  test("nothing selected → the form's rows; one control → its type's rows", () => {
    expect(specsFor(doc(), [])).toBe(FORM_PROPS);
    const keys = specsFor(doc(), ["c_a"]).map((p) => p.key);
    expect(keys).toContain("name");
    expect(keys).toContain("text");
    expect(keys).toContain("backColor");
    expect(keys).not.toContain("alignment");
    expect(specsFor(doc(), ["c_b"]).map((p) => p.key)).toContain("alignment");
  });

  test("a multi-selection intersects by key and drops (Name)", () => {
    const keys = specsFor(doc(), ["c_a", "c_b"]).map((p) => p.key);
    expect(keys).not.toContain("name");
    expect(keys).not.toContain("alignment");
    expect(keys).toContain("text");
    expect(keys).toContain("enabled");
  });

  test("signature changes only with types and form-vs-control", () => {
    const d = doc();
    expect(sectionsSignature(d, ["c_a"])).toBe(sectionsSignature(d, ["c_c"]));
    expect(sectionsSignature(d, ["c_a"])).not.toBe(sectionsSignature(d, ["c_a", "c_c"]));
    expect(sectionsSignature(d, ["c_a", "c_b"])).toBe(sectionsSignature(d, ["c_b", "c_a"]));
    expect(sectionsSignature(d, [])).toBe("form|true|true");
    // The form's window switches decide its read-only rows.
    expect(sectionsSignature(setFormProp(d, "resizable", false), [])).toBe("form|true|false");
  });

  test("one flush alphabetical list with (Name) pinned first, then the Events", () => {
    const specs = specsFor(doc(), ["c_b"]);
    const sections = sectionsFor(specs);
    // The properties, then an Events category (F11).
    expect(sections.map((s) => s.label)).toEqual([undefined, "Events"]);
    const [flat] = sections;
    expect(flat?.label).toBeUndefined();
    expect(flat?.specs?.[0]?.label).toBe("(Name)");
    const labels = flat!.specs!.slice(1).map((s) => s.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    const color = flat?.specs?.find((s) => s.key === "backColor");
    expect(color).toMatchObject({ kind: "color", unset: "Theme" });
    expect(color?.description).toContain("Theme");
    expect(sectionsFor(FORM_PROPS)[0]?.specs?.[0]?.label).toBe("(Name)");
  });
});

describe("valuesFor", () => {
  test("reads spec fields and props, null colours as blank", () => {
    const { values, mixed } = valuesFor(doc(), ["c_a"]);
    expect(values).toMatchObject({
      name: "button1",
      left: 40,
      top: 60,
      width: 100,
      height: 30,
      text: "button1",
      enabled: true,
      backColor: "",
      font: '{"family":"","size":14,"bold":false,"italic":false,"underline":false}',
    });
    expect(mixed.size).toBe(0);
    expect(valuesFor(doc(), []).values).toMatchObject({
      name: "Form1",
      width: 480,
      resizable: true,
      titlebar: true,
      backColor: "",
    });
  });

  test("a multi-selection marks the keys that differ as MIXED", () => {
    const { values, mixed } = valuesFor(doc(), ["c_a", "c_c"]);
    expect([...mixed].sort()).toEqual(["left", "tabIndex", "text", "top"]);
    expect(values.enabled).toBe(true);
    expect(values.text).toBe("button1");
  });
});

describe("applyPropertyEdit", () => {
  test("props, geometry, name and form edits route to form-model ops", () => {
    let d = applyPropertyEdit(doc(), ["c_a"], "text", "Go");
    expect(controlById(d, "c_a")?.props.text).toBe("Go");
    d = applyPropertyEdit(d, ["c_a"], "left", "55.4");
    expect(controlById(d, "c_a")?.x).toBe(55);
    d = applyPropertyEdit(d, ["c_a"], "width", 5);
    expect(controlById(d, "c_a")?.width).toBe(20); // registry minimum
    d = applyPropertyEdit(d, ["c_a"], "name", "go1");
    expect(controlById(d, "c_a")?.name).toBe("go1");
    d = applyPropertyEdit(d, ["c_a"], "enabled", false);
    expect(controlById(d, "c_a")?.props.enabled).toBe(false);
    d = applyPropertyEdit(d, ["c_a"], "backColor", "#336699");
    expect(controlById(d, "c_a")?.props.backColor).toBe("#336699");
    d = applyPropertyEdit(d, ["c_a"], "backColor", "");
    expect(controlById(d, "c_a")?.props.backColor).toBeNull();
    // A theme colour is kept as its name and a pair as its text — never
    // resolved to the hex it paints today.
    d = applyPropertyEdit(d, ["c_a"], "backColor", "accent");
    expect(controlById(d, "c_a")?.props.backColor).toBe("accent");
    d = applyPropertyEdit(d, ["c_a"], "backColor", "#336699/#88AADD");
    expect(controlById(d, "c_a")?.props.backColor).toBe("#336699/#88aadd");
    expect(() => applyPropertyEdit(d, ["c_a"], "backColor", "red")).toThrow(PropertyEditError);
    d = applyPropertyEdit(d, ["c_a"], "tabIndex", 2);
    expect(controlById(d, "c_a")?.tabIndex).toBe(2);
    d = applyPropertyEdit(d, ["c_b"], "alignment", "center");
    expect(controlById(d, "c_b")?.props.alignment).toBe("center");
    d = applyPropertyEdit(d, [], "text", "Hello");
    expect(d.form.text).toBe("Hello");
    d = applyPropertyEdit(d, [], "width", "50");
    expect(d.form.width).toBe(100); // FORM_MIN
    d = applyPropertyEdit(d, [], "resizable", false);
    expect(d.form.resizable).toBe(false);
    d = applyPropertyEdit(d, [], "closable", false);
    expect(d.form.closable).toBe(false);
  });

  test("a multi-selection edit applies to every selected control", () => {
    const d = applyPropertyEdit(doc(), ["c_a", "c_c"], "text", "Same");
    expect(controlById(d, "c_a")?.props.text).toBe("Same");
    expect(controlById(d, "c_c")?.props.text).toBe("Same");
    expect(controlById(d, "c_b")?.props.text).toBe("label1");
  });

  test("bad names, colours, enum values and read-only rows throw the message to show", () => {
    expect(() => applyPropertyEdit(doc(), ["c_a"], "name", "Label")).toThrow(/lowercase letter/);
    expect(() => applyPropertyEdit(doc(), ["c_a"], "name", "label1")).toThrow(/already a control/);
    expect(() => applyPropertyEdit(doc(), ["c_a"], "backColor", "red")).toThrow(PropertyEditError);
    expect(() => applyPropertyEdit(doc(), ["c_b"], "alignment", "diagonal")).toThrow(/no option/);
    expect(applyPropertyEdit(doc(), [], "name", "Main").form.name).toBe("Main");
    expect(() => applyPropertyEdit(doc(), [], "name", "button1")).toThrow(/capital letter/);
    expect(() => applyPropertyEdit(doc(), [], "name", "TextBox")).toThrow(/already a name/);
    expect(() => applyPropertyEdit(doc(), ["c_a"], "name", "show")).toThrow(/every form/);
    expect(() => applyPropertyEdit(doc(), ["c_a"], "left", "abc")).toThrow(/must be a number/);
    // An unknown key is a no-op, never a throw.
    const d = doc();
    expect(applyPropertyEdit(d, ["c_a"], "nope", 1)).toBe(d);
  });

  test("a preview keeps a not-yet-finished number instead of clamping it", () => {
    // F3 folded FontSize into the Font row; MaxLength (min 0) is the
    // bounded number row a TextBox still has.
    const d = addControl(doc(), "textbox", { rect: { x: 0, y: 200 }, id: "c_t" }).doc;
    expect(() => applyPropertyEdit(d, ["c_t"], "maxLength", -1, "preview")).toThrow(
      PropertyEditError,
    );
    expect(
      controlById(applyPropertyEdit(d, ["c_t"], "maxLength", -1), "c_t")?.props.maxLength,
    ).toBe(0);
    expect(applyPropertyEdit(d, ["c_a"], "width", 8, "preview")).toBe(d);
    expect(controlById(applyPropertyEdit(d, ["c_a"], "width", 8), "c_a")?.width).toBe(20);
    expect(
      controlById(applyPropertyEdit(d, ["c_t"], "maxLength", 12, "preview"), "c_t")?.props
        .maxLength,
    ).toBe(12);
  });

  test("an unchanged edit keeps the document identity", () => {
    const d = doc();
    expect(applyPropertyEdit(d, ["c_a"], "text", "button1")).toBe(d);
    expect(applyPropertyEdit(d, [], "width", 480)).toBe(d);
  });
});

test("typeToEditKey prefers a text-shaped sticky key, then Caption, then the first text row", () => {
  const specs = specsFor(doc(), ["c_a"]);
  expect(typeToEditKey(specs, "toolTip")).toBe("toolTip");
  expect(typeToEditKey(specs, "enabled")).toBe("text");
  expect(typeToEditKey(specs, null)).toBe("text");
  expect(typeToEditKey(FORM_PROPS, null)).toBe("text");
  expect(typeToEditKey(FORM_PROPS, "name")).toBe("text");
  expect(typeToEditKey([], null)).toBeNull();
});

describe("F3 property kinds", () => {
  const withKinds = () => {
    let d = blankForm();
    d = addControl(d, "listbox", { rect: { x: 0, y: 0 }, id: "l" }).doc;
    d = addControl(d, "image", { rect: { x: 0, y: 100 }, id: "i" }).doc;
    d = addControl(d, "radio", { rect: { x: 200, y: 0 }, id: "r1" }).doc;
    d = addControl(d, "radio", { rect: { x: 200, y: 40 }, id: "r2" }).doc;
    d = addControl(d, "textbox", { rect: { x: 200, y: 100 }, id: "t" }).doc;
    return d;
  };

  test("the Font row edits five stored props as ONE document change", () => {
    const d = withKinds();
    const font = '{"family":"code","size":20,"bold":true,"italic":true,"underline":false}';
    const next = applyPropertyEdit(d, ["l", "t"], "font", font);
    for (const id of ["l", "t"])
      expect(controlById(next, id)!.props).toMatchObject({
        fontName: "code",
        fontSize: 20,
        fontBold: true,
        fontItalic: true,
        fontUnderline: false,
      });
    expect(valuesFor(next, ["l"]).values.font).toBe(font);
    // Two controls with different fonts show the row blank (MIXED).
    const mixed = applyPropertyEdit(next, ["l"], "font", '{"family":"","size":9}');
    expect(valuesFor(mixed, ["l", "t"]).mixed.has("font")).toBe(true);
  });

  test("list and path rows store their scalar text; the path is trimmed", () => {
    const d = withKinds();
    expect(controlById(applyPropertyEdit(d, ["l"], "items", "b\na"), "l")!.props.items).toBe(
      "b\na",
    );
    expect(
      controlById(applyPropertyEdit(d, ["i"], "picture", " /Home/cat.png "), "i")!.props.picture,
    ).toBe("/Home/cat.png");
    const specs = sectionsFor(specsFor(d, ["i"]), "alphabetic")[0]!.specs!;
    expect(specs.find((s) => s.key === "picture")?.kind).toBe("path");
    const fontRow = sectionsFor(specsFor(d, ["l"]), "alphabetic")[0]!.specs!.find(
      (s) => s.key === "font",
    );
    expect(fontRow?.kind === "font" && fontRow.families.length).toBeGreaterThan(3);
  });

  test("choosing one RadioButton clears the others; clearing leaves them", () => {
    let d = withKinds();
    d = applyPropertyEdit(d, ["r1"], "value", true);
    d = applyPropertyEdit(d, ["r2"], "value", true);
    expect(controlById(d, "r1")!.props.value).toBe(false);
    expect(controlById(d, "r2")!.props.value).toBe(true);
    d = applyPropertyEdit(d, ["r2"], "value", false);
    expect(controlById(d, "r1")!.props.value).toBe(false);
  });

  test("type-to-edit lands on a TextBox's Text, never its Name", () => {
    const d = withKinds();
    expect(typeToEditKey(specsFor(d, ["t"]), null)).toBe("text");
  });
});

describe("defaultsFor", () => {
  test("a fresh control's values are its defaults; placement and (Name) have none", () => {
    const d = doc();
    const defaults = defaultsFor(d, ["c_b"]);
    const { values } = valuesFor(d, ["c_b"]);
    expect(defaults.text).toBe(values.text);
    expect(defaults.width).toBe(values.width);
    expect(defaults.font).toBe(values.font);
    for (const key of ["name", "left", "top", "tabIndex"]) expect(key in defaults).toBe(false);
    const edited = applyPropertyEdit(d, ["c_b"], "text", "Input Data");
    expect(valuesFor(edited, ["c_b"]).values.text).not.toBe(defaultsFor(edited, ["c_b"]).text);
  });

  test("the form's defaults follow a blank form, with the caption tracking its name", () => {
    const defaults = defaultsFor(blankForm(), []);
    expect(defaults).toMatchObject({ text: "Form1", width: 480, height: 320, titlebar: true });
    expect(defaults.backColor).toBe("");
    expect("name" in defaults).toBe(false);
  });
});

describe("form start position (F7)", () => {
  test("StartUpPosition is Center or Remember position; there is no Left/Top", () => {
    let d = blankForm();
    expect(valuesFor(d, []).values.startPosition).toBe("center");
    const row = specsFor(d, []).find((s) => s.key === "startPosition");
    expect(row).toMatchObject({
      kind: "enum",
      options: [
        { value: "center", label: "Center" },
        { value: "remember", label: "Remember position" },
      ],
    });
    expect(specsFor(d, []).some((s) => s.key === "left" || s.key === "top")).toBe(false);
    d = applyPropertyEdit(d, [], "startPosition", "remember");
    expect(d.form.startPosition).toBe("remember");
    expect(() => applyPropertyEdit(d, [], "startPosition", "manual")).toThrow(/no option/);
  });

  test("window switches: none but Titlebar without one; Maximizable only when resizable", () => {
    const kind = (d: FormDoc, key: string) => specsFor(d, []).find((s) => s.key === key)?.kind;
    const d = blankForm();
    for (const key of ["resizable", "titlebar", "closable", "minimizable", "maximizable"])
      expect(kind(d, key)).toBe("boolean");
    const fixed = setFormProp(d, "resizable", false);
    expect(kind(fixed, "maximizable")).toBe("readonly");
    expect(kind(fixed, "minimizable")).toBe("boolean");
    const bare = setFormProp(d, "titlebar", false);
    for (const key of ["resizable", "closable", "minimizable", "maximizable"])
      expect(kind(bare, key)).toBe("readonly");
    expect(kind(bare, "titlebar")).toBe("boolean");
    expect(() => applyPropertyEdit(bare, [], "closable", false)).toThrow(/Titlebar/);
    expect(valuesFor(bare, []).values.closable).toBe("True");
  });

  test("enum labels are words, without VB's numbers", () => {
    const labels = [...specsFor(blankForm(), []), ...CONTROL_TYPES.flatMap((t) => t.props)].flatMap(
      (s) => (s.kind === "enum" ? s.options.map((o) => o.label) : []),
    );
    expect(labels.length).toBeGreaterThan(10);
    for (const label of labels) expect(label).not.toMatch(/^\d+ - /);
  });

  test("a rename is refused when another form or module uses the name", () => {
    const d = blankForm();
    const elsewhere = new Map([["Form2", "the form Form2"]]);
    expect(() => applyPropertyEdit(d, [], "name", "Form2", "commit", undefined, elsewhere)).toThrow(
      /already the form Form2 in this project/,
    );
  });
});

describe("Events rows (F11)", () => {
  function form(): FormDoc {
    let d = blankForm();
    d = addControl(d, "button", { rect: { x: 0, y: 0 }, id: "b1" }).doc;
    d = addControl(d, "label", { rect: { x: 0, y: 40 }, id: "l1" }).doc;
    return setCode(
      d,
      "class Form1 is Form {\n  digitClick(e) {\n  }\n  button1_Click() {\n  }\n}\n",
    );
  }

  test("one row per shared event, offering the form's methods and New handler…", () => {
    const events = sectionsFor(specsFor(form(), ["b1", "l1"]))[1]!;
    expect(events.label).toBe("Events");
    // A Button and a Label share Click, DblClick …; a Button's first event leads.
    expect(events.specs![0]).toMatchObject({ key: "on:Click", label: "Click", kind: "enum" });
    const options = (events.specs![0] as { options: { value: string; label: string }[] }).options;
    expect(options.map((o) => o.label)).toEqual([
      "(default)",
      "button1_Click",
      "digitClick",
      "New handler…",
    ]);
  });

  test("picking a method hands every selected control's event to it; blank is the default", () => {
    const d = form();
    const next = applyPropertyEdit(d, ["b1", "l1"], "on:Click", "digitClick");
    expect(next.controls.map((c) => c.handlers)).toEqual([
      { Click: "digitClick" },
      { Click: "digitClick" },
    ]);
    expect(valuesFor(next, ["b1", "l1"]).values["on:Click"]).toBe("digitClick");
    const back = applyPropertyEdit(next, ["l1"], "on:Click", "");
    expect(back.controls[1]!.handlers).toBeUndefined();
    expect(valuesFor(back, ["b1", "l1"]).mixed.has("on:Click")).toBe(true);
    expect(() => applyPropertyEdit(d, ["b1"], "on:Click", NEW_HANDLER)).toThrow("Name the new");
    // The default reads blank, so a picked handler shows bold.
    expect(defaultsFor(next, ["b1"])["on:Click"]).toBe("");
  });

  test("Group is an ordinary text row", () => {
    const next = applyPropertyEdit(form(), ["b1", "l1"], "group", "digits");
    expect(next.controls.map((c) => c.props.group)).toEqual(["digits", "digits"]);
  });
});

describe("sizing and alignment rows", () => {
  test("Width and Height carry their mode; the mode rows fold into them", () => {
    const [flat] = sectionsFor(specsFor(doc(), ["c_b"]));
    const keys = flat!.specs!.map((s) => s.key);
    expect(keys).not.toContain("widthSizing");
    expect(keys).not.toContain("heightSizing");
    expect(flat!.specs!.find((s) => s.key === "width")).toMatchObject({
      kind: "size",
      modeKey: "widthSizing",
      fixedMode: "fixed",
    });
    expect(flat!.specs!.find((s) => s.key === "alignment")).toMatchObject({ kind: "segmented" });
    expect(flat!.specs!.find((s) => s.key === "verticalAlignment")).toMatchObject({
      kind: "segmented",
      options: [
        { value: "top", icon: "text-align-top" },
        { value: "middle", icon: "text-align-middle" },
        { value: "bottom", icon: "text-align-bottom" },
      ],
    });
  });

  test("a Hug or Fill axis shows its laid-out size; back to Fixed keeps it", () => {
    let d = applyPropertyEdit(doc(), ["c_b"], "widthSizing", "hug");
    expect(controlById(d, "c_b")!.props.widthSizing).toBe("hug");
    const laidOut = (id: string) => (id === "c_b" ? { width: 57, height: 20 } : null);
    expect(valuesFor(d, ["c_b"], laidOut).values).toMatchObject({ width: 57, widthSizing: "hug" });
    d = applyPropertyEdit(
      d,
      ["c_b"],
      "widthSizing",
      "fixed",
      "commit",
      undefined,
      undefined,
      laidOut,
    );
    expect(controlById(d, "c_b")).toMatchObject({ width: 57, props: { widthSizing: "fixed" } });
  });

  test("a placed control's Anchor offers pins only", () => {
    const anchor = specsFor(doc(), ["c_b"]).find((s) => s.key === "anchor");
    expect(anchor?.kind).toBe("enum");
    if (anchor?.kind === "enum")
      expect(anchor.options.some((o) => o.value.includes("left right"))).toBe(false);
  });
});
