import { describe, expect, test } from "bun:test";
import { addControl, blankForm, controlById, type FormDoc } from "./form-model.ts";
import {
  FORM_PROPS,
  PropertyEditError,
  applyPropertyEdit,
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
    expect(keys).toContain("caption");
    expect(keys).toContain("backColor");
    expect(keys).not.toContain("alignment");
    expect(specsFor(doc(), ["c_b"]).map((p) => p.key)).toContain("alignment");
  });

  test("a multi-selection intersects by key and drops (Name)", () => {
    const keys = specsFor(doc(), ["c_a", "c_b"]).map((p) => p.key);
    expect(keys).not.toContain("name");
    expect(keys).not.toContain("alignment");
    expect(keys).toContain("caption");
    expect(keys).toContain("enabled");
  });

  test("signature changes only with types, form-vs-control, and the view", () => {
    const d = doc();
    expect(sectionsSignature(d, ["c_a"], "alphabetic")).toBe(
      sectionsSignature(d, ["c_c"], "alphabetic"),
    );
    expect(sectionsSignature(d, ["c_a"], "alphabetic")).not.toBe(
      sectionsSignature(d, ["c_a"], "categorized"),
    );
    expect(sectionsSignature(d, ["c_a"], "alphabetic")).not.toBe(
      sectionsSignature(d, ["c_a", "c_c"], "alphabetic"),
    );
    expect(sectionsSignature(d, ["c_a", "c_b"], "alphabetic")).toBe(
      sectionsSignature(d, ["c_b", "c_a"], "alphabetic"),
    );
    expect(sectionsSignature(d, [], "categorized")).toBe("form|categorized");
  });

  test("alphabetic is one flush list with (Name) pinned first; categorized is ordered collapsible bands", () => {
    const specs = specsFor(doc(), ["c_b"]);
    const [flat] = sectionsFor(specs, "alphabetic");
    expect(flat?.label).toBeUndefined();
    expect(flat?.specs?.[0]?.label).toBe("(Name)");
    const labels = flat!.specs!.slice(1).map((s) => s.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    const bands = sectionsFor(specs, "categorized");
    expect(bands.map((b) => b.label)).toEqual([
      "Appearance",
      "Behavior",
      "Font",
      "Misc",
      "Position",
    ]);
    expect(bands.every((b) => b.collapsible)).toBe(true);
    expect(bands[0]?.specs?.map((s) => s.key)).toEqual([
      "alignment",
      "backColor",
      "caption",
      "foreColor",
    ]);
    const color = bands[0]?.specs?.find((s) => s.key === "backColor");
    expect(color).toMatchObject({ kind: "color", unset: "Theme", category: "Appearance" });
    expect(color?.description).toContain("Theme");
    const form = sectionsFor(FORM_PROPS, "categorized");
    expect(form.map((b) => b.label)).toEqual(["Appearance", "Behavior", "Misc", "Position"]);
  });
});

describe("valuesFor", () => {
  test("reads spec fields and props, null colours as blank", () => {
    const { values, mixed } = valuesFor(doc(), ["c_a"]);
    expect(values).toMatchObject({
      name: "Button1",
      left: 40,
      top: 60,
      width: 100,
      height: 30,
      caption: "Button1",
      enabled: true,
      backColor: "",
      fontSize: 14,
      fontBold: false,
    });
    expect(mixed.size).toBe(0);
    expect(valuesFor(doc(), []).values).toMatchObject({
      name: "Form1",
      width: 480,
      resizable: true,
      backColor: "",
    });
  });

  test("a multi-selection marks the keys that differ as MIXED", () => {
    const { values, mixed } = valuesFor(doc(), ["c_a", "c_c"]);
    expect([...mixed].sort()).toEqual(["caption", "left", "tabIndex", "top"]);
    expect(values.enabled).toBe(true);
    expect(values.caption).toBe("Button1");
  });
});

describe("applyPropertyEdit", () => {
  test("props, geometry, name and form edits route to form-model ops", () => {
    let d = applyPropertyEdit(doc(), ["c_a"], "caption", "Go");
    expect(controlById(d, "c_a")?.props.caption).toBe("Go");
    d = applyPropertyEdit(d, ["c_a"], "left", "55.4");
    expect(controlById(d, "c_a")?.x).toBe(55);
    d = applyPropertyEdit(d, ["c_a"], "width", 5);
    expect(controlById(d, "c_a")?.width).toBe(20); // registry minimum
    d = applyPropertyEdit(d, ["c_a"], "name", "Go1");
    expect(controlById(d, "c_a")?.name).toBe("Go1");
    d = applyPropertyEdit(d, ["c_a"], "enabled", false);
    expect(controlById(d, "c_a")?.props.enabled).toBe(false);
    d = applyPropertyEdit(d, ["c_a"], "backColor", "#336699");
    expect(controlById(d, "c_a")?.props.backColor).toBe("#336699");
    d = applyPropertyEdit(d, ["c_a"], "backColor", "");
    expect(controlById(d, "c_a")?.props.backColor).toBeNull();
    d = applyPropertyEdit(d, ["c_a"], "tabIndex", 2);
    expect(controlById(d, "c_a")?.tabIndex).toBe(2);
    d = applyPropertyEdit(d, ["c_b"], "alignment", "center");
    expect(controlById(d, "c_b")?.props.alignment).toBe("center");
    d = applyPropertyEdit(d, [], "caption", "Hello");
    expect(d.form.caption).toBe("Hello");
    d = applyPropertyEdit(d, [], "width", "50");
    expect(d.form.width).toBe(100); // FORM_MIN
    d = applyPropertyEdit(d, [], "resizable", false);
    expect(d.form.resizable).toBe(false);
  });

  test("a multi-selection edit applies to every selected control", () => {
    const d = applyPropertyEdit(doc(), ["c_a", "c_c"], "caption", "Same");
    expect(controlById(d, "c_a")?.props.caption).toBe("Same");
    expect(controlById(d, "c_c")?.props.caption).toBe("Same");
    expect(controlById(d, "c_b")?.props.caption).toBe("Label1");
  });

  test("bad names, colours, enum values and read-only rows throw the message to show", () => {
    expect(() => applyPropertyEdit(doc(), ["c_a"], "name", "label")).toThrow(/capital letter/);
    expect(() => applyPropertyEdit(doc(), ["c_a"], "name", "Label1")).toThrow(/already a control/);
    expect(() => applyPropertyEdit(doc(), ["c_a"], "backColor", "red")).toThrow(PropertyEditError);
    expect(() => applyPropertyEdit(doc(), ["c_b"], "alignment", "diagonal")).toThrow(/no option/);
    expect(() => applyPropertyEdit(doc(), [], "name", "Form2")).toThrow(/read-only/);
    expect(() => applyPropertyEdit(doc(), ["c_a"], "left", "abc")).toThrow(/must be a number/);
    // An unknown key is a no-op, never a throw.
    const d = doc();
    expect(applyPropertyEdit(d, ["c_a"], "nope", 1)).toBe(d);
  });

  test("a preview keeps a not-yet-finished number instead of clamping it", () => {
    const d = doc();
    expect(() => applyPropertyEdit(d, ["c_a"], "fontSize", 1, "preview")).toThrow(
      PropertyEditError,
    );
    expect(
      applyPropertyEdit(d, ["c_a"], "fontSize", 1).controls.find((c) => c.id === "c_a")?.props
        .fontSize,
    ).toBe(6);
    expect(applyPropertyEdit(d, ["c_a"], "width", 8, "preview")).toBe(d);
    expect(controlById(applyPropertyEdit(d, ["c_a"], "width", 8), "c_a")?.width).toBe(20);
    expect(
      applyPropertyEdit(d, ["c_a"], "fontSize", 12, "preview").controls.find((c) => c.id === "c_a")
        ?.props.fontSize,
    ).toBe(12);
  });

  test("an unchanged edit keeps the document identity", () => {
    const d = doc();
    expect(applyPropertyEdit(d, ["c_a"], "caption", "Button1")).toBe(d);
    expect(applyPropertyEdit(d, [], "width", 480)).toBe(d);
  });
});

test("typeToEditKey prefers a text-shaped sticky key, then Caption, then the first text row", () => {
  const specs = specsFor(doc(), ["c_a"]);
  expect(typeToEditKey(specs, "toolTip")).toBe("toolTip");
  expect(typeToEditKey(specs, "enabled")).toBe("caption");
  expect(typeToEditKey(specs, null)).toBe("caption");
  expect(typeToEditKey(FORM_PROPS, null)).toBe("caption");
  expect(typeToEditKey(FORM_PROPS, "name")).toBe("caption");
  expect(typeToEditKey([], null)).toBeNull();
});
