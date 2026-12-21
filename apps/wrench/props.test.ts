import { itemAt } from "../../sdk/std/array.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { BUILTIN_CONTROLS } from "../../sdk/wren/runtime/controls/registry.ts";
import {
  addControl,
  blankForm,
  controlById,
  setCode,
  setFormProp,
  setBind,
  setProp,
  setMobileOverride,
  setStateLook,
  setStateValue,
  stateLooksOf,
  removeMobileOverride,
  withMobileOverrides,
  serializeForm,
  parseFormRecord,
  type WindowDoc,
} from "../../sdk/wren/runtime/form-model.ts";
import { addUserControl, blankProject } from "../../sdk/wren/runtime/project-model.ts";
import { projectControls } from "../../sdk/wren/runtime/controls/project-controls.ts";
import { readYaml } from "../../sdk/wren/runtime/project-yaml.ts";
import { controlTypes } from "../../sdk/wren/runtime/controls/registry.ts";
import {
  FORM_PROPS,
  NEW_HANDLER,
  PropertyEditError,
  applyPropertyEdit,
  applyTrayEdit,
  defaultsFor,
  sectionsFor,
  sectionsSignature,
  specsFor,
  unsetDerivedValues,
  typeToEditKey,
  traySpecsFor,
  valuesFor,
  mobileKeysFor,
  sharedStates,
  statePropertyKey,
  parseStatePropertyKey,
} from "./props.ts";

test("a mobile property sits below its base row, persists, and affects only mobile", () => {
  const initial = doc();
  const withText = setMobileOverride(initial, "c_a", "text", "Phone");
  const withWidth = setMobileOverride(withText, null, "width", 390);
  const keys = mobileKeysFor(withWidth, ["c_a"]);
  const rows = requiredFixtureValue(
    sectionsFor(specsFor(BUILTIN_CONTROLS, withWidth, ["c_a"]), keys)[0].specs,
    'a mobile property sits below its base row, persists, and affects only mobile requires sectionsFor(specsFor(BUILTIN_CONTROLS, withWidth, ["c_a"]), keys)[0].specs',
  );
  const textAt = rows.findIndex((row) => row.key === "text");
  expect(rows[textAt + 1]).toMatchObject({
    key: "mobile:text",
    label: "Mobile",
    ariaLabel: "Mobile Text",
    indent: true,
  });
  expect(valuesFor(BUILTIN_CONTROLS, withWidth, ["c_a"]).values["mobile:text"]).toBe("Phone");
  expect(
    requiredFixtureValue(
      controlById(withWidth, "c_a"),
      'a mobile property sits below its base row, persists, and affects only mobile requires controlById(withWidth, "c_a")',
    ).props.text,
  ).not.toBe("Phone");
  expect(withMobileOverrides(withWidth).controls[0].props.text).toBe("Phone");
  expect(withMobileOverrides(withWidth).form.width).toBe(390);

  const reopened = parseFormRecord(readYaml(serializeForm(withWidth)) as Record<string, unknown>);
  expect(reopened).toEqual(withWidth);
  expect(removeMobileOverride(reopened, "c_a", "text").controls[0].mobile).toBeUndefined();
  expect(() => parseFormRecord({ window: { mobile: { name: "PhoneForm" } } })).toThrow(
    /cannot be overridden/,
  );
});

test("mobile edits use the base row's validation and keep desktop values", () => {
  const initial = setMobileOverride(doc(), "c_a", "width", 100);
  const edited = applyPropertyEdit(BUILTIN_CONTROLS, initial, ["c_a"], "mobile:width", 160);
  expect(
    requiredFixtureValue(
      controlById(edited, "c_a"),
      'mobile edits use the base row\'s validation and keep desktop values requires controlById(edited, "c_a")',
    ).width,
  ).toBe(
    requiredFixtureValue(
      controlById(initial, "c_a"),
      'mobile edits use the base row\'s validation and keep desktop values requires controlById(initial, "c_a")',
    ).width,
  );
  expect(
    requiredFixtureValue(
      controlById(edited, "c_a"),
      'mobile edits use the base row\'s validation and keep desktop values requires controlById(edited, "c_a")',
    ).mobile?.width,
  ).toBe(160);
  expect(withMobileOverrides(edited).controls[0].width).toBe(160);
  expect(() =>
    applyPropertyEdit(BUILTIN_CONTROLS, initial, ["c_a"], "mobile:width", "oops"),
  ).toThrow(PropertyEditError);
});

test("mobile font rows show editor values but store a runnable Font", () => {
  const initial = doc();
  const baseFont = requiredFixtureValue(
    controlById(initial, "c_a"),
    'mobile font rows show editor values but store a runnable Font requires controlById(initial, "c_a")',
  ).props.font;
  const withFont = setMobileOverride(initial, "c_a", "font", baseFont ?? null);
  const editorValue = valuesFor(BUILTIN_CONTROLS, withFont, ["c_a"]).values["mobile:font"];
  const changed = applyPropertyEdit(
    BUILTIN_CONTROLS,
    withFont,
    ["c_a"],
    "mobile:font",
    String(editorValue).replace('"size":14', '"size":20'),
  );
  expect(
    requiredFixtureValue(
      controlById(changed, "c_a"),
      'mobile font rows show editor values but store a runnable Font requires controlById(changed, "c_a")',
    ).props.font,
  ).toBe(baseFont);
  expect(
    requiredFixtureValue(
      controlById(changed, "c_a"),
      'mobile font rows show editor values but store a runnable Font requires controlById(changed, "c_a")',
    ).mobile?.font,
  ).toEqual<unknown>(expect.stringContaining("20px"));
  expect(withMobileOverrides(changed).controls[0].props.font).toBe(
    requiredFixtureValue(
      controlById(changed, "c_a"),
      'mobile font rows show editor values but store a runnable Font requires controlById(changed, "c_a")',
    ).mobile?.font,
  );
});

test("binding a property removes its inactive mobile override", () => {
  const initial = setMobileOverride(doc(), "c_a", "text", "Phone");
  const bound = setBind(initial, "c_a", "text", { formula: '"Live"' });
  expect(
    requiredFixtureValue(
      controlById(bound, "c_a"),
      'binding a property removes its inactive mobile override requires controlById(bound, "c_a")',
    ).mobile,
  ).toBeUndefined();
});

test("a flowing Box can switch direction and gap on mobile", () => {
  const box = addControl(blankForm(), "Box", { id: "c_box", rect: { x: 0, y: 0 } }).doc;
  const desktop = setProp(setProp(box, "c_box", "flow", "row"), "c_box", "gap", 8);
  const mobile = setMobileOverride(
    setMobileOverride(desktop, "c_box", "flow", "column"),
    "c_box",
    "gap",
    16,
  );
  expect(
    requiredFixtureValue(
      controlById(desktop, "c_box"),
      'a flowing Box can switch direction and gap on mobile requires controlById(desktop, "c_box")',
    ).props,
  ).toMatchObject({ flow: "row", gap: 8 });
  expect(
    requiredFixtureValue(
      controlById(withMobileOverrides(mobile), "c_box"),
      'a flowing Box can switch direction and gap on mobile requires controlById(withMobileOverrides(mobile), "c_box")',
    ).props,
  ).toMatchObject({
    flow: "column",
    gap: 16,
  });
});

test("mobile radio selection clears its peer only in mobile mode", () => {
  let form = addControl(blankForm(), "Radio", { id: "r1", rect: { x: 0, y: 0 } }).doc;
  form = addControl(form, "Radio", { id: "r2", rect: { x: 0, y: 40 } }).doc;
  form = applyPropertyEdit(BUILTIN_CONTROLS, form, ["r1"], "checked", true);
  form = setMobileOverride(form, "r2", "checked", false);
  const edited = applyPropertyEdit(BUILTIN_CONTROLS, form, ["r2"], "mobile:checked", true);
  expect(
    requiredFixtureValue(
      controlById(edited, "r1"),
      'mobile radio selection clears its peer only in mobile mode requires controlById(edited, "r1")',
    ).props.checked,
  ).toBe(true);
  expect(
    requiredFixtureValue(
      controlById(edited, "r2"),
      'mobile radio selection clears its peer only in mobile mode requires controlById(edited, "r2")',
    ).props.checked,
  ).toBe(false);
  expect(
    requiredFixtureValue(
      controlById(withMobileOverrides(edited), "r1"),
      'mobile radio selection clears its peer only in mobile mode requires controlById(withMobileOverrides(edited), "r1")',
    ).props.checked,
  ).toBe(false);
  expect(
    requiredFixtureValue(
      controlById(withMobileOverrides(edited), "r2"),
      'mobile radio selection clears its peer only in mobile mode requires controlById(withMobileOverrides(edited), "r2")',
    ).props.checked,
  ).toBe(true);
});

test("Store Of offers the project's Records and accepts a selected Record", () => {
  const form = blankForm();
  const item = { id: "t_store", kind: "Store", name: "items", of: "", props: {} };
  const spec = traySpecsFor(form, item, ["Todo", "Contact"]).find((row) => row.key === "of");
  expect(spec?.kind).toBe("enum");
  expect(spec?.options).toEqual([
    { value: "", label: "(Choose Record)" },
    { value: "Todo", label: "Todo" },
    { value: "Contact", label: "Contact" },
  ]);
  const doc = { ...form, tray: [item] };
  expect(applyTrayEdit(doc, item, "of", "Todo", "commit", ["Todo", "Contact"]).tray?.[0]?.of).toBe(
    "Todo",
  );
});

function doc(): WindowDoc {
  const a = addControl(blankForm(), "Button", { rect: { x: 40, y: 60 }, id: "c_a" });
  const b = addControl(a.doc, "Text", { rect: { x: 200, y: 100 }, id: "c_b" });
  const c = addControl(b.doc, "Button", { rect: { x: 10, y: 10 }, id: "c_c" });
  return c.doc;
}

describe("specsFor / sections", () => {
  test("nothing selected → the form's rows; one control → its type's rows", () => {
    // The form's properties, then its own events' rows.
    const form = specsFor(BUILTIN_CONTROLS, doc(), []);
    expect(form.slice(0, FORM_PROPS.length).map((s) => s.key)).toEqual(
      FORM_PROPS.map((s) => s.key),
    );
    expect(form.slice(FORM_PROPS.length).map((p) => p.key)).toContain("on:Load");
    const keys = specsFor(BUILTIN_CONTROLS, doc(), ["c_a"]).map((p) => p.key);
    expect(keys).toContain("name");
    expect(keys).toContain("text");
    expect(keys).toContain("background");
    expect(keys).not.toContain("textAlign");
    expect(specsFor(BUILTIN_CONTROLS, doc(), ["c_b"]).map((p) => p.key)).toContain("textAlign");
  });

  test("a child of a grid Box has a Column Span row; a column Box's child does not", () => {
    let d = addControl(blankForm(), "Box", { rect: { x: 0, y: 0 }, id: "c_box" }).doc;
    d = addControl(d, "Button", { rect: { x: 0, y: 0 }, id: "c_kid", parent: "c_box" }).doc;
    d = setProp(d, "c_box", "flow", "column");
    const column = specsFor(BUILTIN_CONTROLS, d, ["c_kid"]);
    expect(column.map((p) => p.key)).not.toContain("colSpan");
    const signature = sectionsSignature(d, ["c_kid"]);
    d = setProp(d, "c_box", "flow", "grid");
    const grid = specsFor(BUILTIN_CONTROLS, d, ["c_kid"]);
    expect(grid.find((p) => p.key === "colSpan")).toMatchObject({
      label: "Column Span",
      kind: "number",
      min: 1,
    });
    expect(valuesFor(BUILTIN_CONTROLS, d, ["c_kid"]).values.colSpan).toBe(1);
    // A parent switching to or from grid rebuilds the rows.
    expect(sectionsSignature(d, ["c_kid"])).not.toBe(signature);
    // A placed control never has it, and a whole number is all it takes.
    expect(specsFor(BUILTIN_CONTROLS, doc(), ["c_a"]).map((p) => p.key)).not.toContain("colSpan");
    const edited = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_kid"], "colSpan", 2.4);
    expect(
      requiredFixtureValue(
        controlById(edited, "c_kid"),
        'a child of a grid Box has a Column Span row; a column Box\'s child does not requires controlById(edited, "c_kid")',
      ).props.colSpan,
    ).toBe(2);
    expect(
      requiredFixtureValue(
        controlById(applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_kid"], "colSpan", 0), "c_kid"),
        'a child of a grid Box has a Column Span row; a column Box\'s child does not requires controlById(applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_kid"], "colSpan", 0), "c_kid")',
      ).props.colSpan,
    ).toBe(1);
  });

  test("a multi-selection intersects by key and drops (Name)", () => {
    const keys = specsFor(BUILTIN_CONTROLS, doc(), ["c_a", "c_b"]).map((p) => p.key);
    expect(keys).not.toContain("name");
    expect(keys).not.toContain("textAlign");
    expect(keys).toContain("text");
    expect(keys).toContain("enabled");
  });

  test("signature changes only with types and form-vs-control", () => {
    const d = doc();
    expect(sectionsSignature(d, ["c_a"])).toBe(sectionsSignature(d, ["c_c"]));
    expect(sectionsSignature(d, ["c_a"])).not.toBe(sectionsSignature(d, ["c_a", "c_c"]));
    expect(sectionsSignature(d, ["c_a", "c_b"])).toBe(sectionsSignature(d, ["c_b", "c_a"]));
    expect(sectionsSignature(d, [])).toBe("window|true|true||button1,text1,button2");
    // The form's window switches decide its read-only rows.
    expect(sectionsSignature(setFormProp(d, "resizable", false), [])).toBe(
      "window|true|false||button1,text1,button2",
    );
  });

  test("one flush alphabetical list with (Name) pinned first, then the Events", () => {
    const specs = specsFor(BUILTIN_CONTROLS, doc(), ["c_b"]);
    const sections = sectionsFor(specs);
    // The properties, then an Events category (F11).
    expect(sections.map((s) => s.label)).toEqual([undefined, "Events"]);
    const flat = itemAt(sections, 0);
    expect(flat?.label).toBeUndefined();
    expect(itemAt(flat?.specs ?? [], 0)?.label).toBe("(Name)");
    const labels = requiredFixtureValue(
      flat?.specs,
      "one flush alphabetical list with (Name) pinned first, then the Events requires flat.specs",
    )
      .slice(1)
      .map((s) => s.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    const color = flat?.specs?.find((s) => s.key === "background");
    expect(color).toMatchObject({ kind: "color", unset: "Theme" });
    expect(color?.description).toMatch(/theme/i);
    expect(itemAt(itemAt(sectionsFor(FORM_PROPS), 0)?.specs ?? [], 0)?.label).toBe("(Name)");
  });

  test("icon-name rows use the shared icon picker choices", () => {
    const button = sectionsFor(specsFor(BUILTIN_CONTROLS, doc(), ["c_a"]))[0]?.specs?.find(
      (spec) => spec.key === "iconName",
    );
    expect(button).toMatchObject({ kind: "icon" });
    expect(button?.kind === "icon" && button.icons).toContain("star");
  });
});

describe("valuesFor", () => {
  test("reads spec fields and props, null colours as blank", () => {
    const { values, mixed } = valuesFor(BUILTIN_CONTROLS, doc(), ["c_a"]);
    expect(values).toMatchObject({
      name: "button1",
      left: 40,
      top: 60,
      width: 100,
      height: 30,
      text: "button1",
      enabled: true,
      background: "",
      font: '{"family":"","size":14,"bold":false,"italic":false,"underline":false}',
    });
    expect(mixed.length).toBe(0);
    expect(valuesFor(BUILTIN_CONTROLS, doc(), []).values).toMatchObject({
      name: "Window1",
      width: 480,
      resizable: true,
      titlebar: true,
      backColor: "",
    });
  });

  test("a multi-selection marks the keys that differ as MIXED", () => {
    const { values, mixed } = valuesFor(BUILTIN_CONTROLS, doc(), ["c_a", "c_c"]);
    expect([...mixed].sort()).toEqual(["left", "tabIndex", "text", "top"]);
    expect(values.enabled).toBe(true);
    expect(values.text).toBe("button1");
  });
});

describe("applyPropertyEdit", () => {
  test("props, geometry, name and form edits route to form-model ops", () => {
    let d = applyPropertyEdit(BUILTIN_CONTROLS, doc(), ["c_a"], "text", "Go");
    expect(controlById(d, "c_a")?.props.text).toBe("Go");
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "left", "55.4");
    expect(controlById(d, "c_a")?.x).toBe(55);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "width", 5);
    expect(controlById(d, "c_a")?.width).toBe(20); // registry minimum
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "name", "go1");
    expect(controlById(d, "c_a")?.name).toBe("go1");
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "enabled", false);
    expect(controlById(d, "c_a")?.props.enabled).toBe(false);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "background", "#336699");
    expect(controlById(d, "c_a")?.props.background).toBe("#336699");
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "background", "");
    expect(controlById(d, "c_a")?.props.background).toBeNull();
    // A theme colour is kept as its name and a pair as its text — never
    // resolved to the hex it paints today.
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "background", "accent");
    expect(controlById(d, "c_a")?.props.background).toBe("accent");
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "background", "#336699/#88AADD");
    expect(controlById(d, "c_a")?.props.background).toBe("#336699/#88aadd");
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "background", "red")).toThrow(
      PropertyEditError,
    );
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "tabIndex", 2);
    expect(controlById(d, "c_a")?.tabIndex).toBe(2);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_b"], "textAlign", "center");
    expect(controlById(d, "c_b")?.props.textAlign).toBe("center");
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, [], "text", "Hello");
    expect(d.form.text).toBe("Hello");
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, [], "width", "50");
    expect(d.form.width).toBe(100); // FORM_MIN
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, [], "resizable", false);
    expect(d.form.resizable).toBe(false);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, [], "closable", false);
    expect(d.form.closable).toBe(false);
  });

  test("a multi-selection edit applies to every selected control", () => {
    const d = applyPropertyEdit(BUILTIN_CONTROLS, doc(), ["c_a", "c_c"], "text", "Same");
    expect(controlById(d, "c_a")?.props.text).toBe("Same");
    expect(controlById(d, "c_c")?.props.text).toBe("Same");
    expect(controlById(d, "c_b")?.props.text).toBe("text1");
  });

  test("bad names, colours, enum values and read-only rows throw the message to show", () => {
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, doc(), ["c_a"], "name", "Text")).toThrow(
      /lowercase letter/,
    );
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, doc(), ["c_a"], "name", "text1")).toThrow(
      /already a control/,
    );
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, doc(), ["c_a"], "background", "red")).toThrow(
      PropertyEditError,
    );
    expect(() =>
      applyPropertyEdit(BUILTIN_CONTROLS, doc(), ["c_b"], "textAlign", "diagonal"),
    ).toThrow(/no option/);
    expect(applyPropertyEdit(BUILTIN_CONTROLS, doc(), [], "name", "Main").form.name).toBe("Main");
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, doc(), [], "name", "button1")).toThrow(
      /capital letter/,
    );
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, doc(), [], "name", "Input")).toThrow(
      /already a name/,
    );
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, doc(), ["c_a"], "name", "show")).toThrow(
      /every form/,
    );
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, doc(), ["c_a"], "left", "abc")).toThrow(
      /must be a number/,
    );
    // An unknown key is a no-op, never a throw.
    const d = doc();
    expect(applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "nope", 1)).toBe(d);
  });

  test("a preview keeps a not-yet-finished number instead of clamping it", () => {
    // A Progress's Value is a bounded number row (min/max).
    const d = addControl(doc(), "Progress", { rect: { x: 0, y: 200 }, id: "c_t" }).doc;
    expect(applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "width", 8, "preview")).toBe(d);
    expect(
      controlById(applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "width", 8), "c_a")?.width,
    ).toBe(20);
    expect(
      controlById(applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_t"], "max", 12, "preview"), "c_t")
        ?.props.max,
    ).toBe(12);
  });

  test("an unchanged edit keeps the document identity", () => {
    const d = doc();
    expect(applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "text", "button1")).toBe(d);
    expect(applyPropertyEdit(BUILTIN_CONTROLS, d, [], "width", 480)).toBe(d);
  });
});

test("typeToEditKey prefers a text-shaped sticky key, then Caption, then the first text row", () => {
  const specs = specsFor(BUILTIN_CONTROLS, doc(), ["c_a"]);
  expect(typeToEditKey(specs, "tooltip")).toBe("tooltip");
  expect(typeToEditKey(specs, "enabled")).toBe("text");
  expect(typeToEditKey(specs, null)).toBe("text");
  expect(typeToEditKey(FORM_PROPS, null)).toBe("text");
  expect(typeToEditKey(FORM_PROPS, "name")).toBe("text");
  expect(typeToEditKey([], null)).toBeNull();
});

describe("F3 property kinds", () => {
  const withKinds = () => {
    let d = blankForm();
    d = addControl(d, "ListView", { rect: { x: 0, y: 0 }, id: "l" }).doc;
    d = addControl(d, "Image", { rect: { x: 0, y: 100 }, id: "i" }).doc;
    d = addControl(d, "Radio", { rect: { x: 200, y: 0 }, id: "r1" }).doc;
    d = addControl(d, "Radio", { rect: { x: 200, y: 40 }, id: "r2" }).doc;
    d = addControl(d, "Input", { rect: { x: 200, y: 100 }, id: "t" }).doc;
    d = addControl(d, "Segmented", { rect: { x: 200, y: 160 }, id: "s" }).doc;
    return d;
  };

  test("the Font row edits one stored Font as ONE document change", () => {
    const d = withKinds();
    const font = '{"family":"code","size":20,"bold":true,"italic":true,"underline":false}';
    const next = applyPropertyEdit(BUILTIN_CONTROLS, d, ["l", "t"], "font", font);
    for (const id of ["l", "t"])
      expect(
        requiredFixtureValue(
          controlById(next, id),
          "the Font row edits one stored Font as ONE document change requires controlById(next, id)",
        ).props.font,
      ).toBe("code 20px bold italic");
    expect(valuesFor(BUILTIN_CONTROLS, next, ["l"]).values.font).toBe(font);
    // Two controls with different fonts show the row blank (MIXED).
    const mixed = applyPropertyEdit(
      BUILTIN_CONTROLS,
      next,
      ["l"],
      "font",
      '{"family":"","size":9}',
    );
    expect(valuesFor(BUILTIN_CONTROLS, mixed, ["l", "t"]).mixed.includes("font")).toBe(true);
  });

  test("list and path rows store their scalar text; the path is trimmed", () => {
    const d = withKinds();
    expect(
      requiredFixtureValue(
        controlById(applyPropertyEdit(BUILTIN_CONTROLS, d, ["s"], "segmentLabels", "b\na"), "s"),
        'props.test.ts:507: expected controlById(applyPropertyEdit(BUILTIN_CONTROLS, d, ["s"], "segmentLabels", "b\\na"), "s")',
      ).props.segmentLabels,
    ).toBe("b\na");
    expect(
      requiredFixtureValue(
        controlById(applyPropertyEdit(BUILTIN_CONTROLS, d, ["i"], "file", " /Home/cat.png "), "i"),
        'list and path rows store their scalar text; the path is trimmed requires controlById(applyPropertyEdit(BUILTIN_CONTROLS, d, ["i"], "file", " /Home/cat.png "), "i")',
      ).props.file,
    ).toBe("/Home/cat.png");
    const specs = requiredFixtureValue(
      sectionsFor(specsFor(BUILTIN_CONTROLS, d, ["i"]))[0].specs,
      'list and path rows store their scalar text; the path is trimmed requires sectionsFor(specsFor(BUILTIN_CONTROLS, d, ["i"]))[0].specs',
    );
    expect(specs.find((s) => s.key === "file")?.kind).toBe("path");
    const fontRow = requiredFixtureValue(
      sectionsFor(specsFor(BUILTIN_CONTROLS, d, ["l"]))[0].specs,
      'list and path rows store their scalar text; the path is trimmed requires sectionsFor(specsFor(BUILTIN_CONTROLS, d, ["l"]))[0].specs',
    ).find((s) => s.key === "font");
    expect(fontRow?.kind === "font" && fontRow.families.length).toBeGreaterThan(3);
  });

  test("choosing one RadioButton clears the others; clearing leaves them", () => {
    let d = withKinds();
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["r1"], "checked", true);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["r2"], "checked", true);
    expect(
      requiredFixtureValue(
        controlById(d, "r1"),
        'choosing one RadioButton clears the others; clearing leaves them requires controlById(d, "r1")',
      ).props.checked,
    ).toBe(false);
    expect(
      requiredFixtureValue(
        controlById(d, "r2"),
        'choosing one RadioButton clears the others; clearing leaves them requires controlById(d, "r2")',
      ).props.checked,
    ).toBe(true);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["r2"], "checked", false);
    expect(
      requiredFixtureValue(
        controlById(d, "r1"),
        'choosing one RadioButton clears the others; clearing leaves them requires controlById(d, "r1")',
      ).props.checked,
    ).toBe(false);
  });

  test("type-to-edit lands on an Input's Value, never its Name", () => {
    const d = withKinds();
    expect(typeToEditKey(specsFor(BUILTIN_CONTROLS, d, ["t"]), null)).toBe("value");
  });
});

describe("defaultsFor", () => {
  test("a fresh control's values are its defaults; placement and (Name) have none", () => {
    const d = doc();
    const defaults = defaultsFor(BUILTIN_CONTROLS, d, ["c_b"]);
    const { values } = valuesFor(BUILTIN_CONTROLS, d, ["c_b"]);
    expect(defaults.text).toBe(values.text);
    expect(defaults.width).toBe(values.width);
    expect(defaults.font).toBe(values.font);
    for (const key of ["name", "left", "top", "tabIndex"]) expect(key in defaults).toBe(false);
    const edited = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_b"], "text", "Input Data");
    expect(valuesFor(BUILTIN_CONTROLS, edited, ["c_b"]).values.text).not.toBe(
      defaultsFor(BUILTIN_CONTROLS, edited, ["c_b"]).text,
    );
  });

  test("the form's defaults follow a blank form, with the caption tracking its name", () => {
    const defaults = defaultsFor(BUILTIN_CONTROLS, blankForm(), []);
    expect(defaults).toMatchObject({ text: "Window1", width: 480, height: 320, titlebar: true });
    expect(defaults.backColor).toBe("");
    expect("name" in defaults).toBe(false);
  });
});

describe("a derived row's default follows the control's other rows", () => {
  function toolButton(props: Record<string, string | number | boolean | null> = {}): WindowDoc {
    let d = addControl(blankForm(), "Button", { rect: { x: 0, y: 0 }, id: "t1" }).doc;
    for (const [key, value] of Object.entries({ look: "tool", iconName: "play", ...props }))
      d = setProp(d, "t1", key, value);
    return d;
  }

  test("a tool Button with a glyph shows padding 0, and a stored 0 is not bold", () => {
    const d = toolButton();
    expect(valuesFor(BUILTIN_CONTROLS, d, ["t1"]).values.padding).toBe("0");
    expect(defaultsFor(BUILTIN_CONTROLS, d, ["t1"]).padding).toBe("0");
    const zero = toolButton({ padding: "0" });
    expect(valuesFor(BUILTIN_CONTROLS, zero, ["t1"]).values.padding).toBe(
      defaultsFor(BUILTIN_CONTROLS, zero, ["t1"]).padding,
    );
    // A standard Button's default is the face's 3 / 16, and 0 is bold there.
    const standard = setProp(doc(), "c_a", "padding", "0");
    expect(defaultsFor(BUILTIN_CONTROLS, standard, ["c_a"])).toMatchObject({ padding: "3 16" });
    expect(valuesFor(BUILTIN_CONTROLS, standard, ["c_a"]).values.padding).toBe("0");
  });

  test("12 on a tool Button with a glyph differs from its default (bold)", () => {
    const d = toolButton({ padding: "0 12" });
    expect(valuesFor(BUILTIN_CONTROLS, d, ["t1"]).values.padding).toBe("0 12");
    expect(defaultsFor(BUILTIN_CONTROLS, d, ["t1"]).padding).toBe("0");
  });

  test("an insets row keeps its shortest text and refuses text that is no insets", () => {
    const d = applyPropertyEdit(BUILTIN_CONTROLS, toolButton(), ["t1"], "padding", "4 8 4 8");
    expect(controlById(d, "t1")?.props.padding).toBe("4 8");
    expect(() =>
      applyPropertyEdit(BUILTIN_CONTROLS, toolButton(), ["t1"], "padding", "wide"),
    ).toThrow("is not one to four numbers");
  });

  test("an icon Button's Accessible Name defaults to its caption, and an explicit one is bold", () => {
    let d = toolButton({ look: "icon", iconName: "close", text: "Save" });
    expect(valuesFor(BUILTIN_CONTROLS, d, ["t1"]).values.ariaLabel).toBe("Save");
    expect(defaultsFor(BUILTIN_CONTROLS, d, ["t1"]).ariaLabel).toBe("Save");
    d = setProp(d, "t1", "ariaLabel", "Divide");
    expect(valuesFor(BUILTIN_CONTROLS, d, ["t1"]).values.ariaLabel).toBe("Divide");
    expect(defaultsFor(BUILTIN_CONTROLS, d, ["t1"]).ariaLabel).toBe("Save");
  });

  test("clearing a derived row, or typing its default, stores nothing and is not bold", () => {
    const named = toolButton({
      look: "icon",
      iconName: "close",
      text: "Save",
      ariaLabel: "Divide",
    });
    const cleared = applyPropertyEdit(BUILTIN_CONTROLS, named, ["t1"], "ariaLabel", "");
    expect(
      "ariaLabel" in
        requiredFixtureValue(
          controlById(cleared, "t1"),
          'clearing a derived row, or typing its default, stores nothing and is not bold requires controlById(cleared, "t1")',
        ).props,
    ).toBe(false);
    expect(valuesFor(BUILTIN_CONTROLS, cleared, ["t1"]).values.ariaLabel).toBe("Save");
    expect(defaultsFor(BUILTIN_CONTROLS, cleared, ["t1"]).ariaLabel).toBe("Save");
    const typed = applyPropertyEdit(BUILTIN_CONTROLS, named, ["t1"], "ariaLabel", "Save");
    expect(
      "ariaLabel" in
        requiredFixtureValue(
          controlById(typed, "t1"),
          'clearing a derived row, or typing its default, stores nothing and is not bold requires controlById(typed, "t1")',
        ).props,
    ).toBe(false);
    // A value that differs from the default is still stored, an explicit 12 included.
    const wide = applyPropertyEdit(BUILTIN_CONTROLS, toolButton(), ["t1"], "padding", "0 12");
    expect(
      requiredFixtureValue(
        controlById(wide, "t1"),
        'clearing a derived row, or typing its default, stores nothing and is not bold requires controlById(wide, "t1")',
      ).props.padding,
    ).toBe("0 12");
    const back = applyPropertyEdit(BUILTIN_CONTROLS, wide, ["t1"], "padding", "0");
    expect(
      "padding" in
        requiredFixtureValue(
          controlById(back, "t1"),
          'clearing a derived row, or typing its default, stores nothing and is not bold requires controlById(back, "t1")',
        ).props,
    ).toBe(false);
    // The live widget is told: an unset text row is empty, a number reads the default.
    expect(
      unsetDerivedValues(
        BUILTIN_CONTROLS,
        requiredFixtureValue(
          controlById(cleared, "t1"),
          'clearing a derived row, or typing its default, stores nothing and is not bold requires controlById(cleared, "t1")',
        ),
        new Set(["ariaLabel"]),
      ),
    ).toEqual({ ariaLabel: "" });
    expect(
      unsetDerivedValues(
        BUILTIN_CONTROLS,
        requiredFixtureValue(
          controlById(back, "t1"),
          'clearing a derived row, or typing its default, stores nothing and is not bold requires controlById(back, "t1")',
        ),
        new Set(["padding", "look"]),
      ),
    ).toEqual({ padding: "0" });
    expect(
      unsetDerivedValues(
        BUILTIN_CONTROLS,
        requiredFixtureValue(
          controlById(back, "t1"),
          'clearing a derived row, or typing its default, stores nothing and is not bold requires controlById(back, "t1")',
        ),
        new Set(),
      ),
    ).toEqual({});
  });

  test("editing the look moves the default the grid compares with", () => {
    const d = toolButton();
    const label = setProp(d, "t1", "look", "iconLabel");
    expect(defaultsFor(BUILTIN_CONTROLS, label, ["t1"])).toMatchObject({ padding: "5 8" });
    expect(valuesFor(BUILTIN_CONTROLS, label, ["t1"]).values.padding).toBe("5 8");
  });
});

describe("number rows", () => {
  test("a row with a step takes fractions to that step; one without rounds to integers", () => {
    let d = applyPropertyEdit(BUILTIN_CONTROLS, doc(), ["c_b"], "lineHeight", "1.05");
    expect(controlById(d, "c_b")?.props.lineHeight).toBe(1.05);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_b"], "lineHeight", "1.123");
    expect(controlById(d, "c_b")?.props.lineHeight).toBe(1.1);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_b"], "rounded", "7.4");
    expect(controlById(d, "c_b")?.props.rounded).toBe(7);
  });

  test("Line Height is a stepped number row on Text, 1.2 by default, and No Wrap a switch", () => {
    const rows = specsFor(BUILTIN_CONTROLS, doc(), ["c_b"]);
    expect(rows.find((r) => r.key === "lineHeight")).toMatchObject({
      label: "Line Height",
      kind: "number",
      min: 0,
      step: 0.05,
    });
    expect(rows.find((r) => r.key === "nowrap")).toMatchObject({
      label: "No Wrap",
      kind: "boolean",
    });
    const defaults = defaultsFor(BUILTIN_CONTROLS, doc(), ["c_b"]);
    expect(defaults).toMatchObject({ lineHeight: 1.2, nowrap: false });
    expect(valuesFor(BUILTIN_CONTROLS, doc(), ["c_b"]).values.lineHeight).toBe(1.2);
    expect(specsFor(BUILTIN_CONTROLS, doc(), ["c_a"]).some((r) => r.key === "lineHeight")).toBe(
      false,
    );
  });
});

describe("form start position (F7)", () => {
  test("StartUpPosition is Center or Remember position; there is no Left/Top", () => {
    let d = blankForm();
    expect(valuesFor(BUILTIN_CONTROLS, d, []).values.startPosition).toBe("center");
    const row = specsFor(BUILTIN_CONTROLS, d, []).find((s) => s.key === "startPosition");
    expect(row).toMatchObject({
      kind: "enum",
      options: [
        { value: "center", label: "Center" },
        { value: "remember", label: "Remember position" },
      ],
    });
    expect(specsFor(BUILTIN_CONTROLS, d, []).some((s) => s.key === "left" || s.key === "top")).toBe(
      false,
    );
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, [], "startPosition", "remember");
    expect(d.form.startPosition).toBe("remember");
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, d, [], "startPosition", "manual")).toThrow(
      /no option/,
    );
  });

  test("window switches: none but Titlebar without one; Maximizable only when resizable", () => {
    const kind = (d: WindowDoc, key: string) =>
      specsFor(BUILTIN_CONTROLS, d, []).find((s) => s.key === key)?.kind;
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
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, bare, [], "closable", false)).toThrow(
      /Titlebar/,
    );
    expect(valuesFor(BUILTIN_CONTROLS, bare, []).values.closable).toBe("True");
  });

  test("enum labels are words, without VB's numbers", () => {
    const labels = [
      ...specsFor(BUILTIN_CONTROLS, blankForm(), []),
      ...controlTypes().flatMap((t) => t.props),
    ].flatMap((s) => (s.kind === "enum" ? s.options.map((o) => o.label) : []));
    expect(labels.length).toBeGreaterThan(10);
    for (const label of labels) expect(label).not.toMatch(/^\d+ - /);
  });

  test("a rename is refused when another form or module uses the name", () => {
    const d = blankForm();
    const elsewhere = new Map([["Form2", "the form Form2"]]);
    expect(() =>
      applyPropertyEdit(BUILTIN_CONTROLS, d, [], "name", "Form2", "commit", undefined, elsewhere),
    ).toThrow(/already the form Form2 in this project/);
  });
});

describe("Events rows (F11)", () => {
  function form(): WindowDoc {
    let d = blankForm();
    d = addControl(d, "Button", { rect: { x: 0, y: 0 }, id: "b1" }).doc;
    d = addControl(d, "Text", { rect: { x: 0, y: 40 }, id: "l1" }).doc;
    return setCode(
      d,
      "class Window1 is Window {\n  digitClick(e) {\n  }\n  button1_Click() {\n  }\n}\n",
    );
  }

  test("one row per shared event, offering the form's methods and New handler…", () => {
    const events = sectionsFor(specsFor(BUILTIN_CONTROLS, form(), ["b1", "l1"]))[1];
    expect(events.label).toBe("Events");
    // A Button and a Label share Click, DblClick …; a Button's first event leads.
    expect(
      requiredFixtureValue(
        events.specs,
        "one row per shared event, offering the form's methods and New handler… requires events.specs",
      )[0],
    ).toMatchObject({ key: "on:Click", label: "Click", kind: "enum" });
    const options = (
      requiredFixtureValue(
        events.specs,
        "one row per shared event, offering the form's methods and New handler… requires events.specs",
      )[0] as { options: { value: string; label: string }[] }
    ).options;
    expect(options.map((o) => o.label)).toEqual([
      "(none)",
      "button1_Click",
      "digitClick",
      "New handler…",
    ]);
  });

  test("the form's own events are rows too: they wire the form's handlers", () => {
    const d = form();
    const rows = specsFor(BUILTIN_CONTROLS, d, []).filter((p) => p.key.startsWith("on:"));
    expect(rows.map((p) => p.label).slice(0, 3)).toEqual(["Load", "Unload", "Resize"]);
    const next = applyPropertyEdit(BUILTIN_CONTROLS, d, [], "on:Load", "digitClick");
    expect(next.form.handlers).toEqual({ Load: "digitClick" });
    expect(valuesFor(BUILTIN_CONTROLS, next, []).values["on:Load"]).toBe("digitClick");
    expect(
      applyPropertyEdit(BUILTIN_CONTROLS, next, [], "on:Load", "").form.handlers,
    ).toBeUndefined();
  });

  test("picking a method wires every selected control's event to it; blank is none", () => {
    const d = form();
    const next = applyPropertyEdit(BUILTIN_CONTROLS, d, ["b1", "l1"], "on:Click", "digitClick");
    expect(next.controls.map((c) => c.handlers)).toEqual([
      { Click: "digitClick" },
      { Click: "digitClick" },
    ]);
    expect(valuesFor(BUILTIN_CONTROLS, next, ["b1", "l1"]).values["on:Click"]).toBe("digitClick");
    const back = applyPropertyEdit(BUILTIN_CONTROLS, next, ["l1"], "on:Click", "");
    expect(back.controls[1].handlers).toBeUndefined();
    expect(valuesFor(BUILTIN_CONTROLS, back, ["b1", "l1"]).mixed.includes("on:Click")).toBe(true);
    expect(() => applyPropertyEdit(BUILTIN_CONTROLS, d, ["b1"], "on:Click", NEW_HANDLER)).toThrow(
      "Name the new",
    );
    // None reads blank, so a picked handler shows bold.
    expect(defaultsFor(BUILTIN_CONTROLS, next, ["b1"])["on:Click"]).toBe("");
  });

  test("Group is an ordinary text row", () => {
    const next = applyPropertyEdit(BUILTIN_CONTROLS, form(), ["b1", "l1"], "group", "digits");
    expect(next.controls.map((c) => c.props.group)).toEqual(["digits", "digits"]);
  });
});

describe("sizing and alignment rows", () => {
  test("Width and Height carry their mode; the mode rows fold into them", () => {
    const [flat] = sectionsFor(specsFor(BUILTIN_CONTROLS, doc(), ["c_b"]));
    const keys = requiredFixtureValue(
      flat.specs,
      "Width and Height carry their mode; the mode rows fold into them requires flat.specs",
    ).map((s) => s.key);
    expect(keys).not.toContain("widthSizing");
    expect(keys).not.toContain("heightSizing");
    expect(
      requiredFixtureValue(
        flat.specs,
        "Width and Height carry their mode; the mode rows fold into them requires flat.specs",
      ).find((s) => s.key === "width"),
    ).toMatchObject({
      kind: "size",
      modeKey: "widthSizing",
      fixedMode: "fixed",
    });
    expect(
      requiredFixtureValue(
        flat.specs,
        "Width and Height carry their mode; the mode rows fold into them requires flat.specs",
      ).find((s) => s.key === "textAlign"),
    ).toMatchObject({ kind: "segmented" });
    expect(
      requiredFixtureValue(
        flat.specs,
        "Width and Height carry their mode; the mode rows fold into them requires flat.specs",
      ).find((s) => s.key === "verticalAlignment"),
    ).toMatchObject({
      kind: "segmented",
      options: [
        { value: "top", icon: "text-align-top" },
        { value: "middle", icon: "text-align-middle" },
        { value: "bottom", icon: "text-align-bottom" },
      ],
    });
  });

  test("a Hug or Fill axis shows its laid-out size; back to Fixed keeps it", () => {
    let d = applyPropertyEdit(BUILTIN_CONTROLS, doc(), ["c_b"], "widthSizing", "hug");
    expect(
      requiredFixtureValue(
        controlById(d, "c_b"),
        'a Hug or Fill axis shows its laid-out size; back to Fixed keeps it requires controlById(d, "c_b")',
      ).props.widthSizing,
    ).toBe("hug");
    const laidOut = (id: string) => (id === "c_b" ? { width: 57, height: 20 } : null);
    expect(valuesFor(BUILTIN_CONTROLS, d, ["c_b"], laidOut).values).toMatchObject({
      width: 57,
      widthSizing: "hug",
    });
    d = applyPropertyEdit(
      BUILTIN_CONTROLS,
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
    const anchor = specsFor(BUILTIN_CONTROLS, doc(), ["c_b"]).find((s) => s.key === "anchor");
    expect(anchor?.kind).toBe("enum");
    if (anchor?.kind === "enum")
      expect(anchor.options.some((o) => o.value.includes("left right"))).toBe(false);
  });
});

describe("a placed UserControl's defaults are its own", () => {
  test("forwarded rows read as unchanged until set, and a forwarded derived row starts as its control reads", () => {
    const { project, id } = addUserControl(blankProject());
    let inner: WindowDoc = project.userControls[0].doc;
    inner = setFormProp(inner, "name", "Pad");
    inner = addControl(inner, "Button", { rect: { x: 0, y: 0 }, id: "c_btn" }).doc;
    inner = setProp(inner, "c_btn", "look", "tool");
    inner = setProp(inner, "c_btn", "iconName", "play");
    inner = setFormProp(inner, "exposed", [
      { name: "caption", control: "c_btn", prop: "text" },
      { name: "gap", control: "c_btn", prop: "padding" },
    ]);
    const types = projectControls({ ...project, userControls: [{ id, doc: inner }] });
    const host = addControl(blankForm(), "Pad", { rect: { x: 0, y: 0 }, id: "u1" }).doc;
    const defaults = defaultsFor(types, host, ["u1"]);
    const { values } = valuesFor(types, host, ["u1"]);
    expect(defaults.caption).toBe(values.caption);
    // The inner tool Button with a glyph reads 0, not Box's null.
    expect(defaults.gap).toBe("0");
    expect(values.gap).toBe("0");
  });
});

describe("state look sections", () => {
  const withLook = (d: WindowDoc, ids: string[], state: "hover" | "selected" = "selected") =>
    ids.reduce((acc, id) => setStateLook(acc, id, state, true), d);
  const sectionsOf = (d: WindowDoc, ids: string[]) =>
    sectionsFor(specsFor(BUILTIN_CONTROLS, d, ids), mobileKeysFor(d, ids), sharedStates(d, ids));

  test("keys round-trip and reject unknown states and fields", () => {
    expect(statePropertyKey("hover", "background")).toBe("state:hover:background");
    expect(parseStatePropertyKey("state:focus:opacity")).toEqual({
      state: "focus",
      field: "opacity",
    });
    expect(parseStatePropertyKey("state:nope:opacity")).toBeNull();
    expect(parseStatePropertyKey("state:hover:nope")).toBeNull();
    expect(parseStatePropertyKey("text")).toBeNull();
  });

  test("a look adds a labelled section with its rows, before Events", () => {
    const d = withLook(doc(), ["c_a"]);
    const sections = sectionsOf(d, ["c_a"]);
    const ids = sections.map((s) => s.id);
    expect(ids.indexOf("state:selected")).toBeGreaterThan(ids.indexOf("all"));
    if (ids.includes("events"))
      expect(ids.indexOf("state:selected")).toBeLessThan(ids.indexOf("events"));
    const section = requiredFixtureValue(
      sections.find((s) => s.id === "state:selected"),
      'a look adds a labelled section with the eight rows, before Events requires sections.find((s) => s.id === "state:selected")',
    );
    expect(section.label).toBe("Selected");
    expect(section.specs?.map((s) => s.key)).toEqual(
      [
        "background",
        "foreground",
        "border",
        "outline",
        "outlineStyle",
        "opacity",
        "weight",
        "underline",
        "shadow",
        "cursor",
      ].map((f) => `state:selected:${f}`),
    );
    expect(section.tools).toBeUndefined();
    expect(section.content).toBeUndefined();
    expect(sectionsOf(doc(), ["c_a"]).some((s) => s.id.startsWith("state:"))).toBe(false);
  });

  test("sections follow STATE_NAMES order", () => {
    const d = setStateLook(withLook(doc(), ["c_a"], "selected"), "c_a", "hover", true);
    expect(
      sectionsOf(d, ["c_a"])
        .filter((s) => s.id.startsWith("state:"))
        .map((s) => s.id),
    ).toEqual(["state:hover", "state:selected"]);
  });

  test("the Normal value is the default; an unset field reads it", () => {
    const base = setProp(doc(), "c_a", "background", "#336699");
    const d = withLook(base, ["c_a"]);
    const key = "state:selected:background";
    expect(defaultsFor(BUILTIN_CONTROLS, d, ["c_a"])[key]).toBe("#336699");
    expect(valuesFor(BUILTIN_CONTROLS, d, ["c_a"]).values[key]).toBe("#336699");
    const defaults = defaultsFor(BUILTIN_CONTROLS, d, ["c_a"]);
    expect(defaults["state:selected:opacity"]).toBe(1);
    expect(defaults["state:selected:border"]).toBe("");
    expect(defaults["state:selected:shadow"]).toBe("");
    expect(defaults["state:selected:underline"]).toBe(false);
    expect(defaults["state:selected:cursor"]).toBe("default");
    expect(defaults["state:selected:weight"]).toBe("normal");
    const bold = setProp(d, "c_a", "font", "default 14px bold");
    expect(defaultsFor(BUILTIN_CONTROLS, bold, ["c_a"])["state:selected:weight"]).toBe("bold");
  });

  test("editing stores the value; clearing removes the field", () => {
    let d = withLook(doc(), ["c_a"]);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "state:selected:background", "accent@0.28");
    expect(
      stateLooksOf(
        requiredFixtureValue(
          controlById(d, "c_a"),
          'editing stores the value; clearing removes the field requires controlById(d, "c_a")',
        ),
      ).selected,
    ).toEqual({ background: "accent@0.28" });
    expect(valuesFor(BUILTIN_CONTROLS, d, ["c_a"]).values["state:selected:background"]).toBe(
      "accent@0.28",
    );
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "state:selected:opacity", 0.5);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "state:selected:underline", true);
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "state:selected:weight", "bold");
    expect(
      stateLooksOf(
        requiredFixtureValue(
          controlById(d, "c_a"),
          'editing stores the value; clearing removes the field requires controlById(d, "c_a")',
        ),
      ).selected,
    ).toEqual({
      background: "accent@0.28",
      opacity: 0.5,
      underline: true,
      weight: "bold",
    });
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "state:selected:background", "");
    expect(
      stateLooksOf(
        requiredFixtureValue(
          controlById(d, "c_a"),
          'editing stores the value; clearing removes the field requires controlById(d, "c_a")',
        ),
      ).selected,
    ).not.toHaveProperty("background");
  });

  test("bad values are refused as property errors", () => {
    const d = withLook(doc(), ["c_a"]);
    expect(() =>
      applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "state:selected:background", "nonsense"),
    ).toThrow(PropertyEditError);
    // A commit lands inside the range; a half-typed preview outside it throws.
    expect(
      stateLooksOf(
        requiredFixtureValue(
          controlById(
            applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "state:selected:opacity", 3),
            "c_a",
          ),
          'bad values are refused as property errors requires controlById( applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "state:selected:opacity", 3), "c_a", )',
        ),
      ).selected?.opacity,
    ).toBe(1);
    expect(() =>
      applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "state:selected:opacity", 3, "preview"),
    ).toThrow(PropertyEditError);
    expect(() =>
      applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "state:selected:cursor", "wobble"),
    ).toThrow(PropertyEditError);
  });

  test("a multi-selection shows only looks every control has, edits all, and mixes", () => {
    const four = ["c_a", "c_c"];
    let d = withLook(doc(), four);
    expect(sectionsOf(d, four).some((s) => s.id === "state:selected")).toBe(true);
    d = setStateValue(d, "c_a", "selected", "opacity", 0.4);
    const { mixed } = valuesFor(BUILTIN_CONTROLS, d, four);
    expect(mixed).toContain("state:selected:opacity");
    d = applyPropertyEdit(BUILTIN_CONTROLS, d, four, "state:selected:background", "danger");
    for (const id of four)
      expect(
        stateLooksOf(
          requiredFixtureValue(
            controlById(d, id),
            "a multi-selection shows only looks every control has, edits all, and mixes requires controlById(d, id)",
          ),
        ).selected?.background,
      ).toBe("danger");
    const lacking = withLook(doc(), ["c_a"]);
    expect(sectionsOf(lacking, four).some((s) => s.id.startsWith("state:"))).toBe(false);
    expect(sharedStates(lacking, four)).toEqual([]);
    expect(sharedStates(lacking, ["c_a"])).toEqual(["selected"]);
  });

  test("the signature changes when a look is added", () => {
    const d = doc();
    expect(sectionsSignature(withLook(d, ["c_a"]), ["c_a"])).not.toBe(
      sectionsSignature(d, ["c_a"]),
    );
  });

  test("a state row is not a mobile row", () => {
    const d = withLook(doc(), ["c_a"]);
    expect(valuesFor(BUILTIN_CONTROLS, d, ["c_a"]).values).not.toHaveProperty(
      "mobile:state:selected:background",
    );
    expect(
      applyPropertyEdit(BUILTIN_CONTROLS, d, ["c_a"], "mobile:state:selected:background", "danger"),
    ).toBe(d);
  });
});

test("a single selection's value rows are bindable; names, events, mobile children and read-only rows are not", () => {
  const withText = setMobileOverride(doc(), "c_a", "text", "Phone");
  const keys = mobileKeysFor(withText, ["c_a"]);
  const specs = specsFor(BUILTIN_CONTROLS, withText, ["c_a"]);
  const all = sectionsFor(specs, keys, [], true).flatMap((s) => s.specs ?? []);
  const bindable = (key: string) => all.find((row) => row.key === key)?.bindable === true;
  expect(bindable("text")).toBe(true);
  expect(bindable("mobile:text")).toBe(false);
  expect(bindable("name")).toBe(false);
  for (const row of all)
    if (row.kind === "readonly" || row.key.startsWith("on")) expect(row.bindable).not.toBe(true);
  // Off unless asked (a multi-selection or a tray item).
  expect(
    sectionsFor(specs, keys)
      .flatMap((s) => s.specs ?? [])
      .some((row) => row.bindable),
  ).toBe(false);
});

test("Initial Focus offers non-container controls, edits initialFocus, and tracks rename/delete", () => {
  const d = doc();
  const row = specsFor(BUILTIN_CONTROLS, d, []).find((s) => s.key === "initialFocus");
  expect(row?.label).toBe("Initial Focus");
  expect(row?.kind).toBe("enum");
  expect(row?.kind === "enum" ? row.options : []).toEqual([
    { value: "", label: "(automatic)" },
    { value: "button1", label: "button1" },
    { value: "text1", label: "text1" },
    { value: "button2", label: "button2" },
  ]);
  expect(valuesFor(BUILTIN_CONTROLS, d, []).values.initialFocus).toBe("");
  const chosen = applyPropertyEdit(BUILTIN_CONTROLS, d, [], "initialFocus", "text1");
  expect(chosen.form.initialFocus).toBe("text1");
  expect(valuesFor(BUILTIN_CONTROLS, chosen, []).values.initialFocus).toBe("text1");
  const cleared = applyPropertyEdit(BUILTIN_CONTROLS, chosen, [], "initialFocus", "");
  expect(cleared.form.initialFocus).toBeNull();
});
