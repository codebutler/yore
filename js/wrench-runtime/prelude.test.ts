import { describe, expect, test } from "bun:test";
import { createTestVM } from "../wren/test-vm.ts";
import { CONTROL_TYPES } from "./controls/registry.ts";
import {
  bootClassSource,
  bootSource,
  closeFormSource,
  completionSymbols,
  controlArg,
  eventObjects,
  eventSource,
  eventTuple,
  handlerWarnings,
  preludeSource,
  startSource,
  type BootHandler,
} from "./prelude.ts";
import { addControl, setCode } from "./form-model.ts";
import { addForm, blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { startTestRun } from "./test-run.ts";

const CONTROLS = [
  { id: "c_btn", name: "button1", type: "button" },
  { id: "c_txt", name: "text1", type: "textbox" },
  { id: "c_lbl", name: "label1", type: "label" },
  { id: "c_lst", name: "list1", type: "listbox" },
];
const FORMS = [{ id: "f_1", name: "Form1", controls: CONTROLS }];

/** One form's boot: its run class and instance. */
function boot1(userConstructor = false, handlers: BootHandler[] = []): string {
  return bootSource([{ id: "f_1", name: "Form1", userConstructor, handlers, objects: CONTROLS }]);
}

/** Form1 with button1, text1, label1 and list1, running `code` — booted the
 *  way runtime.ts boots it, over test-run's host (the real controls). */
function project(code: string): ProjectDoc {
  let p = blankProject();
  let doc = p.forms[0]!.doc;
  for (const c of CONTROLS) doc = addControl(doc, c.type, { rect: { x: 10, y: 10 }, id: c.id }).doc;
  p = replaceForm(p, "f_1", setCode(doc, code));
  return p;
}

describe("prelude source", () => {
  test("one class per type (plain names); every control kept by id, no module variable", () => {
    const src = preludeSource(FORMS);
    for (const kind of CONTROL_TYPES)
      expect(src).toMatch(new RegExp(`class ${kind.label} is (Visual)?Control \\{`));
    expect(src).toContain(
      'WrenchForms_.keep_("c_btn", Button.new_("c_btn").bind_("button1", "f_1"))',
    );
    expect(src).toContain(
      'WrenchForms_.keep_("c_txt", TextBox.new_("c_txt").bind_("text1", "f_1"))',
    );
    // Controls belong to their form (M2): no module-level name.
    expect(src).not.toMatch(/^var /m);
    // `this` is the form: there is no Me.
    expect(src).not.toMatch(/\bvar Me\b/);
    expect(src).toContain("class Form {");
    expect(src).toContain("class KeyEvent is Event {");
    expect(src).toContain("class MouseEvent is Event {");
    // Each form by name: `Forms.Form1`.
    expect(src).toContain('class Forms {\n  static Form1 { WrenchForms_.byId_("f_1") }\n}');
  });

  test("accessors come from the descriptors (one source)", () => {
    const src = preludeSource(FORMS);
    const classOf = (name: string) => {
      const at = src.indexOf(`class ${name} `);
      return src.slice(at, src.indexOf("\n}\n", at));
    };
    const textboxClass = classOf("TextBox");
    // A generated accessor over the generic bridge; the setter checks nothing
    // for text (any value is taken as its text).
    expect(textboxClass).toContain('  text { Host.callJSON("textbox.text", {"self": id_}) }');
    expect(textboxClass).toContain("  text=(value) {");
    expect(textboxClass).toContain('if (!["left", "right", "center"].contains(value))');
    // Tag holds any value: a VM member on Control, not over the bridge.
    expect(textboxClass).not.toContain("tag");
    expect(classOf("Control")).toContain("  tag {");
    // The Font row is one Font value, on VisualControl.
    expect(textboxClass).not.toContain("fontBold");
    expect(classOf("VisualControl")).toContain(
      'Refs_.value(Font, Host.callJSON("visualcontrol.font"',
    );
    // A list's items are a live sequence; its selection is null-able.
    const listClass = classOf("ListBox");
    expect(listClass).toContain("  items { WrenchItems_.new_(this) }");
    expect(listClass).toContain(
      '  selectedIndex { Host.callJSON("listbox.selectedIndex", {"self": id_}) }',
    );
    expect(listClass).not.toContain("addItem");
    // bringToFront / sendToBack on Control; no zOrder, and refresh only on a PictureBox.
    expect(classOf("Control")).toContain("bringToFront()");
    expect(src).not.toContain("zOrder");
    expect(textboxClass).not.toContain("refresh()");
    expect(classOf("PictureBox")).toContain("refresh()");
    // Every event can take a closure.
    expect(classOf("Button")).toContain('  onClick(fn) { on_("Click", fn) }');
  });

  test("boot declares a run subclass per form; one event is one run_ call", () => {
    expect(boot1()).toBe(
      [
        "class Form1__Run_ is Form1 {",
        "  construct new() {}",
        // One getter per control (M2): the form's code says `button1.text`.
        '  button1 { WrenchForms_.own_("c_btn") }',
        '  text1 { WrenchForms_.own_("c_txt") }',
        '  label1 { WrenchForms_.own_("c_lbl") }',
        '  list1 { WrenchForms_.own_("c_lst") }',
        "}",
        'WrenchForms_.add_("f_1", Form1__Run_.new())',
      ].join("\n"),
    );
    expect(
      bootClassSource({
        id: "f_1",
        name: "Form1",
        userConstructor: true,
        handlers: [],
        objects: [],
      }),
    ).toContain("construct new() { super() }");
    const click = { method: "button1_Click", listen: false, sender: "c_btn" };
    expect(eventSource("f_1", click, { type: "Click" })).toBe(
      'WrenchHost_.run_("f_1", "button1_Click", false, {"type": "Click", "sender": {"__ref": ["Control", "c_btn"]}})',
    );
    expect(eventTuple("f_1", click, { type: "Click" })).toEqual([
      "f_1",
      "event",
      "button1_Click",
      false,
      { type: "Click", sender: controlArg("c_btn") },
    ]);
    // F17: a drag event is a map the dispatcher turns into a DragEvent.
    expect(
      eventSource(
        "f_1",
        { method: null, listen: true, sender: "c_2" },
        {
          drag_: "drop",
          serial: 1,
          source: controlArg("c_1"),
          target: controlArg("c_2"),
          x: 3,
          y: 4,
          paths: ["/a", "/b"],
        },
      ),
    ).toBe(
      'WrenchHost_.run_("f_1", null, true, {"drag_": "drop", "serial": 1, "source": {"__ref": ["Control", "c_1"]}, "target": {"__ref": ["Control", "c_2"]}, "x": 3, "y": 4, "paths": ["/a", "/b"]})',
    );
    expect(startSource({ form: "f_2" })).toBe('WrenchForms_.byId_("f_2").show()');
    expect(startSource("main")).toBe("Main.run()");
    expect(closeFormSource("f_2")).toBe('WrenchForms_.byId_("f_2").close()');
  });

  test("completion scope: this, controls with members, the library", () => {
    const symbols = completionSymbols({ controls: CONTROLS }, [], FORMS);
    const names = symbols.map((s) => s.name);
    expect(names.slice(0, 7)).toEqual([
      "this",
      "Forms",
      "Form1",
      "button1",
      "text1",
      "label1",
      "list1",
    ]);
    for (const gone of ["Me", "Keys", "Modifiers", "Mouse"]) expect(names).not.toContain(gone);
    for (const kept of ["Event", "KeyEvent", "MouseEvent", "DragEvent", "Color", "Align"])
      expect(names).toContain(kept);
    // Handlers complete as bare words; a key or mouse handler takes the Event.
    expect(symbols.find((s) => s.name === "text1_KeyDown")?.detail).toBe("text1_KeyDown(e)");
    expect(symbols.find((s) => s.name === "button1_Click")?.detail).toBe("button1_Click()");
    expect(symbols.find((s) => s.name === "Forms")!.members.map((m) => m.name)).toEqual(["Form1"]);
    const text1 = symbols.find((s) => s.name === "text1")!;
    expect(text1.detail).toBe("TextBox");
    expect(text1.members.map((m) => m.name)).toContain("text");
    expect(text1.members.map((m) => m.name)).toContain("onKeyDown");
    const list1 = symbols.find((s) => s.name === "list1")!.members.map((m) => m.name);
    expect(list1).toEqual(expect.arrayContaining(["items", "selectedIndex", "selected"]));
    expect(list1).not.toContain("addItem");
    expect(symbols.find((s) => s.name === "this")!.members.map((m) => m.name)).toEqual(
      expect.arrayContaining(["showDialog", "close", "onResize", "button1", "list1"]),
    );
    expect(eventObjects(CONTROLS)[0]!.events.slice(0, 2)).toEqual(["Load", "Unload"]);
    expect(eventObjects(CONTROLS)[2]!.params?.KeyDown).toEqual(["e"]);
    expect(eventObjects(CONTROLS)[2]!.events).not.toContain("KeyPress");
  });
});

describe("per-form names (M2)", () => {
  const TWO = [
    ...FORMS,
    {
      id: "f_2",
      name: "Log",
      controls: [
        { id: "c_b2", name: "button1", type: "button" },
        { id: "c_ent", name: "entries", type: "listbox" },
      ],
    },
  ];

  test("completion lists only this form's controls; another form's are under its name", () => {
    const log = completionSymbols(TWO[1]!, [], TWO);
    const bare = log.filter((s) => s.kind === "object").map((s) => s.name);
    expect(bare).toEqual(["this", "Form1", "Log", "button1", "entries"]);
    expect(bare).not.toContain("text1");
    const members = (name: string) => log.find((s) => s.name === name)!.members.map((m) => m.name);
    expect(members("this")).toEqual(expect.arrayContaining(["button1", "entries", "show"]));
    expect(members("this")).not.toContain("text1");
    // `Forms.Form1.` completes Form1's controls (the editor reads `Form1.`).
    expect(members("Form1")).toEqual(expect.arrayContaining(["button1", "text1", "list1", "show"]));
    expect(members("Form1")).not.toContain("entries");
    expect(
      log.find((s) => s.name === "Form1")!.members.find((m) => m.name === "text1"),
    ).toMatchObject({ kind: "property", detail: "text1: TextBox" });
    // Handlers complete for this form's controls only.
    expect(log.some((s) => s.name === "entries_Click")).toBe(true);
    expect(log.some((s) => s.name === "text1_Change")).toBe(false);
    // A module: no `this`, no bare controls, every form by name.
    const module = completionSymbols(null, [], TWO).filter((s) => s.kind === "object");
    expect(module.map((s) => s.name)).toEqual(["Form1", "Log"]);
  });

  test("the lint: an unknown name, and a member a control hides; locals are not sends", () => {
    const code = `class Log is Form {
  entries { "mine" }
  button1_Click(e) {
    var count = 0
    for (row in entries.items) count = count + 1
    [1, 2].each {|n, m| count = count + n }
    status.text = "%(count)"
    this.text = name + text + e.type
    refresh_()
    Fn.new {|x| x + missing }
  }
  refresh_() {}
}
`;
    expect(handlerWarnings({ name: "Log", code, controls: TWO[1]!.controls })).toEqual([
      {
        line: 2,
        message: "entries is a control on Log; this member is hidden by it and never runs.",
      },
      {
        line: 7,
        message:
          "Log has no control, menu item or member named status; this line fails when it runs.",
      },
      {
        line: 10,
        message:
          "Log has no control, menu item or member named missing; this line fails when it runs.",
      },
    ]);
  });

  test("two forms each with a button1: each form's code reaches its own", async () => {
    let p = blankProject();
    let one = addControl(p.forms[0]!.doc, "button", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
    one = setCode(
      one,
      `class Form1 is Form {
  button1_Click() {
    button1.text = "one"
    Forms.Form2.button1.text = "two, from Form1"
  }
}
`,
    );
    p = replaceForm(p, "f_1", one);
    p = addForm(p, "f_2").project;
    const two = addControl(p.forms[1]!.doc, "button", { rect: { x: 10, y: 10 }, id: "c_2" }).doc;
    p = replaceForm(
      p,
      "f_2",
      setCode(
        two,
        `class Form2 is Form {
  button1_Click() { System.print([button1.text, Forms.Form1.button1.text]) }
}
`,
      ),
    );
    expect(p.forms.map((f) => f.doc.controls[0]!.name)).toEqual(["button1", "button1"]);
    const run = await startTestRun(p);
    expect(await run.fire("Form1.button1", "Click")).toBe(0);
    expect(await run.fire("Form2.button1", "Click")).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("[two, from Form1, one]\n");
    run.vm.dispose();
  });
});

describe("prelude executed on the real VM", () => {
  test("handlers read and write props through the host bridge; this is the form", async () => {
    const run = await startTestRun(
      project(`class Form1 is Form {
  button1_Click(e) {
    label1.text = "Hello, " + text1.text
    System.print([this.name, name, e.type, e.sender.name])
    _clicks = (_clicks || 0) + 1
    System.print(_clicks)
  }
}
`),
    );
    run.type("text1", "text", "World");
    for (let i = 0; i < 2; i++) expect(await run.fire("button1", "Click")).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.get("label1", "text")).toBe("Hello, World");
    // Form fields persist on the one form instance across events.
    expect(run.vm.output()).toBe(
      "[Form1, Form1, Click, button1]\n1\n[Form1, Form1, Click, button1]\n2\n",
    );
    run.vm.dispose();
  });

  test("items is a live sequence; the selection is null for none; tag holds any value", async () => {
    const run = await startTestRun(project(`class Form1 is Form {}`));
    run.type("list1", "tag", "start");
    expect(
      await run.vm.interpret(`var list1 = Forms.Form1.list1
System.print([list1.items.count, list1.selectedIndex, list1.selected])
list1.items = ["pear", "fig"]
list1.items.add("apple")
list1.items.insert(0, 7)
System.print([list1.items.count, list1.items[0], list1.items.indexOf("fig")])
System.print(list1.items.map {|x| x.count }.toList)
for (item in list1.items) System.print(item)
list1.selected = "fig"
System.print([list1.selectedIndex, list1.selected])
System.print(list1.items.removeAt(0))
System.print([list1.selectedIndex, list1.items.toList])
list1.selectedIndex = null
System.print(list1.selected)
System.print(list1.tag)
list1.tag = {"row": 2}
System.print(list1.tag["row"])`),
    ).toBe(0);
    expect(run.vm.output()).toBe(
      [
        "[0, null, null]",
        "[4, 7, 2]",
        "[1, 4, 3, 5]",
        "7",
        "pear",
        "fig",
        "apple",
        "[2, fig]",
        "7",
        "[1, [pear, fig, apple]]",
        "null",
        "start",
        "2",
        "",
      ].join("\n"),
    );
    expect(run.get("list1", "items")).toBe("pear\nfig\napple");
    // A bad index is the program's error, on its own line.
    expect(await run.vm.interpret(`Forms.Form1.list1.items[9]`)).toBe(2);
    expect(run.vm.errors().at(0)?.message).toContain("9 is not an index of the list (0 to 2)");
    run.vm.dispose();
  });

  test("a user constructor runs; an error in a handler blames the handler line", async () => {
    const run = await startTestRun(
      project(`class Form1 is Form {
  construct new() {
    _ready = "yes"
  }
  Form_Click() {
    System.print(_ready)
    Fiber.abort("nope")
  }
}
`),
    );
    expect(await run.fire("Form", "Click")).toBe(2);
    expect(run.vm.output()).toBe("yes\n");
    const frames = run.vm.errors().filter((e) => e.type === 2);
    expect(frames[0]).toEqual({ type: 2, module: "main", line: 7, message: "Form_Click()" });
    run.vm.dispose();
  });

  test("an unknown control is a warning at the user's line, and fails when it runs", async () => {
    // Inside a method a lowercase bare name is a send to `this` (M2), so
    // Wren compiles it; the live lint names it, the run fails at the line.
    const code = `class Form1 is Form {\n  button1_Click() {\n    text9.text = "a"\n  }\n}\n`;
    expect(handlerWarnings({ name: "Form1", code, controls: CONTROLS })).toEqual([
      {
        line: 3,
        message:
          "Form1 has no control, menu item or member named text9; this line fails when it runs.",
      },
    ]);
    const run = await startTestRun(project(code));
    expect(await run.fire("button1", "Click")).toBe(2);
    expect(run.vm.errors().at(0)?.message).toContain("does not implement 'text9'");
    run.vm.dispose();
  });

  test("a wrong value is the program's error, named by the property", async () => {
    const run = await startTestRun(project(`class Form1 is Form {}`));
    expect(await run.vm.interpret(`Forms.Form1.text1.width = "wide"`)).toBe(2);
    expect(run.vm.errors().at(0)?.message).toBe("Expected 'Num' argument for 'width'");
    run.vm.reset();
    expect(await run.vm.interpret(`Forms.Form1.label1.alignment = "middle"`)).toBe(2);
    expect(run.vm.errors().at(0)?.message).toBe(
      "Expected one of 'left', 'right', 'center' for 'alignment'",
    );
    run.vm.reset();
    expect(await run.vm.interpret(`Forms.Form1.label1.foreColor = "red"`)).toBe(2);
    expect(run.vm.errors().at(0)?.message).toBe(
      'label1.foreColor must be a colour like "#336699".',
    );
    // Any value is a text property's text; a colour may be the theme's.
    run.vm.reset();
    expect(
      await run.vm.interpret(`var label1 = Forms.Form1.label1
label1.text = 42
label1.foreColor = "#AABBCC"
label1.backColor = null
System.print([label1.text, label1.foreColor, label1.backColor])`),
    ).toBe(0);
    expect(run.vm.output()).toBe("[42, #aabbcc, null]\n");
    run.vm.dispose();
  });
});

describe("events and library classes (real VM)", () => {
  test("a handler of any arity: the Event if it takes one, nothing if not", async () => {
    const run = await startTestRun(
      project(`class Form1 is Form {
  text1_KeyDown(e) { System.print([e.type, e.key, e.ctrl, e is KeyEvent, e.sender == text1]) }
  label1_Click() { System.print("label") }
}
`),
    );
    expect(await run.fire("text1", "KeyDown", { key: "Enter", ctrl: true })).toBe(0);
    expect(await run.fire("label1", "Click")).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("[KeyDown, Enter, true, true, true]\nlabel\n");
    // A `%` or a quote in a key reaches Wren as written.
    const key = { method: "text1_KeyDown", listen: false, sender: "c_txt" };
    expect(eventSource("f_1", key, { type: "KeyDown", key: 'a"%' } as never)).toContain(
      '"key": "a\\"\\%"',
    );
    run.vm.dispose();
  });

  test("assigning Text raises nothing (M1.2)", async () => {
    const run = await startTestRun(
      project(`class Form1 is Form {
  text1_Change() { System.print("change") }
}
`),
    );
    expect(await run.vm.interpret(`Forms.Form1.text1.text = "b"`)).toBe(0);
    expect(run.vm.output()).toBe("");
    expect(run.get("text1", "text")).toBe("b");
    run.vm.dispose();
  });

  test("library classes: Color.rgb, Align", async () => {
    const vm = await createTestVM({ stdlib: true, library: preludeSource(FORMS) });
    expect(
      await vm.interpret(
        `System.print([Color.red, Color.rgb(255, 128.4, -3), Color.theme, Align.center].join(","))`,
      ),
    ).toBe(0);
    expect(vm.output()).toBe("#ff0000,#ff8000,null,center\n");
    vm.dispose();
  });
});

describe("M1.13: PrintDocument, Printer.print and printForm (real VM)", () => {
  test("a document is built line by line, each line keeping its Font", async () => {
    const run = await startTestRun(project(`class Form1 is Form {}`));
    expect(
      await run.vm.interpret(`var doc = PrintDocument.new()
doc.font = Font.new("", 20).withBold(true)
doc.line("Invoice")
doc.font = Font.new("", 14)
doc.line(3 * 4)
doc.line()
System.print(doc.pageCount)
doc.pageBreak()
doc.font = Font.new("code", 14)
doc.line("page two\nand three")
System.print([doc.pageCount, doc.font])
Printer.print(doc, {"orientation": "landscape"})`),
    ).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("1\n[2, code 14px]\n");
    const sent = run.printed;
    expect(sent).toHaveLength(1);
    expect(sent[0]!.orientation).toBe("landscape");
    expect(sent[0]!.pages.map((page) => page.map((line) => line.text))).toEqual([
      ["Invoice", "12", ""],
      ["page two", "and three"],
    ]);
    expect(sent[0]!.pages[0]![0]!.font).toMatchObject({ fontBold: true, fontSize: 20 });
    expect(sent[0]!.pages[1]![0]!.font.fontName).toBe("code");
    run.vm.dispose();
  });

  test("a bad value is a runtime error in the program", async () => {
    const run = await startTestRun(project(`class Form1 is Form {}`));
    expect(await run.vm.interpret(`PrintDocument.new().font = "big"`)).toBe(2);
    expect(await run.vm.interpret(`Printer.print("not a document")`)).toBe(2);
    const doc = `var d = PrintDocument.new()
d.font = Font.new("Arial", 12)
d.line("x")
Printer.print(d)`;
    expect(await run.vm.interpret(doc)).toBe(2);
    expect(run.vm.errors().map((e) => e.message)).toContain(
      'Printer.print: the font must be one of "", "display", "code", "classic-mono", "serif", "workbench", "technical", "chat", "handwriting".',
    );
    expect(run.printed).toEqual([]);
    run.vm.dispose();
  });

  test("this.printForm() reaches the host as a form method", async () => {
    const run = await startTestRun(project(`class Form1 is Form {}`));
    expect(await run.vm.interpret(`Forms.Form1.printForm()`)).toBe(0);
    expect(run.calls).toEqual([["f_1", "printForm", []]]);
    run.vm.dispose();
  });
});
