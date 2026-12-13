import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { blankProject } from "../../sdk/wren/runtime/project-model.ts";
import { createProjectStore } from "./project-store.ts";
import { addControl, insertCode, setProperty } from "./verbs.ts";

const fails = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected a refusal");
};

test("addControl: a control below the others, named or the Toolbox's next name; one step", () => {
  const project = createProjectStore(blankProject());
  const form = requiredFixtureValue(
    project.storeOf("f_1"),
    'addControl: a control below the others, named or the Toolbox\'s next name; one step requires project.storeOf("f_1")',
  );
  expect(addControl(project, { type: "button" })).toBe("button1");
  expect(addControl(project, { type: "Text", name: "heading" })).toBe("heading");
  const [button, heading] = form.doc.get().controls;
  expect(heading.y).toBeGreaterThan(button.y);
  expect(form.history.timeline().steps.map((s) => s.label)).toEqual(["Add button1", "Add heading"]);
  // One undo takes back one control.
  form.history.undo();
  expect(form.doc.get().controls.map((c) => c.name)).toEqual(["button1"]);
  expect(fails(() => addControl(project, { type: "Spaceship" }))).toStartWith(
    "There is no control type Spaceship.",
  );
  expect(fails(() => addControl(project, { type: "Button", form: "Nope" }))).toBe(
    "The project has no form Nope. Its forms are Window1.",
  );
});

test("setProperty: a control's or the form's, checked like the Properties window", () => {
  const project = createProjectStore(blankProject());
  const form = requiredFixtureValue(
    project.storeOf("f_1"),
    "setProperty: a control's or the form's, checked like the Properties window requires project.storeOf(\"f_1\")",
  );
  addControl(project, { type: "Button", name: "ok" });
  setProperty(project, { object: "ok", property: "text", value: "OK" });
  setProperty(project, { property: "text", value: "Hello" });
  setProperty(project, { object: "Window1", property: "width", value: 400 });
  expect(form.doc.get().controls[0].props.text).toBe("OK");
  expect(form.doc.get().form.text).toBe("Hello");
  expect(form.doc.get().form.width).toBe(400);
  // The selection is left alone (the add selected ok).
  expect(form.selection.get()).toEqual([form.doc.get().controls[0].id]);
  expect(
    fails(() => {
      setProperty(project, { object: "nope", property: "text", value: 1 });
    }),
  ).toBe("Window1 has no control nope.");
  expect(
    fails(() => {
      setProperty(project, { object: "ok", property: "colour", value: "red" });
    }),
  ).toStartWith("ok has no property colour. Its properties are ");
  // A rename goes through the same funnel as the (Name) row.
  setProperty(project, { object: "ok", property: "name", value: "okButton" });
  expect(form.doc.get().controls[0].name).toBe("okButton");
});

test("insertCode: before a line or at the end of a form's or module's code", () => {
  const project = createProjectStore(blankProject());
  const form = requiredFixtureValue(
    project.storeOf("f_1"),
    "insertCode: before a line or at the end of a form's or module's code requires project.storeOf(\"f_1\")",
  );
  const before = form.code.get();
  const at = insertCode(project, { code: "// added\n" });
  const lines = form.code.get().split("\n");
  expect(lines[at - 1]).toBe("// added");
  expect(form.code.get().startsWith(before.replace(/\n$/, ""))).toBe(true);
  expect(insertCode(project, { code: "// first", line: 1 })).toBe(1);
  expect(form.code.get().split("\n")[0]).toBe("// first");

  const mod = project.addModule();
  const name = requiredFixtureValue(
    project.modules.get().find((m) => m.id === mod),
    "insertCode: before a line or at the end of a form's or module's code requires project.modules.get().find((m) => m.id === mod)",
  ).name;
  insertCode(project, { code: "var x = 1", into: name });
  expect(project.moduleCode(mod).get()).toContain("var x = 1");
});

test("nothing is edited while the program runs", () => {
  const project = createProjectStore(blankProject());
  project.running.set(true);
  expect(fails(() => addControl(project, { type: "Button" }))).toBe(
    "The program is running. End it to edit the project.",
  );
  expect(
    requiredFixtureValue(
      project.storeOf("f_1"),
      'nothing is edited while the program runs requires project.storeOf("f_1")',
    ).doc.get().controls,
  ).toEqual([]);
});
