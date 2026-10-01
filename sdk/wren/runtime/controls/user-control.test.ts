import { describe, expect, test } from "bun:test";
import { addControl, setFormProp, setCode, type FormDoc } from "../form-model.ts";
import { addUserControl, blankProject } from "../project-model.ts";
import { projectControls } from "./project-controls.ts";
import { codeProperties } from "./code-properties.ts";
import { userControlEventClass } from "./user-control.ts";

/** A project with one UserControl, Rating: a score Label forwarded as
 *  `caption`, a code property `value`, and a raised `Changed(value)`. */
function rating(code?: string) {
  const { project, id } = addUserControl(blankProject());
  let doc: FormDoc = project.userControls[0]!.doc;
  doc = setFormProp(doc, "name", "Rating");
  doc = addControl(doc, "Label", {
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
    const caption = kind.props.find((p) => p.key === "caption")!;
    expect(caption.kind).toBe(types.type("Label").props.find((p) => p.key === "text")!.kind);
    expect(keys).not.toContain("gone");
    // Code: typed from the setter's annotation; an unannotated pair and a
    // private one get no row.
    expect(kind.props.find((p) => p.key === "value")?.kind).toBe("number");
    const mood = kind.props.find((p) => p.key === "mood");
    expect(mood).toMatchObject({ kind: "enum", options: [{ value: "happy" }, { value: "sad" }] });
    expect(keys).not.toContain("loose");
    expect(keys).not.toContain("secret_");
    expect(codeProperties(rating().userControls[0]!.doc).unannotated).toEqual(["loose"]);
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
    expect(kind.defaultProps("rating1").caption).toBe("label1");
    const instance = kind.build("design", { caption: "Stars" });
    expect(instance.get("caption")).toBe("Stars");
    instance.set("caption", "Score");
    expect(instance.get("caption")).toBe("Score");
    instance.dispose();
  });
});

describe("a UserControl's icon", () => {
  test("each new one wears a glyph no other does; none is a Toolbox control's", async () => {
    const { CONTROL_TYPES } = await import("./registry.ts");
    const { ICON_ASSETS } = await import("../../../platform/renderer/icon-assets.ts");
    const { USER_CONTROL_ICONS } = await import("../form-model.ts");
    const builtin = new Set(CONTROL_TYPES.map((k) => k.icon));
    for (const icon of USER_CONTROL_ICONS) {
      expect(icon in ICON_ASSETS).toBe(true);
      expect(builtin.has(icon)).toBe(false);
    }
    let p = blankProject();
    for (let i = 0; i < 3; i++) p = addUserControl(p).project;
    const icons = p.userControls.map((u) => u.doc.form.icon);
    expect(icons).toEqual(USER_CONTROL_ICONS.slice(0, 3));
    // The Toolbox shows it.
    expect(projectControls(p).type(p.userControls[1]!.doc.form.name).icon).toBe(icons[1]);
  });

  test("it is kept in the file, and absent means package", async () => {
    const { parseProject, serializeProject } = await import("../project-model.ts");
    const { userControlIcon } = await import("../form-model.ts");
    const p = addUserControl(blankProject()).project;
    const { icon: _, ...bare } = p.userControls[0]!.doc.form;
    const text = serializeProject({
      ...p,
      userControls: [{ ...p.userControls[0]!, doc: { ...p.userControls[0]!.doc, form: bare } }],
    });
    expect(text).not.toContain("icon:");
    const back = parseProject(text).userControls[0]!.doc.form;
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
    expect(parseProject(starred).userControls[0]!.doc.form.icon).toBe("star");
  });
});
