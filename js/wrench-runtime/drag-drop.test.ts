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

/** Form1 with list1 (c_1) and list2 (c_2), and the code given. */
function twoLists(code: string): ProjectDoc {
  const p = blankProject();
  let doc: FormDoc = p.forms[0]!.doc;
  doc = addControl(doc, "listbox", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
  doc = addControl(doc, "listbox", { rect: { x: 200, y: 10 }, id: "c_2" }).doc;
  return replaceForm(p, "f_1", setCode(doc, code));
}

/** One drag event from list1 (c_1), as the runtime sends it. */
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
    list1.items.add("apple")
    list1.items.add("pear")
  }
  list1_DragStart(e) {
    System.print("start %(e.sender.name) at %(e.x),%(e.y), carrying %(e.data)")
    e.data = list1.items[1]
  }
  list2_DragOver(e) {
    System.print("%(e.type) %(e.state) %(e.sender) with %(e.data)")
    if (e.data is String) e.accept()
  }
  list2_Drop(e) {
    System.print("drop %(e.data) on %(e.sender) at %(e.x),%(e.y)")
    e.sender.items.add(e.data)
  }
  list1_DragEnd(e) {
    System.print("end dropped=%(e.dropped) target=%(e.target)")
    if (e.dropped) e.sender.items.removeAt(1)
  }
}
`;

describe("drag and drop events", () => {
  test("DragStart's data reaches DragOver and Drop; DragEnd hears the drop", async () => {
    const run = await startTestRun(twoLists(MOVE));
    await run.fire("list1", "DragStart", drag("start", 1, null));
    await run.fire("list2", "DragOver", drag("over", 1, "c_2", { state: "enter" }));
    await run.fire("list2", "Drop", drag("drop", 1, "c_2"));
    await run.fire("list1", "DragEnd", drag("end", 1, null));
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe(
      "start list1 at 3,4, carrying list1\nDragOver enter list2 with pear\ndrop pear on list2 at 3,4\nend dropped=true target=list2\n",
    );
    expect(run.get("list1", "items")).toBe("apple");
    expect(run.get("list2", "items")).toBe("pear");
    // The DragOver told the host it takes the drag (the outline lights up).
    expect(run.drags).toEqual([["accept", 1, true]]);
    run.vm.dispose();
  });

  test("the drag carries the dragged control when DragStart sets nothing", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  list2_Drop(e) { System.print("got %(e.data) (a ListBox: %(e.data is ListBox)), paths %(e.paths)") }
}
`),
    );
    await run.fire("list2", "Drop", drag("drop", 4, "c_2"));
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("got list1 (a ListBox: true), paths null\n");
    run.vm.dispose();
  });

  test("a DragOver that does not accept keeps the Drop from running; DragEnd says so", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  list2_DragOver(e) {}
  list2_Drop(e) { System.print("dropped anyway") }
  list1_DragEnd(e) { System.print("dropped=%(e.dropped) target=%(e.target)") }
}
`),
    );
    await run.fire("list2", "DragOver", drag("over", 2, "c_2", { state: "enter" }));
    await run.fire("list2", "Drop", drag("drop", 2, "c_2"));
    await run.fire("list1", "DragEnd", drag("end", 2, null));
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("dropped=false target=null\n");
    expect(run.drags).toEqual([["accept", 2, false]]);
    run.vm.dispose();
  });

  test("preventDefault(): in DragOver it accepts, as a browser's does", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  list2_DragOver(e) { e.preventDefault() }
  list2_Drop(e) { System.print("dropped") }
}
`),
    );
    await run.fire("list2", "DragOver", drag("over", 5, "c_2", { state: "enter" }));
    await run.fire("list2", "Drop", drag("drop", 5, "c_2"));
    expect(run.vm.output()).toBe("dropped\n");
    expect(run.drags).toEqual([["accept", 5, true]]);
    run.vm.dispose();
  });

  test("a new drag forgets the last one's data and acceptances", async () => {
    const run = await startTestRun(twoLists(MOVE));
    await run.fire("list1", "DragStart", drag("start", 1, null));
    await run.fire("list2", "Drop", drag("drop", 2, "c_2"));
    // Drag 2's DragStart never ran: it carries the dragged control again.
    expect(run.vm.output()).toContain("drop list1 on list2");
    run.vm.dispose();
  });

  test("preventDefault() in DragStart stops the drag", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  list1_DragStart(e) {
    if (list1.selectedIndex == null) e.preventDefault()
  }
}
`),
    );
    await run.fire("list1", "DragStart", drag("start", 7, null));
    expect(run.vm.errors()).toEqual([]);
    expect(run.drags).toEqual([["cancel", 7]]);
    run.vm.dispose();
  });

  test("files from Filer: Drop with e.paths (also its data)", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  Form_Drop(e) {
    for (path in e.paths) list1.items.add(path)
    System.print("%(e.paths.count) on %(e.sender.name) at %(e.x),%(e.y); data is paths: %(e.data == e.paths)")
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
    expect(run.get("list1", "items")).toBe("/Home/a.txt\n/Home/b c.txt");
    run.vm.dispose();
  });

  test("a drag event survives a modal form's loop (its events arrive as JSON)", async () => {
    let p = twoLists(`class Form1 is Form {
  list1_Click() { Forms.Form2.showDialog() }
}
`);
    p = addForm(p, "f_2").project;
    // Form2's list is its own list1 (names belong to their form, M2).
    const two = addControl(p.forms[1]!.doc, "listbox", { rect: { x: 10, y: 10 }, id: "c_3" });
    p = replaceForm(
      p,
      "f_2",
      setCode(
        two.doc,
        `class Form2 is Form {
  list1_Drop(e) {
    System.print("dropped %(e.data.name) on %(e.sender.name)")
    this.close()
  }
}
`,
      ),
    );
    const run = await startTestRun(p);
    run.modal("Form2.list1", "Drop", {
      drag_: "drop",
      serial: 3,
      source: controlArg("c_3"),
      target: controlArg("c_3"),
      x: 1,
      y: 1,
    } satisfies DragArg);
    await run.fire("list1", "Click");
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("dropped list1 on list1\n");
    run.vm.dispose();
  });
});

describe("drag events through F11's routes: DragEvent is Event", () => {
  test("a shared DragOver/Drop and an onDrop closure get the DragEvent unchanged", async () => {
    let p = twoLists(`class Form1 is Form {
  Form_Load() {
    list2.onDrop {|e| System.print("closure: %(e is DragEvent) %(e is Event) %(e.type) %(e.data) on %(e.sender)") }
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
    await run.fire("list1", "DragStart", drag("start", 1, null));
    await run.fire("list2", "DragOver", drag("over", 1, "c_2", { state: "enter" }));
    await run.fire("list2", "Drop", drag("drop", 1, "c_2"));
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe(
      "shared: true DragOver enter on list2\nclosure: true true Drop list1 on list2\n",
    );
    // The shared handler's accept() reached the host as a DragOver's would.
    expect(run.drags).toEqual([["accept", 1, true]]);
    run.vm.dispose();
  });

  test("a closure DragOver that does not accept keeps the Drop from running", async () => {
    const run = await startTestRun(
      twoLists(`class Form1 is Form {
  Form_Load() {
    list2.onDragOver {|e| System.print("over, not taking it") }
    list2.onDrop {|e| System.print("dropped!") }
  }
}
`),
    );
    await run.fire("list1", "DragStart", drag("start", 2, null));
    await run.fire("list2", "DragOver", drag("over", 2, "c_2", { state: "enter" }));
    await run.fire("list2", "Drop", drag("drop", 2, "c_2"));
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("over, not taking it\n");
    run.vm.dispose();
  });
});
