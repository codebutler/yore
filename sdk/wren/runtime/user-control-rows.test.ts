// A UserControl's own bound rows (F16 § 5, § 6): a Repeater on a
// UserControl's surface builds its rows from the UserControl's Items, its
// rows follow the cell, the UserControl's tray is made before its bound rows,
// and at unload its bindings go with it, so a reload does not bind twice.

import { describe, expect, test } from "bun:test";
import { addUserControl, blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { addControl, blankForm, setBind, setCode } from "./form-model.ts";
import { startTestRun } from "./test-run.ts";

/** A UserControl `List` whose Repeater shows its tray Signal `items`, one
 *  Label per item, placed once on Form1. */
function listProject(): ProjectDoc {
  let p = addUserControl(blankProject(), "u_list").project;
  const unit = p.userControls.find((u) => u.id === "u_list")!;
  let doc = addControl(unit.doc, "Repeater", {
    rect: { x: 0, y: 0, width: 200, height: 120 },
    id: "c_rep",
    name: "rep",
  }).doc;
  doc = addControl(doc, "Text", {
    rect: { x: 0, y: 0, width: 200, height: 20 },
    id: "c_label",
    name: "label",
    parent: "c_rep",
  }).doc;
  doc = setBind(doc, "c_rep", "items", { formula: "items" });
  // The formula prints each time it runs, so a row built late shows.
  doc = setBind(doc, "c_label", "text", { formula: `System.print("row %(item)") && item` });
  doc = {
    ...doc,
    tray: [{ id: "t_items", kind: "Signal", name: "items", value: '["a", "b"]', props: {} }],
  };
  doc = setCode(doc, `class ${unit.doc.form.name} is UserControl {\n}\n`);
  p = {
    ...p,
    userControls: p.userControls.map((u) => (u.id === "u_list" ? { ...u, doc } : u)),
  };
  let host = addControl(blankForm(), unit.doc.form.name, {
    rect: { x: 0, y: 0, width: 200, height: 120 },
    id: "c_part",
    name: "part",
  }).doc;
  host = setCode(host, 'import "gui/form" for Form\nclass Form1 is Form {\n}\n');
  return replaceForm(p, "f_1", host);
}

describe("a Repeater inside a UserControl", () => {
  test("builds its rows, follows its Items, and binds once across reloads", async () => {
    const run = await startTestRun(listProject());
    try {
      expect(run.vm.errors()).toEqual([]);
      const texts = () => run.rows("c_part/c_rep").map((r) => run.get(r.label!, "text"));
      expect(texts()).toEqual(["a", "b"]);
      await run.vm.interpret('Forms.Form1.part.items.set(["x", "y", "z"])');
      expect(run.vm.errors()).toEqual([]);
      expect(texts()).toEqual(["x", "y", "z"]);
      // Unload: its bound rows go with it. Its old cell, written after the
      // form closed, builds no row.
      run.vm.reset();
      await run.vm.interpret(
        'var oldItems = Forms.Form1.part.items\nForms.Form1.close()\noldItems.set(["late"])',
      );
      expect(run.vm.errors()).toEqual([]);
      expect(run.vm.output()).not.toContain("row late");
      // Reload: the fresh copy's rows are its own Items.
      await run.vm.interpret("Forms.Form1.show()");
      expect(run.vm.errors()).toEqual([]);
      expect(texts()).toEqual(["a", "b"]);
      await run.vm.interpret('Forms.Form1.part.items.set(["q"])');
      expect(run.vm.errors()).toEqual([]);
      expect(texts()).toEqual(["q"]);
    } finally {
      run.vm.dispose();
    }
  });
});
