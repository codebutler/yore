import { describe, expect, test } from "bun:test";
import { addControl, blankForm, serializeForm, setCode, setHandler } from "./form-model.ts";
import {
  STARTUP_MAIN,
  addForm,
  addModule,
  blankProject,
  hasMainRun,
  locateLine,
  parseProject,
  projectFromRead,
  projectNames,
  projectSource,
  removeForm,
  removeModule,
  renameModule,
  replaceForm,
  serializeProject,
  setModuleCode,
  setProjectInfo,
  startupLabel,
  validateModuleName,
  type ProjectDoc,
} from "./project-model.ts";

function twoForms(): ProjectDoc {
  let p = blankProject();
  const withButton = addControl(p.forms[0]!.doc, "button", { rect: { x: 10, y: 10 }, id: "c_a" });
  p = replaceForm(p, "f_1", withButton.doc);
  p = addForm(p, "f_2").project;
  p = addModule(p, "m_1").project;
  return p;
}

describe("blank project / parse / serialize", () => {
  test("a blank project is one Form1, the startup form", () => {
    const p = blankProject();
    expect(p.version).toBe(4);
    expect(p.forms.map((f) => f.doc.form.name)).toEqual(["Form1"]);
    expect(p.project.startup).toBe("f_1");
    expect(p.modules).toEqual([]);
    expect(parseProject("")).toEqual(p);
  });

  test("round-trips, byte-stable, in a fixed key order", () => {
    const p = twoForms();
    const text = serializeProject(p);
    expect(parseProject(text)).toEqual(p);
    expect(serializeProject(parseProject(text))).toBe(text);
    const json = JSON.parse(text);
    expect(Object.keys(json)).toEqual(["version", "project", "forms", "modules"]);
    expect(Object.keys(json.forms[0])).toEqual(["id", "form", "controls", "menus", "code"]);
    expect(Object.keys(json.modules[0])).toEqual(["id", "name", "code"]);
  });

  test("version 2 (one form) migrates to a one-form project", () => {
    const form = setCode(
      addControl(blankForm(), "label", { rect: { x: 0, y: 0 }, id: "c_l" }).doc,
      'class Form1 is Form {\n  Form_Load() { Label1.caption = "hi" }\n}\n',
    );
    const p = parseProject(serializeForm(form));
    expect(p.version).toBe(4);
    expect(p.forms).toHaveLength(1);
    expect(p.forms[0]!.doc.controls.map((c) => c.id)).toEqual(["c_l"]);
    expect(p.forms[0]!.doc.code).toContain("Form_Load");
    expect(p.project.startup).toBe(p.forms[0]!.id);
    // A version-2 file carried no start position: it opens centred, as F4 ran it.
    expect(p.forms[0]!.doc.form.startPosition).toBe("center");
    // Saved again, it is a version-4 project.
    expect(JSON.parse(serializeProject(p)).version).toBe(4);
  });

  test("version 1 migrates too", () => {
    const p = parseProject(
      JSON.stringify({ version: 1, form: { name: "Main1", resizable: false } }),
    );
    expect(p.forms[0]!.doc.form.name).toBe("Main1");
    expect(p.forms[0]!.doc.form.borderStyle).toBe("fixed");
  });

  test("readable errors", () => {
    expect(() => parseProject("{nope")).toThrow(/Not a Wrench project/);
    expect(() => parseProject('{"version": 5}')).toThrow(/version 5/);
    expect(() => parseProject('{"version": 3, "forms": {}}')).toThrow(/forms must be an array/);
    expect(() => parseProject('{"version": 3, "forms": [{"id": "f_1", "form": 1}]}')).toThrow(
      /forms\[0\]\.form must be an object/,
    );
    const p = twoForms();
    const dupName = serializeProject(
      replaceForm(p, "f_2", {
        ...p.forms[1]!.doc,
        form: { ...p.forms[1]!.doc.form, name: "Form1" },
      }),
    );
    expect(() => parseProject(dupName)).toThrow(/are named "Form1"/);
    const dupId = serializeProject({ ...p, modules: [{ ...p.modules[0]!, id: "f_2" }] });
    expect(() => parseProject(dupId)).toThrow(/have the id "f_2"/);
  });

  test("a startup naming no form falls back to the first form, or Main.run()", () => {
    const p = twoForms();
    const text = serializeProject(setProjectInfo(p, { startup: "f_gone" }));
    expect(parseProject(text).project.startup).toBe("f_1");
    const main = serializeProject(setProjectInfo(p, { startup: STARTUP_MAIN }));
    expect(parseProject(main).project.startup).toBe(STARTUP_MAIN);
  });

  test("the made app's icon round-trips, and a project without one writes no key", () => {
    const p = twoForms();
    expect(JSON.parse(serializeProject(p)).project).not.toHaveProperty("icon");
    const withIcon = setProjectInfo(p, { icon: "clock" });
    expect(parseProject(serializeProject(withIcon)).project.icon).toBe("clock");
    expect(setProjectInfo(withIcon, { icon: "clock" })).toBe(withIcon);
  });

  test("projectFromRead never turns a failed read into a blank project", () => {
    expect(projectFromRead({ ok: false, error: new Error("disk gone") })).toEqual({
      ok: false,
      message: "disk gone",
    });
    const empty = projectFromRead({ ok: true, text: "" });
    expect(empty.ok && empty.project).toEqual(blankProject());
  });
});

describe("forms and modules", () => {
  test("add picks free names across the whole project", () => {
    let p = twoForms();
    expect(p.forms.map((f) => f.doc.form.name)).toEqual(["Form1", "Form2"]);
    expect(p.forms[1]!.doc.code).toBe("class Form2 is Form {\n}\n");
    expect(p.modules.map((m) => m.name)).toEqual(["Module1"]);
    expect(p.modules[0]!.code).toBe("class Module1 {\n}\n");
    p = renameModule(p, "m_1", "Form3");
    expect(addForm(p, "f_4").project.forms[2]!.doc.form.name).toBe("Form4");
  });

  test("removing the startup form moves the startup", () => {
    const p = twoForms();
    expect(removeForm(p, "f_1").project.startup).toBe("f_2");
    expect(removeForm(removeForm(p, "f_1"), "f_2").project.startup).toBe(STARTUP_MAIN);
    expect(removeForm(p, "f_2").project.startup).toBe("f_1");
    expect(removeModule(p, "m_1").modules).toEqual([]);
    expect(removeModule(p, "m_x")).toBe(p);
  });

  test("renaming a module renames its class line; names are project-wide", () => {
    const p = twoForms();
    const renamed = renameModule(p, "m_1", "Store");
    expect(renamed.modules[0]!.code).toBe("class Store {\n}\n");
    expect(validateModuleName(p, "m_1", "Button1")).toMatch(/a control on Form1/);
    expect(validateModuleName(p, "m_1", "Form2")).toMatch(/the form Form2/);
    expect(validateModuleName(p, "m_1", "MsgBox")).toMatch(/already a name in Wren/);
    expect(validateModuleName(p, "m_1", "store")).toMatch(/capital letter/);
    expect(validateModuleName(p, "m_1", "Mail", new Set(["Mail"]))).toMatch(/scripting class/);
    expect(() => renameModule(p, "m_1", "Form1")).toThrow(/the form Form1/);
  });

  test("projectNames leaves out the owner's own names", () => {
    const p = twoForms();
    const forForm1 = projectNames(p, "f_1");
    expect(forForm1.has("Form1")).toBe(false);
    expect(forForm1.has("Button1")).toBe(false);
    expect(forForm1.get("Form2")).toBe("the form Form2");
    expect(forForm1.get("Module1")).toBe("the module Module1");
    expect(projectNames(p, "f_2").get("Button1")).toBe("a control on Form1");
  });

  test("edits keep untouched entries by identity", () => {
    const p = twoForms();
    const next = setModuleCode(p, "m_1", "class Module1 { static x { 1 } }\n");
    expect(next.forms).toBe(p.forms);
    expect(setModuleCode(p, "m_1", p.modules[0]!.code)).toBe(p);
    expect(replaceForm(p, "f_1", p.forms[0]!.doc)).toBe(p);
    expect(setProjectInfo(p, { name: "" })).toBe(p);
  });

  test("hasMainRun wants class Main with a static run()", () => {
    let p = twoForms();
    expect(hasMainRun(p)).toBe(false);
    p = setModuleCode(p, "m_1", "class Main {\n  static run() {\n  }\n}\n");
    expect(hasMainRun(p)).toBe(true);
    p = setModuleCode(p, "m_1", "class Main {\n  run() {\n  }\n}\n");
    expect(hasMainRun(p)).toBe(false);
    expect(startupLabel(setProjectInfo(p, { startup: STARTUP_MAIN }))).toBe("Main.run()");
    expect(startupLabel(p)).toBe("Form1");
  });
});

describe("one compile for the project", () => {
  test("modules first, then forms; lines map back to each unit", () => {
    let p = twoForms();
    p = setModuleCode(p, "m_1", "class Module1 {\n  static x { 1 }\n}");
    const { source, units } = projectSource(p);
    expect(units.map((u) => [u.name, u.startLine, u.lineCount])).toEqual([
      ["Module1", 1, 3],
      ["Form1", 4, 2],
      ["Form2", 6, 2],
    ]);
    expect(source.split("\n")[3]).toBe("class Form1 is Form {");
    expect(locateLine(units, 2)).toEqual({ unit: units[0]!, line: 2 });
    expect(locateLine(units, 5)).toEqual({ unit: units[1]!, line: 2 });
    expect(locateLine(units, 6)).toEqual({ unit: units[2]!, line: 1 });
    // Past the end (an unterminated string): the last unit's last line.
    expect(locateLine(units, 99)).toEqual({ unit: units[2]!, line: 2 });
    expect(locateLine(units, 0)).toBeNull();
  });
});

describe("version 4: containers", () => {
  const v3 = JSON.stringify({
    version: 3,
    project: { name: "", description: "", startup: "f_1" },
    forms: [
      {
        id: "f_1",
        form: { name: "Form1", caption: "Form1", width: 480, height: 320 },
        controls: [
          {
            id: "g",
            type: "groupbox",
            name: "Group1",
            x: 20,
            y: 20,
            width: 200,
            height: 120,
            props: {},
          },
          {
            id: "r",
            type: "radio",
            name: "Radio1",
            x: 30,
            y: 50,
            width: 100,
            height: 24,
            props: {},
          },
        ],
        code: "class Form1 is Form {\n}\n",
      },
    ],
    modules: [],
  });

  test("a version 3 file opens, adopting controls drawn over a GroupBox", () => {
    const p = parseProject(v3);
    expect(p.version).toBe(4);
    expect(p.forms[0]!.doc.controls[1]).toMatchObject({ parent: "g", x: 10, y: 30 });
    // Saved back as version 4 and read again unchanged.
    const again = parseProject(serializeProject(p));
    expect(again.forms[0]!.doc.controls[1]).toMatchObject({ parent: "g", x: 10, y: 30 });
  });
});

describe("shared handlers in the file", () => {
  test("a control's handlers round-trip; a control with none writes none", () => {
    const p = twoForms();
    const q = replaceForm(p, "f_1", setHandler(p.forms[0]!.doc, ["c_a"], "Click", "digitClick"));
    const text = serializeProject(q);
    expect(JSON.parse(text).forms[0].controls[0].handlers).toEqual({ Click: "digitClick" });
    expect(parseProject(text)).toEqual(q);
    expect(serializeProject(p)).not.toContain('"handlers"');
  });
});
