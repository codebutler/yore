import { required as requireFixture } from "../../std/testing/required.ts";
// The Repeater control (F16 § 6): its template controls are not form
// members, the generated base class drives its rows from Items and links
// Selected, and on the VM a row is built per item (kept by identity), a
// row's handler gets the row's item, a linked row writes its cell, and the
// rows go with the form.

import { describe, expect, spyOn, test } from "bun:test";
import { Repeater } from "../../gui/internal/widgets/repeater.ts";
import { readFileSync } from "node:fs";
import {
  addForm,
  addUserControl,
  parseProject,
  replaceForm,
  type ProjectDoc,
} from "./project-model.ts";
import { addControl, blankForm, setCode, setBind } from "./form-model.ts";
import { startTestRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";
import { templateExtent, templateMap } from "./repeater-model.ts";
import { buildClassSource, ownControls, rowControls } from "./control-source.ts";
import { controlMetadata } from "./controls/metadata.ts";
import { RepeaterDesign } from "../generated/designer/Repeater.ts";
import { bootFormParts, formBaseSource, formObjects, formRepeaters } from "./prelude.ts";

const SAMPLES = new URL("../../../test-fixtures/wrench/", import.meta.url);
const todoForm = (): ProjectDoc =>
  parseProject(readFileSync(new URL("todo-form.wrench", SAMPLES), "utf8"));

describe("the model", () => {
  test("template controls belong to their Repeater, size one row, and leave the form's build", () => {
    const doc = todoForm().forms[0].doc;
    expect([...templateMap(doc.controls)]).toEqual([
      ["c_done", "c_list"],
      ["c_remove", "c_list"],
    ]);
    const list = requireFixture(
      doc.controls.find((c) => c.id === "c_list"),
      'repeater.test.ts:34: expected doc.controls.find((c) => c.id === "c_list")',
    );
    expect(templateExtent(doc.controls, list)).toEqual({ width: 340, height: 24 });
    expect(ownControls(doc.controls).map((c) => c.id)).toEqual([
      "c_entry",
      "c_list",
      "c_status",
      "c_clear",
    ]);
    const row = rowControls(doc.controls, list);
    expect(row.size).toEqual({ width: 340, height: 24 });
    expect(row.controls.map((c) => [c.id, c.parent ?? null, c.x, c.y])).toEqual([
      ["c_done", null, 0, 0],
      ["c_remove", null, 260, 0],
    ]);
    // A row keeps the template's wiring and bindings.
    expect(row.controls[1].handlers).toEqual({ Click: "removeClick" });
    expect(row.controls[0].binds).toEqual({
      checked: { formula: "item.done", twoWay: true },
      text: { formula: "item.text" },
    });
  });
});

describe("a row template is a declaration, not a name", () => {
  test("a row template on a control that declares @wren-template but is not named Repeater", () => {
    // A toolkit subclass under another name inherits the declaration: its
    // designer metadata carries the template, and that alone makes it hold
    // a row template (no type name is consulted).
    const feed = { ...RepeaterDesign, widget: "Feed" };
    const meta = controlMetadata(feed);
    expect(meta.repeats).toBe(true);
    expect(meta.props.map((p) => p.label)).toEqual<unknown>(
      expect.arrayContaining(["Items", "Selected"]),
    );
    const { template: _, ...plain } = RepeaterDesign;
    expect(controlMetadata(plain).repeats).toBeUndefined();
    expect(controlMetadata(plain).props.map((p) => p.label)).not.toContain("Items");
    const doc = todoForm().forms[0].doc;
    const controls = doc.controls.map((c) => (c.id === "c_list" ? { ...c, type: "Feed" } : c));
    const isTemplate = (type: string) => type === "Feed";
    expect([...templateMap(controls, isTemplate)]).toEqual([
      ["c_done", "c_list"],
      ["c_remove", "c_list"],
    ]);
    // By default the generated metadata decides: a "Feed" no widget declares
    // holds no template, and the Repeater does.
    expect([...templateMap(controls)]).toEqual([]);
  });
});

describe("the generated base class", () => {
  test("template controls are no getters; bindings_ drives the rows; rowBindings_ binds a row's controls over item", () => {
    const doc = todoForm().forms[0].doc;
    expect(formObjects(doc).map((o) => o.name)).toEqual(["entry", "list", "status", "clearButton"]);
    const repeaters = formRepeaters(doc.controls);
    expect(repeaters).toEqual([
      {
        id: "c_list",
        name: "list",
        members: { items: "items", selected: "selectedItem" },
        items: "todos",
        selected: null,
        rows: [
          {
            id: "c_done",
            key: "checked",
            control: "doneBox",
            setter: "checked",
            label: "list.doneBox.Checked",
            formula: "item.done",
            twoWay: true,
            default: false,
          },
          {
            id: "c_done",
            key: "text",
            control: "doneBox",
            setter: "text",
            label: "list.doneBox.Text",
            formula: "item.text",
            twoWay: false,
            default: "",
          },
        ],
        rowSize: 24,
        defaultRow: false,
      },
    ]);
    const source = formBaseSource({
      id: "f_1",
      name: "TodoForm",
      handlers: [],
      ...bootFormParts(doc),
    });
    // The rows follow Items through the generated `items` member (the
    // widget's @wren-template), each built by the form's controls class
    // (control-source.ts) as the Repeater shows it; 24 is the template's
    // row height.
    expect(source).toContain("this.list.estimatedRowSize(24)");
    expect(source).toContain(
      'this.list.items(Fn.new { WrenchBind_.rows_(Fn.new { todos }, "list.Items", "c_list") }) {|item, index| TodoForm__Build_.row_c__list_(this, item, index) }',
    );
    expect(source).not.toContain("wrench.rows");
    expect(source).toContain("rowBindings_(id, row, item, rowAt_) {");
    expect(source).toContain(
      'WrenchBind_.link_(row["doneBox"], "checked", "list.doneBox.Checked", Fn.new { item.done }, Fn.new {|w, cell| w.linkChecked(cell) }, Fn.new {|w| w.checked = false }, fid_, ["c_done", "checked"])',
    );
    expect(source).toContain(
      'row["doneBox"].text = Signal.computed(Fn.new { WrenchBind_.read_(Fn.new { item.text }, "", "list.doneBox.Text", fid_, ["c_done", "text"]) }, "list.doneBox.Text")',
    );
    expect(source).not.toContain("doneBox { WrenchWindows_.own_");
  });
});

describe("on the VM: Todo (Form)", () => {
  test("rows follow Items by identity; a linked row writes its cell; a row's handler gets its item; the rows end with the form", async () => {
    const run = await startTestRun(todoForm());
    try {
      expect(run.vm.errors()).toEqual([]);
      expect(run.rows("list")).toEqual([]);
      expect(run.get("status", "text")).toBe("0 things left");
      expect(run.get("clearButton", "enabled")).toBe(false);
      const add = async (text: string) => {
        run.type("entry", "value", text);
        await run.fire("entry", "KeyDown", { key: "Enter" });
      };
      await add("Write the Repeater");
      await add("Bind its rows");
      await add("Ship Todo (Form)");
      expect(run.vm.errors()).toEqual([]);
      let rows = run.rows("list");
      expect(rows.length).toBe(3);
      expect(rows.map((r) => run.get(r.doneBox, "text"))).toEqual([
        "Write the Repeater",
        "Bind its rows",
        "Ship Todo (Form)",
      ]);
      expect(run.get("entry", "value")).toBe("");
      expect(run.get("status", "text")).toBe("3 things left");
      // A real click on a row's checkbox: the link writes the item's cell,
      // the tray Computed and the rows bound to it follow.
      const first = rows[0];
      await run.click(first.doneBox);
      expect(run.get(first.doneBox, "checked")).toBe(true);
      await run.vm.interpret("System.print(Windows.TodoForm.todos.value[0].done.value)");
      await run.settled();
      expect(run.vm.output()).toContain("true");
      expect(run.get("status", "text")).toBe("2 things left");
      expect(run.get("clearButton", "enabled")).toBe(true);
      // The cell drives the row too.
      await run.vm.interpret("Windows.TodoForm.todos.value[0].done.set(false)");
      await run.settled();
      expect(run.get(first.doneBox, "checked")).toBe(false);
      expect(run.get("status", "text")).toBe("3 things left");
      // A row's Remove: the handler gets the row's item (F16 § 6.4); the
      // other rows keep their widgets (same ids).
      await run.fire(rows[1].removeButton, "Click");
      expect(run.vm.errors()).toEqual([]);
      rows = run.rows("list");
      expect(rows.map((r) => run.get(r.doneBox, "text"))).toEqual([
        "Write the Repeater",
        "Ship Todo (Form)",
      ]);
      expect(rows[0].doneBox).toBe(first.doneBox);
      // Clear Done removes the ticked rows.
      await run.click(rows[1].doneBox);
      await run.fire("clearButton", "Click");
      expect(run.rows("list").map((r) => run.get(r.doneBox, "text"))).toEqual([
        "Write the Repeater",
      ]);
      expect(run.get("status", "text")).toBe("1 thing left");
      expect(run.get("clearButton", "enabled")).toBe(false);
      // Unload: the rows' bindings and widgets go with the form.
      await run.vm.interpret("Windows.TodoForm.close()");
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("5000 items build only the rows in view; one toggle touches one row", async () => {
    const run = await startTestRun(todoForm(), { rowsDebug: true });
    try {
      const t0 = performance.now();
      await run.vm.interpret(
        'Windows.TodoForm.todos.set((1..5000).map {|i| Todo.new("Item %(i)") }.toList)',
      );
      await run.settled();
      const built = performance.now() - t0;
      expect(run.vm.errors()).toEqual([]);
      // yore.wrench.rowsDebug: the list has 5000 rows, and only the ones in
      // view (the Repeater's window, a screenful plus a few) are built.
      const output = run.vm.output();
      expect(output).toContain("[wrench-rows] c_list: 5000 rows,");
      const builds = output.match(/\[wrench-rows\] c_list: row \d+ built/g) ?? [];
      expect(builds.length).toBeGreaterThan(0);
      expect(builds.length).toBeLessThan(40);
      const rows = run.rows("list");
      expect(rows.length).toBe(builds.length);
      expect(
        run.get(
          requireFixture(requireFixture(rows[3], "fourth visible row").doneBox, "row checkbox"),
          "text",
        ),
      ).toBe("Item 4");
      expect(run.get("status", "text")).toBe("5000 things left");
      run.vm.reset();
      const t1 = performance.now();
      await run.vm.interpret("Windows.TodoForm.todos.value[3].done.set(true)");
      await run.settled();
      const toggled = performance.now() - t1;
      expect(
        run.get(
          requireFixture(requireFixture(rows[3], "fourth visible row").doneBox, "row checkbox"),
          "checked",
        ),
      ).toBe(true);
      expect(run.get("status", "text")).toBe("4999 things left");
      // The toggle changes a cell, not the list: no row is built again.
      expect(run.vm.output()).not.toContain("built in");
      expect(requireFixture(run.rows("list")[3], "fourth visible row after toggle").doneBox).toBe(
        requireFixture(requireFixture(rows[3], "fourth visible row").doneBox, "row checkbox"),
      );
      console.log(
        `[repeater] 5000 items: ${String(builds.length)} rows built, ${built.toFixed(0)} ms; one toggle ${toggled.toFixed(1)} ms`,
      );
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("rows on request", () => {
  test("a place that holds another item is rebuilt once: its old content goes", async () => {
    const run = await startTestRun(todoForm());
    try {
      await run.vm.interpret(
        'Windows.TodoForm.todos.set(["a", "b", "c"].map {|t| Todo.new(t) }.toList)',
      );
      await run.settled();
      const before = run.rows("list");
      await run.vm.interpret(
        'var l = Windows.TodoForm.todos.value.toList\nl[1] = Todo.new("x")\nWindows.TodoForm.todos.set(l)',
      );
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      const after = run.rows("list");
      expect(
        after.map((r) => run.get(requireFixture(r.doneBox, "expected r.doneBox"), "text")),
      ).toEqual(["a", "x", "c"]);
      // The places that kept their item kept their row; the other holds
      // one row's controls, the new ones.
      expect(after[0].doneBox).toBe(
        requireFixture(before[0].doneBox, "repeater.test.ts:291: expected before[0]!.doneBox"),
      );
      expect(after[1].doneBox).not.toBe(
        requireFixture(before[1].doneBox, "repeater.test.ts:292: expected before[1]!.doneBox"),
      );
      const shell = (
        run.widget("list") as unknown as { getRowWidgets(): { childNodes: unknown[] }[] }
      ).getRowWidgets()[1];
      expect(shell.childNodes.length).toBe(1);
    } finally {
      await run.vm.dispose();
    }
  });

  test("a Repeater scrolls its own rows: the form does not clip it", () => {
    const doc = requireFixture(todoForm().forms[0], "expected todoForm().forms[0]").doc;
    const source = buildClassSource({
      name: "TodoForm",
      kind: "form",
      controls: doc.controls,
      frame: { width: doc.form.width, height: doc.form.height },
      backColor: null,
    });
    const line = requireFixture(
      source.split("\n").find((l) => /WrenchW?Repeater_?\.new\(/.test(l)),
      'expected source.split("\\n").find((l) => /WrenchW?Repeater_?\\.new\\(/.test(l))',
    );
    expect(line).toBeDefined();
    expect(line).not.toContain('overflow("hidden")');
    // Another container (the form's own Box) still clips what is placed in it.
    expect(source).toContain('overflow("hidden")');
  });
});

describe("a change in one place sends only its keys", () => {
  test("an append or a removal splices the widget's keys; the first fill sends them whole", async () => {
    const whole = spyOn(Repeater.prototype, "rowKeys");
    const splice = spyOn(Repeater.prototype, "spliceRowKeys");
    const run = await startTestRun(todoForm());
    try {
      await run.vm.interpret(
        'Windows.TodoForm.todos.set(["a", "b", "c"].map {|t| Todo.new(t) }.toList)',
      );
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      const wholeBefore = whole.mock.calls.length;
      splice.mockClear();
      // An append: one key crosses, not four.
      await run.vm.interpret(
        'Windows.TodoForm.todos.set(Windows.TodoForm.todos.value + [Todo.new("d")])',
      );
      await run.settled();
      expect(whole.mock.calls.length).toBe(wholeBefore);
      expect(splice.mock.calls.map((c) => [c[0], c[1], c[2].length])).toEqual([[3, 0, 1]]);
      // A removal in the middle: two keys go at 1, none come.
      await run.vm.interpret(
        "Windows.TodoForm.todos.set([Windows.TodoForm.todos.value[0], Windows.TodoForm.todos.value[3]])",
      );
      await run.settled();
      expect(splice.mock.calls.at(-1)?.slice(0, 2)).toEqual([1, 2]);
      expect(run.rows("list").map((r) => run.get(r.doneBox, "text"))).toEqual(["a", "d"]);
      // Nothing changed: nothing crosses.
      const calls = splice.mock.calls.length + whole.mock.calls.length;
      await run.vm.interpret("Windows.TodoForm.todos.set(Windows.TodoForm.todos.value[0..-1])");
      await run.settled();
      expect(splice.mock.calls.length + whole.mock.calls.length).toBe(calls);
      expect(run.vm.errors()).toEqual([]);
    } finally {
      whole.mockRestore();
      splice.mockRestore();
      await run.vm.dispose();
    }
  });
});

describe("an item that appears more than once", () => {
  test("each occurrence keeps its own row when Items changes", async () => {
    const run = await startTestRun(todoForm());
    try {
      await run.vm.interpret('var t = Todo.new("twice")\nWindows.TodoForm.todos.set([t, t])');
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      const before = run.rows("list");
      expect(before.length).toBe(2);
      await run.vm.interpret(
        'Windows.TodoForm.todos.set(Windows.TodoForm.todos.value + [Todo.new("once")])',
      );
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      const after = run.rows("list");
      expect(after.map((r) => run.get(r.doneBox, "text"))).toEqual(["twice", "twice", "once"]);
      // The two rows it had are the same widgets.
      expect(after.slice(0, 2).map((r) => r.doneBox)).toEqual(before.map((r) => r.doneBox));
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("Selected and Selectable (F16 § 6.1)", () => {
  /** Todo (Form) with the list Selectable and its Selected linked to a tray cell. */
  const selectable = async (): Promise<ProjectDoc> => {
    const { setBind, setProp } = await import("./form-model.ts");
    const { replaceForm } = await import("./project-model.ts");
    const p = todoForm();
    let doc = p.forms[0].doc;
    doc = setProp(doc, "c_list", "rowsSelectable", true);
    doc = setBind(doc, "c_list", "selected", { formula: "picked", twoWay: true });
    doc = {
      ...doc,
      tray: [
        ...(doc.tray ?? []),
        { id: "t_picked", kind: "Signal", name: "picked", type: "Todo", value: "null", props: {} },
      ],
    };
    return replaceForm(p, "f_1", doc);
  };

  test("the cell picks the row holding its item; a pick writes the row's item; a picked item that leaves clears the cell", async () => {
    const run = await startTestRun(await selectable());
    try {
      await run.vm.interpret(
        'Windows.TodoForm.todos.set(["a", "b", "c"].map {|t| Todo.new(t) }.toList)',
      );
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(run.get("list", "selectedIndex")).toBeNull();
      // Code sets the cell: the row is picked.
      await run.vm.interpret("Windows.TodoForm.picked.set(Windows.TodoForm.todos.value[1])");
      await run.settled();
      expect(run.get("list", "selectedIndex")).toBe(1);
      // A press on a row (the widget's own pick) writes the cell.
      const rows = run.rows("list");
      await run.fire(rows[2].doneBox, "MouseDown", { x: 1, y: 1 });
      await run.vm.interpret("System.print(Windows.TodoForm.picked.value.text.value)");
      await run.settled();
      expect(run.vm.output().trim().split("\n").at(-1)).toBe("c");
      // An item before the picked one goes: the pick moves with its item.
      await run.vm.interpret(
        'Windows.TodoForm.todos.set(Windows.TodoForm.todos.value.where {|t| t.text.value != "a" }.toList)',
      );
      await run.settled();
      expect(run.get("list", "selectedIndex")).toBe(1);
      await run.vm.interpret("System.print(Windows.TodoForm.picked.value.text.value)");
      await run.settled();
      expect(run.vm.output().trim().split("\n").at(-1)).toBe("c");
      // The picked item goes: the pick, and the cell, clear.
      await run.vm.interpret(
        'Windows.TodoForm.todos.set(Windows.TodoForm.todos.value.where {|t| t.text.value != "c" }.toList)',
      );
      await run.settled();
      await run.vm.interpret("System.print(Windows.TodoForm.picked.value == null)");
      await run.settled();
      expect(run.vm.output().trim().split("\n").at(-1)).toBe("true");
      expect(run.get("list", "selectedIndex")).toBeNull();
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("a check write of the value it has (the kernel early-out)", () => {
  test("a handler that writes a box back to its old value still vetoes the user's toggle", async () => {
    const { addControl, blankForm, setCode, setHandler } = await import("./form-model.ts");
    const { blankProject, replaceForm } = await import("./project-model.ts");
    const { BUILTIN_CONTROLS } = await import("./controls/registry.ts");
    let doc = blankForm();
    doc = addControl(doc, "Checkbox", { rect: { x: 10, y: 10 }, id: "c_box", name: "box" }).doc;
    doc = setHandler(BUILTIN_CONTROLS, doc, ["c_box"], "Change", "refuse");
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  refuse(e) {
    System.print("change: %(box.checked)")
    box.checked = false
  }
}
`,
    );
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    try {
      expect(run.get("box", "checked")).toBe(false);
      await run.click("box");
      expect(run.vm.output()).toBe("change: true\n");
      expect(run.get("box", "checked")).toBe(false);
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("a row belongs to the form its Repeater is on", () => {
  test("a row another form's Load added keeps its events after that form closes", async () => {
    // Window2's Load adds an item to TodoForm's list, then Window2 closes: the
    // row's Remove is TodoForm's and still removes it.
    let p = todoForm();
    p = addForm(p, "f_2").project;
    const other = p.forms[1].doc.form.name;
    p = replaceForm(
      p,
      "f_2",
      setCode(
        p.forms[1].doc,
        `import "gui/toolkit" for Window
class ${other} is Window {
  Window_Load(e) {
    Windows.TodoForm.todos.set(Windows.TodoForm.todos.value + [Todo.new("From Window2")])
  }
}
`,
      ),
    );
    const run = await startTestRun(wireByName(p));
    try {
      const shown = await run.vm.interpret(`Windows.${other}.show()\nWindows.${other}.close()`);
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(shown).toBe(0);
      expect(run.loaded()).toEqual(["TodoForm"]);
      const rows = run.rows("list");
      expect(rows.length).toBe(1);
      expect(await run.fire(rows[0].removeButton, "Click")).toBe(0);
      expect(run.vm.errors()).toEqual([]);
      expect(run.rows("list")).toEqual([]);
      expect(run.get("status", "text")).toBe("0 things left");
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("Items a formula computes afresh", () => {
  test("a row's handler gets its item's place, though every run makes new items", async () => {
    // Items is a fresh list of fresh objects each time it runs: a row's index
    // is its place in the list its rows were made from.
    let p = todoForm();
    const doc = p.forms[0].doc;
    p = replaceForm(
      p,
      "f_1",
      setCode(
        setBind(doc, "c_list", "items", {
          formula: 'todos.value.map {|t| Todo.new(t.text.value + "!") }.toList',
        }),
        doc.code.replace(
          "removeClick(e as PressSample(of Button), item as Todo) {",
          'removeClick(e as PressSample(of Button), item as Todo, index) {\n    System.print("index %(index)")',
        ),
      ),
    );
    const run = await startTestRun(p);
    try {
      expect(
        await run.vm.interpret('Windows.TodoForm.todos.set([Todo.new("a"), Todo.new("b")])'),
      ).toBe(0);
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      const rows = run.rows("list");
      expect(rows.map((r) => run.get(r.doneBox, "text"))).toEqual(["a!", "b!"]);
      expect(await run.fire(rows[1].removeButton, "Click")).toBe(0);
      expect(run.vm.output()).toContain("index 1\n");
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("a UserControl's control belongs to the form the UserControl is on", () => {
  test("a block another form's Load gave it outlives that form", async () => {
    // The UserControl's own controls carry "<form>/<placing id>/<id>": the
    // block Window2's Load hands the part's button is Window1's, so it still
    // runs once Window2 has closed (a UserControl has no bound rows, so
    // this is how its controls meet another form).
    let p = addUserControl(todoForm(), "u_part").project;
    const unit = requireFixture(
      p.userControls.find((u) => u.id === "u_part"),
      'repeater.test.ts:412: expected p.userControls.find((u) => u.id === "u_part")',
    );
    let partDoc = addControl(unit.doc, "Button", {
      rect: { x: 0, y: 0 },
      id: "c_b",
      name: "button",
    }).doc;
    partDoc = setCode(
      partDoc,
      `class ${unit.doc.form.name} is UserControl {
  wire() { button.onClick {|e| System.print("clicked") } }
}
`,
    );
    p = {
      ...p,
      userControls: p.userControls.map((u) => (u.id === "u_part" ? { ...u, doc: partDoc } : u)),
    };
    let host = addControl(blankForm(), unit.doc.form.name, {
      rect: { x: 0, y: 0 },
      id: "c_part",
      name: "part",
    }).doc;
    host = setCode(host, 'import "gui/toolkit" for Window\nclass Window1 is Window {\n}\n');
    p = replaceForm(p, "f_1", host);
    p = addForm(p, "f_2").project;
    const other = p.forms[1].doc.form.name;
    p = replaceForm(
      p,
      "f_2",
      setCode(
        p.forms[1].doc,
        `import "gui/toolkit" for Window
class ${other} is Window {
  Window_Load(e) { Windows.Window1.part.wire() }
}
`,
      ),
    );
    const run = await startTestRun(wireByName(p));
    try {
      const shown = await run.vm.interpret(`Windows.${other}.show()\nWindows.${other}.close()`);
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(shown).toBe(0);
      expect(run.loaded()).toEqual(["Window1"]);
      expect(await run.fire("c_part/c_b", "Click")).toBe(0);
      expect(run.vm.errors()).toEqual([]);
      expect(run.vm.output()).toBe("clicked\n");
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("a row's index follows the row", () => {
  test("a kept row's index formula and its handler's index follow an insert above", async () => {
    let p = todoForm();
    const doc = p.forms[0].doc;
    p = replaceForm(
      p,
      "f_1",
      setCode(
        setBind(doc, "c_done", "text", { formula: '"%(index + 1). %(item.text.value)"' }),
        doc.code.replace(
          "removeClick(e as PressSample(of Button), item as Todo) {",
          'removeClick(e as PressSample(of Button), item as Todo, index) {\n    System.print("index %(index)")\n    return',
        ),
      ),
    );
    const run = await startTestRun(p);
    try {
      await run.vm.interpret('Windows.TodoForm.todos.set([Todo.new("a"), Todo.new("b")])');
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      const before = run.rows("list");
      expect(
        before.map((r) =>
          run.get(requireFixture(r.doneBox, "repeater.test.ts:602: expected r.doneBox"), "text"),
        ),
      ).toEqual(["1. a", "2. b"]);
      await run.vm.interpret(
        'Windows.TodoForm.todos.set([Todo.new("z")] + Windows.TodoForm.todos.value)',
      );
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      const after = run.rows("list");
      expect(
        after.map((r) =>
          run.get(requireFixture(r.doneBox, "repeater.test.ts:609: expected r.doneBox"), "text"),
        ),
      ).toEqual(["1. z", "2. a", "3. b"]);
      // b's row was kept (same control), and now reads its new place.
      expect(after[2].doneBox).toBe(
        requireFixture(before[1].doneBox, "repeater.test.ts:611: expected before[1]!.doneBox"),
      );
      expect(
        await run.fire(
          requireFixture(
            after[2].removeButton,
            "repeater.test.ts:612: expected after[2]!.removeButton",
          ),
          "Click",
        ),
      ).toBe(0);
      expect(run.vm.output()).toContain("index 2\n");
    } finally {
      await run.vm.dispose();
    }
  });
});
