// F17: DragStart / DragOver / Drop / DragEnd reach the user's handlers on the
// real Wren VM (test-run.ts's host) as one DragEvent `e` whose sender is the
// control the event is on. The drag carries the dragged control unless
// DragStart sets other data; a target with a DragOver takes only what it
// accept()s; DragEnd hears whether it was dropped; files arrive as e.paths;
// and all of it survives a modal loop.

import { describe, expect, test } from "bun:test";
import { addControl, setCode, setHandler, type FormDoc } from "./form-model.ts";
import { addForm, blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { controlArg, formArg, type DragArg } from "./prelude.ts";
import { startTestRun } from "./test-run.ts";

/** Form1 with List1 (c_1) and List2 (c_2), and the code given. */
function twoLists(code: string): ProjectDoc {
  const p = blankProject();
  let doc: FormDoc = p.forms[0]!.doc;
  doc = addControl(doc, "listbox", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
  doc = addControl(doc, "listbox", { rect: { x: 200, y: 10 }, id: "c_2" }).doc;
  return replaceForm(p, "f_1", setCode(doc, code));
}

/** One drag event from List1 (c_1), as the runtime sends it. */
function drag(kind: DragArg["drag_"], serial: number, over: string | null, extra = {}): DragArg {
  return {
    drag_: kind,
    serial,
    source: controlArg("c_1"),
    target: over === null ? null : over === "" ? formArg("f_1") : controlArg(over),
    x: 3,
    y: 4,
    ...extra,
  };
}

const MOVE = `class Form1 is Form {
  Form_Load() {
    List1.addItem("apple")
    List1.addItem("pear")
  }
  List1_DragStart(e) {
    System.print("start %(e.sender.name) at %(e.x),%(e.y), carrying %(e.data)")
    e.data = List1.item(1)
  }
  List2_DragOver(e) {
    System.print("%(e.type) %(e.state) %(e.sender) with %(e.data)")
    if (e.data is String) e.accept()
  }
  List2_Drop(e) {
    System.print("drop %(e.data) on %(e.sender) at %(e.x),%(e.y)")
    e.sender.addItem(e.data)
  }
  List1_DragEnd(e) {
    System.print("end dropped=%(e.dropped) target=%(e.target)")
    if (e.dropped) e.sender.removeItem(1)
  }
}
`;

describe("drag and drop events", () => {
  test("DragStart's data reaches DragOver and Drop; DragEnd hears the drop", async () => {
    const run = await startTestRun(twoLists(MOVE));
    await run.fire("List1", "DragStart", [drag("start", 1, null)]);
    await run.fire("List2", "DragOver", [drag("over", 1, "c_2", { state: "enter" })]);
    await run.fire("List2", "Drop", [drag("drop", 1, "c_2")]);
    await run.fire("List1", "DragEnd", [drag("end", 1, null)]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe(
      "start List1 at 3,4, carrying List1\nDragOver enter List2 with pear\ndrop pear on List2 at 3,4\nend dropped=true target=List2\n",
    );
    expect(run.get("List1", "list")).toBe("apple");
    expect(run.get("List2", "list")).toBe("pear");
    // The DragOver told the host it takes the drag (the outline lights up).
    expect(run.drags).toEqual([["accept", 1, true]]);
    run.vm.dispose();
  });

  test("the drag carries the dragged control when DragStart sets nothing", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  List2_Drop(e) { System.print("got %(e.data) (a ListBox: %(e.data is ListBox)), paths %(e.paths)") }
}
`),
    );
    await run.fire("List2", "Drop", [drag("drop", 4, "c_2")]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("got List1 (a ListBox: true), paths null\n");
    run.vm.dispose();
  });

  test("a DragOver that does not accept keeps the Drop from running; DragEnd says so", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  List2_DragOver(e) {}
  List2_Drop(e) { System.print("dropped anyway") }
  List1_DragEnd(e) { System.print("dropped=%(e.dropped) target=%(e.target)") }
}
`),
    );
    await run.fire("List2", "DragOver", [drag("over", 2, "c_2", { state: "enter" })]);
    await run.fire("List2", "Drop", [drag("drop", 2, "c_2")]);
    await run.fire("List1", "DragEnd", [drag("end", 2, null)]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("dropped=false target=null\n");
    expect(run.drags).toEqual([["accept", 2, false]]);
    run.vm.dispose();
  });

  test("preventDefault(): in DragOver it accepts, as a browser's does", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  List2_DragOver(e) { e.preventDefault() }
  List2_Drop(e) { System.print("dropped") }
}
`),
    );
    await run.fire("List2", "DragOver", [drag("over", 5, "c_2", { state: "enter" })]);
    await run.fire("List2", "Drop", [drag("drop", 5, "c_2")]);
    expect(run.vm.output()).toBe("dropped\n");
    expect(run.drags).toEqual([["accept", 5, true]]);
    run.vm.dispose();
  });

  test("a new drag forgets the last one's data and acceptances", async () => {
    const run = await startTestRun(twoLists(MOVE));
    await run.fire("List1", "DragStart", [drag("start", 1, null)]);
    await run.fire("List2", "Drop", [drag("drop", 2, "c_2")]);
    // Drag 2's DragStart never ran: it carries the dragged control again.
    expect(run.vm.output()).toContain("drop List1 on List2");
    run.vm.dispose();
  });

  test("preventDefault() in DragStart stops the drag", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  List1_DragStart(e) {
    if (List1.listIndex < 0) e.preventDefault()
  }
}
`),
    );
    await run.fire("List1", "DragStart", [drag("start", 7, null)]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.drags).toEqual([["cancel", 7]]);
    run.vm.dispose();
  });

  test("files from Filer: Drop with e.paths (also its data)", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  Form_Drop(e) {
    for (path in e.paths) List1.addItem(path)
    System.print("%(e.paths.count) on %(e.sender.name) at %(e.x),%(e.y); data is paths: %(e.data == e.paths)")
  }
}
`),
    );
    await run.fire("Form", "Drop", [
      {
        drag_: "drop",
        serial: 9,
        source: null,
        target: formArg("f_1"),
        x: 9,
        y: 10,
        paths: ["/Home/a.txt", "/Home/b c.txt"],
      } satisfies DragArg,
    ]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("2 on Form1 at 9,10; data is paths: true\n");
    expect(run.get("List1", "list")).toBe("/Home/a.txt\n/Home/b c.txt");
    run.vm.dispose();
  });

  test("a drag event survives a modal form's loop (its events arrive as JSON)", async () => {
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
  List3_Drop(e) {
    System.print("dropped %(e.data.name) on %(e.sender.name)")
    this.hide()
  }
}
`,
      ),
    );
    const run = await startTestRun(p);
    run.modal("List3", "Drop", [
      {
        drag_: "drop",
        serial: 3,
        source: controlArg("c_3"),
        target: controlArg("c_3"),
        x: 1,
        y: 1,
      } satisfies DragArg,
    ]);
    await run.fire("List1", "Click");
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("dropped List3 on List3\n");
    run.vm.dispose();
  });
});

describe("drag events through F11's routes: DragEvent is Event", () => {
  test("a shared DragOver/Drop and an onDrop closure get the DragEvent unchanged", async () => {
    let p = twoLists(`class Form1 is Form {
  Form_Load() {
    List2.onDrop {|e| System.print("closure: %(e is DragEvent) %(e is Event) %(e.type) %(e.data) on %(e.sender)") }
  }
  anyOver(e) {
    System.print("shared: %(e is Event) %(e.type) %(e.state) on %(e.sender)")
    e.accept()
  }
  anyDrop(e) { System.print("shared drop %(e.data) on %(e.sender)") }
}
`);
    p = replaceForm(
      p,
      "f_1",
      setHandler(
        setHandler(p.forms[0]!.doc, ["c_1", "c_2"], "DragOver", "anyOver"),
        ["c_1"],
        "Drop",
        "anyDrop",
      ),
    );
    const run = await startTestRun(p);
    await run.fire("List1", "DragStart", [drag("start", 1, null)]);
    await run.fire("List2", "DragOver", [drag("over", 1, "c_2", { state: "enter" })]);
    await run.fire("List2", "Drop", [drag("drop", 1, "c_2")]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe(
      "shared: true DragOver enter on List2\nclosure: true true Drop List1 on List2\n",
    );
    // The shared handler's accept() reached the host as a DragOver's would.
    expect(run.drags).toEqual([["accept", 1, true]]);
    run.vm.dispose();
  });

  test("a closure DragOver that does not accept keeps the Drop from running", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  Form_Load() {
    List2.onDragOver {|e| System.print("over, not taking it") }
    List2.onDrop {|e| System.print("dropped!") }
  }
}
`),
    );
    await run.fire("List1", "DragStart", [drag("start", 2, null)]);
    await run.fire("List2", "DragOver", [drag("over", 2, "c_2", { state: "enter" })]);
    await run.fire("List2", "Drop", [drag("drop", 2, "c_2")]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("over, not taking it\n");
    run.vm.dispose();
  });
});
