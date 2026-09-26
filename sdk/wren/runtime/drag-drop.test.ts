// F17: DragStart / DragOver / Drop / DragEnd reach the user's handlers on the
// real Wren VM (test-run.ts's host) as one DragEvent `e` whose sender is the
// control the event is on — the control's own widget (G1.3c-2b). The drag
// carries the dragged control unless DragStart sets other data; a target
// with a DragOver takes only what it accept()s; DragEnd hears whether it was
// dropped; files arrive as e.paths; and all of it survives a modal loop.

import { describe, expect, test } from "bun:test";
import { addControl, setCode, setHandler, type FormDoc } from "./form-model.ts";
import { addForm, blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { formArg, type DragArg } from "./prelude.ts";
import { startTestRun, type TestRun } from "./test-run.ts";

/** Form1 with listBox1 (c_1) and listBox2 (c_2), and the code given. */
function twoLists(code: string): ProjectDoc {
  const p = blankProject();
  let doc: FormDoc = p.forms[0]!.doc;
  doc = addControl(doc, "ListBox", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
  doc = addControl(doc, "ListBox", { rect: { x: 200, y: 10 }, id: "c_2" }).doc;
  return replaceForm(p, "f_1", setCode(doc, code));
}

/** One drag event from listBox1 (c_1), as the runtime sends it: `over` is
 *  the target control's id, "" for the form, null for none. */
function drag(
  run: TestRun,
  kind: DragArg["drag_"],
  serial: number,
  over: string | null,
  extra = {},
): DragArg {
  return {
    drag_: kind,
    serial,
    source: run.ref("c_1"),
    target: over === null ? null : over === "" ? formArg("f_1") : run.ref(over),
    x: 3,
    y: 4,
    ...extra,
  };
}

const MOVE = `import "gui/form" for Form
class Form1 is Form {
  Form_Load() {
    listBox1.options = ["apple", "pear"]
  }
  name_(list) { list == listBox1 ? "listBox1" : list == listBox2 ? "listBox2" : list }
  listBox1_DragStart(e) {
    System.print("start %(name_(e.sender)) at %(e.x),%(e.y), carrying %(name_(e.data))")
    e.data = listBox1.getOption(1)
  }
  listBox2_DragOver(e) {
    System.print("%(e.type) %(e.state) %(name_(e.sender)) with %(e.data)")
    if (e.data is String) e.accept()
  }
  listBox2_Drop(e) {
    System.print("drop %(e.data) on %(name_(e.sender)) at %(e.x),%(e.y)")
    e.sender.addOption(e.data)
  }
  listBox1_DragEnd(e) {
    System.print("end dropped=%(e.dropped) target=%(name_(e.target))")
    if (e.dropped) e.sender.removeOptionAt(1)
  }
}
`;

describe("drag and drop events", () => {
  test("DragStart's data reaches DragOver and Drop; DragEnd hears the drop", async () => {
    const run = await startTestRun(twoLists(MOVE));
    await run.fire("listBox1", "DragStart", drag(run, "start", 1, null));
    await run.fire("listBox2", "DragOver", drag(run, "over", 1, "c_2", { state: "enter" }));
    await run.fire("listBox2", "Drop", drag(run, "drop", 1, "c_2"));
    await run.fire("listBox1", "DragEnd", drag(run, "end", 1, null));
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe(
      "start listBox1 at 3,4, carrying listBox1\nDragOver enter listBox2 with pear\ndrop pear on listBox2 at 3,4\nend dropped=true target=listBox2\n",
    );
    expect(run.get("listBox1", "options")).toBe("apple");
    expect(run.get("listBox2", "options")).toBe("pear");
    // The DragOver told the host it takes the drag (the outline lights up).
    expect(run.drags).toEqual([["accept", 1, true]]);
    run.vm.dispose();
  });

  test("the drag carries the dragged control when DragStart sets nothing", async () => {
    const run = await startTestRun(
      twoLists(`import "gui/form" for Form
import "gui/toolkit" for ListBox
class Form1 is Form {
  listBox2_Drop(e) { System.print("got listBox1: %(e.data == listBox1) (a ListBox: %(e.data is ListBox)), paths %(e.paths)") }
}
`),
    );
    await run.fire("listBox2", "Drop", drag(run, "drop", 4, "c_2"));
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("got listBox1: true (a ListBox: true), paths null\n");
    run.vm.dispose();
  });

  test("a DragOver that does not accept keeps the Drop from running; DragEnd says so", async () => {
    const run = await startTestRun(
      twoLists(`import "gui/form" for Form
class Form1 is Form {
  listBox2_DragOver(e) {}
  listBox2_Drop(e) { System.print("dropped anyway") }
  listBox1_DragEnd(e) { System.print("dropped=%(e.dropped) target=%(e.target)") }
}
`),
    );
    await run.fire("listBox2", "DragOver", drag(run, "over", 2, "c_2", { state: "enter" }));
    await run.fire("listBox2", "Drop", drag(run, "drop", 2, "c_2"));
    await run.fire("listBox1", "DragEnd", drag(run, "end", 2, null));
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("dropped=false target=null\n");
    expect(run.drags).toEqual([["accept", 2, false]]);
    run.vm.dispose();
  });

  test("preventDefault(): in DragOver it accepts, as a browser's does", async () => {
    const run = await startTestRun(
      twoLists(`import "gui/form" for Form
class Form1 is Form {
  listBox2_DragOver(e) { e.preventDefault() }
  listBox2_Drop(e) { System.print("dropped") }
}
`),
    );
    await run.fire("listBox2", "DragOver", drag(run, "over", 5, "c_2", { state: "enter" }));
    await run.fire("listBox2", "Drop", drag(run, "drop", 5, "c_2"));
    expect(run.vm.output()).toBe("dropped\n");
    expect(run.drags).toEqual([["accept", 5, true]]);
    run.vm.dispose();
  });

  test("a new drag forgets the last one's data and acceptances", async () => {
    const run = await startTestRun(twoLists(MOVE));
    await run.fire("listBox1", "DragStart", drag(run, "start", 1, null));
    await run.fire("listBox2", "Drop", drag(run, "drop", 2, "c_2"));
    // Drag 2's DragStart never ran: it carries the dragged control again.
    expect(run.vm.output()).toContain("drop instance of ListBox on listBox2");
    run.vm.dispose();
  });

  test("preventDefault() in DragStart stops the drag", async () => {
    const run = await startTestRun(
      twoLists(`import "gui/form" for Form
class Form1 is Form {
  listBox1_DragStart(e) {
    if (listBox1.selectedIndex == null) e.preventDefault()
  }
}
`),
    );
    await run.fire("listBox1", "DragStart", drag(run, "start", 7, null));
    expect(run.vm.errors()).toEqual([]);
    expect(run.drags).toEqual([["cancel", 7]]);
    run.vm.dispose();
  });

  test("files from Filer: Drop with e.paths (also its data)", async () => {
    const run = await startTestRun(
      twoLists(`import "gui/form" for Form
class Form1 is Form {
  Form_Drop(e) {
    for (path in e.paths) listBox1.addOption(path)
    System.print("%(e.paths.count) on %(e.sender) at %(e.x),%(e.y); data is paths: %(e.data == e.paths)")
  }
}
`),
    );
    await run.fire("Form", "Drop", {
      drag_: "drop",
      serial: 9,
      source: null,
      target: formArg("f_1"),
      x: 9,
      y: 10,
      paths: ["/Home/a.txt", "/Home/b c.txt"],
    } satisfies DragArg);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("2 on Form1 at 9,10; data is paths: true\n");
    expect(run.get("listBox1", "options")).toBe("/Home/a.txt\n/Home/b c.txt");
    run.vm.dispose();
  });

  test("a drag event survives a modal form's loop (its events arrive as JSON)", async () => {
    let p = twoLists(`import "gui/form" for Form
class Form1 is Form {
  listBox1_Click() { Forms.Form2.showDialog() }
}
`);
    p = addForm(p, "f_2").project;
    // Form2's list is its own listBox1 (names belong to their form, M2).
    const two = addControl(p.forms[1]!.doc, "ListBox", { rect: { x: 10, y: 10 }, id: "c_3" });
    p = replaceForm(
      p,
      "f_2",
      setCode(
        two.doc,
        `import "gui/form" for Form
class Form2 is Form {
  listBox1_Drop(e) {
    System.print("dropped mine: %(e.data == listBox1), on mine: %(e.sender == listBox1)")
    this.close()
  }
}
`,
      ),
    );
    const run = await startTestRun(p);
    run.modal("Form2.listBox1", "Drop", {
      drag_: "drop",
      serial: 3,
      source: run.ref("c_3"),
      target: run.ref("c_3"),
      x: 1,
      y: 1,
    } satisfies DragArg);
    await run.fire("listBox1", "Click");
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("dropped mine: true, on mine: true\n");
    run.vm.dispose();
  });
});

describe("drag events through F11's routes: DragEvent is Event", () => {
  test("a shared DragOver/Drop gets the DragEvent unchanged; two parameters get the sender", async () => {
    let p = twoLists(`import "gui/form" for Form
class Form1 is Form {
  anyOver(e) {
    System.print("shared: %(e is Event) %(e.type) %(e.state) on listBox2: %(e.sender == listBox2)")
    e.accept()
  }
  anyDrop(sender, e) { System.print("shared drop %(e is DragEvent) on listBox2: %(sender == listBox2)") }
}
`);
    p = replaceForm(
      p,
      "f_1",
      setHandler(
        setHandler(p.forms[0]!.doc, ["c_1", "c_2"], "DragOver", "anyOver"),
        ["c_2"],
        "Drop",
        "anyDrop",
      ),
    );
    const run = await startTestRun(p);
    await run.fire("listBox1", "DragStart", drag(run, "start", 1, null));
    await run.fire("listBox2", "DragOver", drag(run, "over", 1, "c_2", { state: "enter" }));
    await run.fire("listBox2", "Drop", drag(run, "drop", 1, "c_2"));
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe(
      "shared: true DragOver enter on listBox2: true\nshared drop true on listBox2: true\n",
    );
    // The shared handler's accept() reached the host as a DragOver's would.
    expect(run.drags).toEqual([["accept", 1, true]]);
    run.vm.dispose();
  });
});
