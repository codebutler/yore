import { required as requireFixture } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { addControl, setFormProp, setCode, type WindowDoc } from "../form-model.ts";
import { addUserControl, blankProject } from "../project-model.ts";
import { projectControls } from "./project-controls.ts";
import { codeProperties } from "./code-properties.ts";
import { userControlEventClass } from "./user-control.ts";
import { containerNames } from "./catalog.ts";
import { DESIGNER_CONTROLS } from "../../generated/designer/index.ts";

/** A project with one UserControl, Rating: a score Label forwarded as
 *  `caption`, a code property `value`, and a raised `Changed(value)`. */
function rating(code?: string) {
  const { project, id } = addUserControl(blankProject());
  let doc: WindowDoc = project.userControls[0].doc;
  doc = setFormProp(doc, "name", "Rating");
  doc = addControl(doc, "Text", {
    rect: { x: 0, y: 0, width: 60, height: 20 },
    id: "c_score",
  }).doc;
  doc = setFormProp(doc, "exposed", [
    { name: "caption", control: "c_score", prop: "text" },
    { name: "gone", control: "c_missing", prop: "text" },
  ]);
  doc = setFormProp(doc, "raises", [{ name: "Changed", params: [{ name: "value", type: "num" }] }]);
  doc = setCode(
    doc,
    code ??
      `class Rating is UserControl {
  value { _value }
  value=(n as Num) { _value = n }
  mood { _mood }
  mood=(m as "happy" or "sad") { _mood = m }
  best { _best }
  best=(b as Contact or Null) { _best = b }
  votes { _votes }
  votes=(v as List(of Num)) { _votes = v }
  loose { _loose }
  loose=(x) { _loose = x }
  secret_ { 1 }
  secret_=(x as Num) { }
}
`,
  );
  return { ...project, userControls: [{ id, doc }] };
}

describe("a UserControl's rows (F15.3)", () => {
  test("placement, then its forwarded properties, then its annotated code properties", () => {
    const types = projectControls(rating());
    const kind = types.type("Rating");
    const keys = kind.props.map((p) => p.key);
    expect(keys).toContain("left");
    // Forwarded: the Label's Text row under its exposed name; a dangling one
    // is left out.
    const caption = requireFixture(
      kind.props.find((p) => p.key === "caption"),
      'user-control.test.ts:49: expected kind.props.find((p) => p.key === "caption")',
    );
    expect(caption.kind).toBe(
      requireFixture(
        types.type("Text").props.find((p) => p.key === "text"),
        'user-control.test.ts:50: expected types.type("Text").props.find((p) => p.key === "text")',
      ).kind,
    );
    expect(keys).not.toContain("gone");
    // Any other type takes a formula: a list says so.
    expect(kind.props.find((p) => p.key === "best")).toMatchObject({ kind: "formula" });
    expect(kind.props.find((p) => p.key === "votes")).toMatchObject({
      kind: "formula",
      expects: "list",
    });
    // Code: typed from the setter's annotation; an unannotated pair and a
    // private one get no row.
    expect(kind.props.find((p) => p.key === "value")?.kind).toBe("number");
    const mood = kind.props.find((p) => p.key === "mood");
    expect(mood).toMatchObject({ kind: "enum", options: [{ value: "happy" }, { value: "sad" }] });
    expect(keys).not.toContain("loose");
    expect(keys).not.toContain("secret_");
    expect(codeProperties(rating().userControls[0].doc).unannotated).toEqual(["loose"]);
  });

  test("its events are what it raises, each its own sample class", () => {
    const kind = projectControls(rating()).type("Rating");
    expect(kind.events.map((e) => e.name)).toEqual(["Changed"]);
    expect(kind.sampleOf("Changed")).toBe(userControlEventClass("Rating", "Changed"));
    expect(kind.sampleOf("Click")).toBeNull();
    expect(kind.exactSample).toBe(true);
  });

  test("a forwarded property starts as its control has it, and previews on the image", () => {
    const kind = projectControls(rating()).type("Rating");
    expect(kind.defaultProps("rating1").caption).toBe("text1");
    const instance = kind.build("design", { caption: "Stars" });
    expect(instance.get("caption")).toBe("Stars");
    instance.set("caption", "Score");
    expect(instance.get("caption")).toBe("Score");
    instance.dispose();
  });
});

describe("a UserControl's icon", () => {
  test("each new one wears a glyph no other does; none is a Toolbox control's", async () => {
    const { controlTypes } = await import("./registry.ts");
    const { ICON_ASSETS } = await import("../../../platform/renderer/icon-assets.ts");
    const { USER_CONTROL_ICONS } = await import("../form-model.ts");
    const builtin = new Set(controlTypes().map((k) => k.icon));
    for (const icon of USER_CONTROL_ICONS) {
      expect(icon in ICON_ASSETS).toBe(true);
      expect(builtin.has(icon)).toBe(false);
    }
    let p = blankProject();
    for (let i = 0; i < 3; i++) p = addUserControl(p).project;
    const icons = p.userControls.map((u) => u.doc.form.icon);
    expect(icons).toEqual(USER_CONTROL_ICONS.slice(0, 3));
    // The Toolbox shows it.
    expect(projectControls(p).type(p.userControls[1].doc.form.name).icon).toBe(icons[1]);
  });

  test("it is kept in the file, and absent means package", async () => {
    const { parseProject, serializeProject } = await import("../project-model.ts");
    const { userControlIcon } = await import("../form-model.ts");
    const p = addUserControl(blankProject()).project;
    const { icon: _, ...bare } = p.userControls[0].doc.form;
    const text = serializeProject({
      ...p,
      userControls: [{ ...p.userControls[0], doc: { ...p.userControls[0].doc, form: bare } }],
    });
    expect(text).not.toContain("icon:");
    const back = parseProject(text).userControls[0].doc.form;
    expect(back.icon).toBeUndefined();
    expect(userControlIcon(back)).toBe("package");
    const starred = serializeProject({
      ...p,
      userControls: p.userControls.map((u) => ({
        ...u,
        doc: { ...u.doc, form: { ...u.doc.form, icon: "star" } },
      })),
    });
    expect(starred).toContain("icon: star");
    expect(parseProject(starred).userControls[0].doc.form.icon).toBe("star");
  });
});

describe("a UserControl with slots (F15.6)", () => {
  test("its slots name its own containers; with them it is a container", async () => {
    const { parseSlots, formatSlots } = await import("../surface-model.ts");
    const { parentMap, slotOf } = await import("../form-model.ts");
    const { parseProject, serializeProject } = await import("../project-model.ts");
    const added = addUserControl(blankProject());
    const unit = added.project.userControls[0];
    let doc: WindowDoc = unit.doc;
    doc = addControl(doc, "Frame", {
      rect: { x: 0, y: 0, width: 100, height: 60 },
      id: "c_box",
    }).doc;
    doc = addControl(doc, "Text", {
      rect: { x: 0, y: 70, width: 100, height: 20 },
      id: "c_lbl",
    }).doc;
    const box = requireFixture(
      doc.controls.find((c) => c.id === "c_box"),
      'user-control.test.ts:140: expected doc.controls.find((c) => c.id === "c_box")',
    ).name;
    const lbl = requireFixture(
      doc.controls.find((c) => c.id === "c_lbl"),
      'user-control.test.ts:141: expected doc.controls.find((c) => c.id === "c_lbl")',
    ).name;
    expect(parseSlots(doc, `body = ${box}`)).toEqual([{ name: "body", control: "c_box" }]);
    expect(parseSlots(doc, `body = ${lbl}`)).toMatch(/cannot be a slot/);
    // The containers it suggests are the controls that take placed controls themselves.
    const [first, second] = containerNames(DESIGNER_CONTROLS, { placedItself: true });
    expect(parseSlots(doc, `body = ${lbl}`)).toContain(
      `like a ${String(first)} or a ${String(second)}.`,
    );
    expect(parseSlots(doc, "body = nothing")).toMatch(/has no control named nothing/);
    doc = setFormProp(doc, "slots", [{ name: "body", control: "c_box" }]);
    expect(formatSlots(doc)).toBe(`body = ${box}`);
    const p = { ...added.project, userControls: [{ ...unit, doc }] };
    // Kept in the file.
    expect(parseProject(serializeProject(p)).userControls[0].doc.form.slots).toEqual([
      { name: "body", control: "c_box" },
    ]);
    // The registry makes it a container with that slot.
    const type = projectControls(p).type(doc.form.name);
    expect(type.container).toBe(true);
    expect(type.slots).toEqual([{ name: "body", label: "body" }]);
    // The form model, which cannot know it, keeps a placed control's parent
    // and slot as stored.
    const placed = [
      {
        id: "c_card",
        type: doc.form.name,
        name: "card1",
        x: 0,
        y: 0,
        width: 160,
        height: 40,
        tabIndex: 0,
        props: {},
      },
      {
        id: "c_in",
        type: "Input",
        name: "input1",
        x: 4,
        y: 4,
        width: 80,
        height: 24,
        tabIndex: 1,
        parent: "c_card",
        slot: "body",
        props: {},
      },
    ];
    expect(parentMap(placed).get("c_in")).toBe("c_card");
    expect(slotOf(placed[0], "body")).toBe("body");
    // Its design image gives the slot's container.
    const image = type.build("design", type.defaultProps("card1"));
    expect(image.slot?.("body")).toBeTruthy();
    expect(image.slot?.("nowhere")).toBeNull();
    image.dispose();
  });
});
