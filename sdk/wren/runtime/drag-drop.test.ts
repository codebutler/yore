// F17 on the toolkit's drag and drop (G1.3c-2d-3): a control's DragStart /
// DragOver / Drop / DragEnd reach the user's handlers on the real Wren VM
// (test-run.ts's host) as their widget's samples — DragStartSample,
// DragOverSample, DropSample, DragEndSample — whose e.source is the control
// the event is on. What a drag carries is the dragged control's dragData
// (e.dragSource is the control); acceptance is AllowDrop, so a Drop always
// runs; files arrive as e.paths; and all of it survives a modal loop.

import { describe, expect, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import { addControl, setCode, setHandler, setProp, type WindowDoc } from "./form-model.ts";
import { addForm, blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";
import { dragging } from "../../gui/internal/drag-drop.ts";
import type { ListView } from "../../gui/lists.ts";

/** The fixtures write their handlers as `button1_Click`; test-wiring.ts
 *  wires them, as the Events panel would. */
const startTestRun: typeof startRun = (p, ...rest) => startRun(wireByName(p), ...rest);

/** Window1 with listView1 (c_1) and listView2 (c_2), and the code given. */
function twoLists(code: string): ProjectDoc {
  const p = blankProject();
  let doc: WindowDoc = p.forms[0].doc;
  doc = addControl(doc, "ListView", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
  doc = addControl(doc, "ListView", { rect: { x: 200, y: 10 }, id: "c_2" }).doc;
  doc = setProp(doc, "c_1", "draggable", true);
  return replaceForm(p, "f_1", setCode(doc, code));
}

const MOVE = `import "gui/toolkit" for Window
import "std/signal" for Signal
class Window1 is Window {
  Window_Load() {
    _one = Signal.new(["apple", "pear"])
    _two = Signal.new([])
    listView1.items(_one)
    listView2.items(_two)
  }
  lists { [_one.value, _two.value] }
  name_(list) { list == listView1 ? "listView1" : list == listView2 ? "listView2" : list }
  listView1_DragStart(e) {
    System.print("start %(name_(e.source)) at %(e.x),%(e.y)")
    listView1.dragData = _one.value[1]
  }
  listView2_DragOver(e) {
    System.print("over %(e.state) %(name_(e.source)) from %(name_(e.dragSource)) with %(e.data)")
  }
  listView2_Drop(e) {
    System.print("drop %(e.data) on %(name_(e.source)) at %(e.x),%(e.y)")
    _two.value = _two.value + [e.data]
  }
  listView1_DragEnd(e) {
    System.print("end dropped=%(e.dropped) target=%(name_(e.target))")
    if (e.dropped) _one.value = [_one.value[0]]
  }
}
`;
describe("drag and drop events", () => {
  test("DragStart sets what the drag carries; DragOver and Drop see it; DragEnd hears the drop", async () => {
    const run = await startTestRun(twoLists(MOVE));
    await run.fire("listView1", "DragStart", { x: 3, y: 4 });
    // What DragStart set is the control's dragData: the toolkit reads it at the drop.
    expect(run.get("listView1", "dragData")).toBe("pear");
    const from = { dragSource: run.ref("listView1"), data: "pear" };
    await run.fire("listView2", "DragOver", { state: "enter", x: 5, y: 6, ...from });
    await run.fire("listView2", "Drop", { x: 5, y: 6, paths: [], ...from });
    await run.fire("listView1", "DragEnd", { dropped: true, target: run.ref("listView2") });
    expect(await run.vm.interpret(`System.print(Windows.Window1.lists)`)).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe(
      "start listView1 at 3,4\nover enter listView2 from listView1 with pear\ndrop pear on listView2 at 5,6\nend dropped=true target=listView2\n[[apple], [pear]]\n",
    );
    expect((run.widget("listView1") as ListView).getRowCount()).toBe(1);
    expect((run.widget("listView2") as ListView).getRowCount()).toBe(1);
    await run.vm.dispose();
  });

  test("a drag with no data: e.data is null, e.dragSource the dragged control", async () => {
    const run = await startTestRun(
      twoLists(`import "gui/toolkit" for Window
import "gui/lists" for ListView
class Window1 is Window {
  listView2_Drop(e) { System.print("from listView1: %(e.dragSource == listView1) (a ListBox: %(e.dragSource is ListView)), data %(e.data), paths %(e.paths)") }
}
`),
    );
    await run.fire("listView2", "Drop", {
      x: 1,
      y: 1,
      dragSource: run.ref("listView1"),
      data: null,
      paths: [],
    });
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("from listView1: true (a ListBox: true), data null, paths []\n");
    await run.vm.dispose();
  });

  test("preventDefault() in DragStart is handled by the ordinary event block", async () => {
    const allowed = await startTestRun(
      twoLists(`import "gui/toolkit" for Window
class Window1 is Window {
  listView1_DragStart(e) {}
}
`),
    );
    await allowed.fire("listView1", "DragStart", { x: 1, y: 1 });
    expect(dragging(allowed.widget("listView1"))).toBe(true);
    allowed.widget("listView1").cancelDrag();
    await allowed.vm.dispose();

    const run = await startTestRun(
      twoLists(`import "gui/toolkit" for Window
class Window1 is Window {
  listView1_DragStart(e) {
    if (listView1.selectedIndex == null) e.preventDefault()
  }
}
`),
    );
    await run.fire("listView1", "DragStart", { x: 1, y: 1, serial: 7 });
    expect(dragging(run.widget("listView1"))).toBe(false);
    expect(run.vm.errors()).toEqual([]);
    await run.vm.dispose();
  });

  test("files from Filer: Drop with e.paths and no drag source", async () => {
    const run = await startTestRun(
      twoLists(`import "gui/toolkit" for Window
import "std/signal" for Signal
class Window1 is Window {
  Window_Load() {
    _files = Signal.new([])
    listView1.items(_files)
  }
  Window_Drop(e) {
    _files.value = _files.value + e.paths
    System.print("%(e.paths.count) on %(e.source) at %(e.x),%(e.y); source %(e.dragSource)")
  }
  files { _files.value }
}
`),
    );
    await run.fire("Window", "Drop", {
      x: 9,
      y: 10,
      dragSource: null,
      data: null,
      paths: ["/Home/a.txt", "/Home/b c.txt"],
    });
    expect(await run.vm.interpret(`System.print(Windows.Window1.files)`)).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe(
      "2 on Window1 at 9,10; source null\n[/Home/a.txt, /Home/b c.txt]\n",
    );
    expect((run.widget("listView1") as ListView).getRowCount()).toBe(2);
    await run.vm.dispose();
  });

  test("a drag event survives a modal form's loop (its events arrive as JSON)", async () => {
    let p = twoLists(`import "gui/toolkit" for Window
class Window1 is Window {
  listView1_Click() { Windows.Window2.showDialog() }
}
`);
    p = addForm(p, "f_2").project;
    // Window2's list is its own listView1 (names belong to their form, M2).
    const two = addControl(p.forms[1].doc, "ListView", { rect: { x: 10, y: 10 }, id: "c_3" });
    p = replaceForm(
      p,
      "f_2",
      setCode(
        two.doc,
        `import "gui/toolkit" for Window
class Window2 is Window {
  listView1_Drop(e) {
    System.print("dropped mine: %(e.dragSource == listView1), on mine: %(e.source == listView1)")
    this.close()
  }
}
`,
      ),
    );
    const run = await startTestRun(p);
    // Window2's controls exist once its dialog has loaded it (its Wren builds
    // them then): the drop is made inside the dialog's loop.
    run.modalDo(() => {
      run.modal("Window2.listView1", "Drop", {
        x: 1,
        y: 1,
        dragSource: run.ref("c_3"),
        data: null,
        paths: [],
      });
    });
    await run.fire("listView1", "Click");
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("dropped mine: true, on mine: true\n");
    await run.vm.dispose();
  });
});

describe("drag events through F11's routes", () => {
  test("a shared DragOver/Drop gets the target's sample; e.source is the target", async () => {
    let p = twoLists(`import "gui/toolkit" for DragOverSample, DropSample, Window
class Window1 is Window {
  anyOver(e) {
    System.print("shared: %(e is DragOverSample) %(e.state) on listView2: %(e.source == listView2)")
  }
  anyDrop(e) { System.print("shared drop %(e is DropSample) on listView2: %(e.source == listView2)") }
}
`);

    p = replaceForm(
      p,
      "f_1",
      setHandler(
        BUILTIN_CONTROLS,
        setHandler(BUILTIN_CONTROLS, p.forms[0].doc, ["c_1", "c_2"], "DragOver", "anyOver"),
        ["c_2"],
        "Drop",
        "anyDrop",
      ),
    );
    const run = await startTestRun(p);
    const from = { dragSource: run.ref("listView1"), data: null };
    await run.fire("listView2", "DragOver", { state: "enter", x: 1, y: 1, ...from });
    await run.fire("listView2", "Drop", { x: 1, y: 1, paths: [], ...from });
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe(
      "shared: true enter on listView2: true\nshared drop true on listView2: true\n",
    );
    await run.vm.dispose();
  });
});
