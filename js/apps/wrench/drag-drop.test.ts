// F17: DragDrop / DragOver / FilesDropped reach the user's handlers on the
// real Wren VM (test-run.ts's host) — the source arrives as the control
// object, FilesDropped's paths as a list, and both survive a modal loop.

import { describe, expect, test } from "bun:test";
import { addControl, setCode, type FormDoc } from "./form-model.ts";
import { addForm, blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { controlArg } from "./prelude.ts";
import { startTestRun } from "./test-run.ts";

/** Form1 with List1 (c_1) and List2 (c_2), and the code given. */
function twoLists(code: string): ProjectDoc {
  const p = blankProject();
  let doc: FormDoc = p.forms[0]!.doc;
  doc = addControl(doc, "listbox", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
  doc = addControl(doc, "listbox", { rect: { x: 200, y: 10 }, id: "c_2" }).doc;
  return replaceForm(p, "f_1", setCode(doc, code));
}

describe("drag and drop events", () => {
  test("DragDrop hands the handler the source control's object", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  Form_Load() {
    List1.addItem("apple")
    List1.addItem("pear")
  }
  List2_DragDrop(source, x, y) {
    System.print("%(source.name) is ListBox: %(source is ListBox) at %(x),%(y)")
    List2.addItem(source.item(1))
    source.removeItem(1)
  }
}
`),
    );
    await run.fire("List2", "DragDrop", [controlArg("c_1"), 12, 34]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("List1 is ListBox: true at 12,34\n");
    expect(run.get("List1", "list")).toBe("apple");
    expect(run.get("List2", "list")).toBe("pear");
    run.vm.dispose();
  });

  test("DragOver carries the state, as the Drag constants", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  List2_DragOver(source, x, y, state) {
    if (state == Drag.enter) System.print("enter from %(source)")
    if (state == Drag.over) System.print("over %(x),%(y)")
    if (state == Drag.leave) System.print("leave")
  }
  Form_DragDrop(source, x, y) { System.print("on the form at %(x),%(y)") }
}
`),
    );
    await run.fire("List2", "DragOver", [controlArg("c_1"), 1, 2, "enter"]);
    await run.fire("List2", "DragOver", [controlArg("c_1"), 3, 4, "over"]);
    await run.fire("List2", "DragOver", [controlArg("c_1"), 5, 6, "leave"]);
    await run.fire("Form", "DragDrop", [controlArg("c_1"), 7, 8]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("enter from List1\nover 3,4\nleave\non the form at 7,8\n");
    run.vm.dispose();
  });

  test("FilesDropped gets the paths as a list", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  Form_FilesDropped(paths, x, y) {
    for (path in paths) List1.addItem(path)
    System.print("%(paths.count) at %(x),%(y)")
  }
}
`),
    );
    await run.fire("Form", "FilesDropped", [["/Home/a.txt", "/Home/b c.txt"], 9, 10]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("2 at 9,10\n");
    expect(run.get("List1", "list")).toBe("/Home/a.txt\n/Home/b c.txt");
    run.vm.dispose();
  });

  test("the source survives a modal form's loop (its events arrive as JSON)", async () => {
    let p = twoLists(`class Form1 is Form {
  List1_Click() { Forms.Form2.show(true) }
}
`);
    p = addForm(p, "f_2").project;
    const two = addControl(p.forms[1]!.doc, "listbox", {
      rect: { x: 10, y: 10 },
      id: "c_3",
      taken: ["List1", "List2"],
    });
    p = replaceForm(
      p,
      "f_2",
      setCode(
        two.doc,
        `class Form2 is Form {
  List3_DragDrop(source, x, y) {
    System.print("dropped %(source.name)")
    Me.hide()
  }
}
`,
      ),
    );
    const run = await startTestRun(p);
    run.modal("List3", "DragDrop", [controlArg("c_3"), 1, 1]);
    await run.fire("List1", "Click");
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("dropped List3\n");
    run.vm.dispose();
  });
});
