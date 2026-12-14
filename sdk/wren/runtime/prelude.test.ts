import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import { containerNames } from "./controls/catalog.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { controlTypes } from "./controls/registry.ts";
import {
  bootClassSource,
  runnableFormCode,
  bootSource,
  eventObjects,
  formObjects,
  formBaseSource,
  preludeSource,
  formBasesSource,
  startSource,
  type BootHandler,
} from "./prelude.ts";
import { addControl, setCode } from "./form-model.ts";
import { addCommand, addPopup } from "./command-model.ts";
import { blankForm } from "./form-model.ts";
import {
  addForm,
  blankProject,
  projectSource,
  replaceForm,
  type ProjectDoc,
} from "./project-model.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";

/** The fixtures write their handlers as `button1_Click`; test-wiring.ts
 *  wires them, as the Events panel would. */
const startTestRun: typeof startRun = (p, ...rest) => startRun(wireByName(p), ...rest);

const CONTROLS = [
  { id: "c_btn", name: "button1", type: "Button" },
  { id: "c_txt", name: "input1", type: "Input" },
  { id: "c_lbl", name: "text1", type: "Text" },
  { id: "c_lst", name: "listView1", type: "ListView" },
];
const FORMS = [{ id: "f_1", name: "Window1", controls: CONTROLS }];

/** One form's boot: its run class and instance. */
function boot1(userConstructor = false, handlers: BootHandler[] = []): string {
  return bootSource([{ id: "f_1", name: "Window1", userConstructor, handlers, objects: CONTROLS }]);
}

/** Window1 with button1, input1, text1 and listView1, running `code` — booted
 *  the way runtime.ts boots it, over test-run's host (the real controls). */
function project(code: string): ProjectDoc {
  let p = blankProject();
  let doc = p.forms[0].doc;
  for (const c of CONTROLS) doc = addControl(doc, c.type, { rect: { x: 10, y: 10 }, id: c.id }).doc;
  p = replaceForm(p, "f_1", setCode(doc, code));
  return p;
}

describe("prelude source", () => {
  test("a designed Click is subscribed as an ordinary block before Load", () => {
    const source = formBaseSource({
      id: "f_1",
      name: "Window1",
      handlers: [{ method: "button1Click", arity: 0 }],
      objects: [{ id: "c_btn", name: "button1" }],
      controls: [
        { id: "c_btn", name: "button1", type: "Button", handlers: { Click: "button1Click" } },
      ],
    });
    expect(source).toContain('WrenchHost_.wire_(this, "button1", "Click", "button1Click"');
    expect(preludeSource([], [], [])).not.toContain("wrench.wiring");
  });
  test("a control code adds to something that holds none names the containers marked @wren-container", () => {
    const names = containerNames(DESIGNER_CONTROLS).slice(0, 4).join(", ");
    expect(preludeSource([], [], [])).toContain(
      `"A control goes inside a container on the form (a ${names}…)."`,
    );
  });
  test("controls are toolkit widgets: each form's base class has a getter per control", () => {
    // The base classes compile with the project's text (formBasesSource,
    // projectSource), after the prelude's own classes.
    const src = preludeSource(FORMS) + formBasesSource(FORMS);
    // No Wrench class per control type: a control is its generated widget.
    for (const kind of controlTypes())
      expect(src).not.toMatch(new RegExp(`^class ${kind.type} `, "m"));
    // One getter per control (M2), on the form's base class, which every
    // copy of the form (Note.new(path)) inherits: `button1.text`.
    expect(src).toContain("class Window1__Window_ is Window {");
    for (const [name, id] of [
      ["button1", "c_btn"],
      ["input1", "c_txt"],
      ["text1", "c_lbl"],
      ["listView1", "c_lst"],
    ])
      expect(src).toContain(`  ${String(name)} { WrenchWindows_.own_(this, "${String(id)}") }`);
    // It IS a toolkit Form, made on its first use; Wrench's lifecycle runs
    // around the Form's own show, showDialog and close.
    expect(src).toContain('    super.lateNew_(WrenchWindows_.frame_(this, "f_1"))');
    // Its lifecycle through super: a handler may be named `onLoad`.
    expect(src).toContain("    super.onLoad {|e| WrenchWindows_.loading_(this) }");
    expect(src).toContain("  showDialog(arg) { WrenchWindows_.showDialog_(this, arg) }");
    expect(src).toContain("  showDialogNow_(arg) { super.showDialog(arg) }");
    expect(src).toContain("  close(result) { WrenchWindows_.close_(this, result) }");
    // raise_ is always there: the handlers by name, else nothing.
    expect(src).toContain("  raise_(method, args) {");
    // Controls belong to their form (M2): no module-level name.
    expect(src).not.toMatch(/^var /m);
    // `this` is the form: there is no Me.
    expect(src).not.toMatch(/\bvar Me\b/);
    // A designed window is gui/toolkit's Window: the prelude declares no Window of its own,
    // and a window's and a control's events are their widget's samples.
    expect(src).not.toMatch(/^class Window /m);
    expect(src).not.toMatch(/^class (KeyEvent|MouseEvent) /m);
    expect(src).not.toMatch(/^class (Event|DragEvent) /m);
    // Each form by name: `Windows.Window1`, a fresh copy once the last closed.
    expect(src).toContain('class Windows {\n  static Window1 { WrenchWindows_.form_("f_1") }\n');
  });

  test("boot declares a run subclass per form for its default copy", () => {
    const boot = boot1().split("\n");
    expect(boot[0]).toBe("class Window1__Run_ is Window1 {");
    // It takes a run id a copy made for it waits with, before the form's code.
    expect(boot.slice(1, 4)).toEqual([
      "  construct new() {",
      '    WrenchWindows_.claim_(this, "f_1")',
      "  }",
    ]);
    expect(boot.at(-1)).toBe('WrenchWindows_.default_("f_1", Fn.new { Window1__Run_.new() })');
    expect(bootClassSource({ name: "Window1", userConstructor: true })).toBe(
      "class Window1__Run_ is Window1 {\n  construct new() {\n    super()\n  }\n}",
    );
    expect(bootClassSource({ name: "Window1", userConstructor: false })).toContain(
      "construct new() {}",
    );
    // The form's own text runs on its base class, every line where it was.
    const code =
      'import "gui/toolkit" for Window\n\nclass Window1 is Window {\n  construct new(path) {}\n}\n';
    expect(runnableFormCode(code, "Window1")).toBe(
      code.replace("is Window {", "is Window1__Window_ {"),
    );
    expect(runnableFormCode("class Window1 is Object {}", "Window1")).toBeNull();
    expect(startSource({ form: "f_2" })).toBe('WrenchWindows_.form_("f_2").show()');
    expect(startSource("main")).toBe("Main.run()");
  });

  test("event objects: the form first, then each control with its events, wiring and types", () => {
    const objects = eventObjects(BUILTIN_CONTROLS, {
      form: { handlers: { Load: "loaded" } },
      controls: [{ ...CONTROLS[0], handlers: { Click: "go" } }, ...CONTROLS.slice(1)],
      commands: [],
    });
    expect(objects[0].own).toBe(true);
    expect(objects[0].events.slice(0, 2)).toEqual(["Load", "Unload"]);
    expect(objects[0].wired).toEqual({ Load: "loaded" });
    expect(objects[0].samples.Load).toBe("WindowLoadEvent");
    // A handler's parameter is its event's class, with the control's type.
    expect(objects[1].wired).toEqual({ Click: "go" });
    expect(objects[1].samples.Click).toBe("PressSample(of Button)");
    expect(objects[2].samples.KeyDown).toBe("KeySample(of Input)");
    expect(objects[2].wired).toEqual({});
    expect(objects[2].events).toContain("Input");
    expect(objects[2].events).not.toContain("Change");
  });
});

describe("commands and popups on a form", () => {
  const form = () => {
    const { doc } = addCommand(blankForm(), { parent: null, index: 0, id: "k_1", text: "Save" });
    return addPopup(
      { ...doc, commands: doc.commands.map((c) => ({ ...c, handler: "saveRun" })) },
      { id: "p_1", name: "context" },
    ).doc;
  };

  test("a command's only event is Run, typed CommandRunEvent; a popup has none", () => {
    const doc = form();
    const objects = eventObjects(BUILTIN_CONTROLS, doc);
    const save = requireFixture(
      objects.find((o) => o.name === "save"),
      'prelude.test.ts:167: expected objects.find((o) => o.name === "save")',
    );
    expect(save.events).toEqual(["Run"]);
    expect(save.wired).toEqual({ Run: "saveRun" });
    expect(save.samples).toEqual({ Run: "CommandRunEvent" });
    expect(objects.some((o) => o.name === "context")).toBe(false);
  });

  test("each is a getter of its form: the commands, then the popups", () => {
    expect(formObjects(form())).toEqual([
      { id: "k_1", name: "save" },
      { id: "p_1", name: "context" },
    ]);
  });
});

describe("per-form names (M2)", () => {
  test("two forms each with a button1: each form's code reaches its own", async () => {
    let p = blankProject();
    let one = addControl(p.forms[0].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
    one = setCode(
      one,
      `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    button1.text = "one"
    Windows.Window2.button1.text = "two, from Window1"
    Windows.Window2.show()
  }
}
`,
    );
    p = replaceForm(p, "f_1", one);
    p = addForm(p, "f_2").project;
    const two = addControl(p.forms[1].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_2" }).doc;
    p = replaceForm(
      p,
      "f_2",
      setCode(
        two,
        `import "gui/toolkit" for Window
class Window2 is Window {
  button1_Click() { System.print([button1.text, Windows.Window1.button1.text]) }
}
`,
      ),
    );
    expect(p.forms.map((f) => f.doc.controls[0].name)).toEqual(["button1", "button1"]);
    const run = await startTestRun(p);
    expect(await run.fire("Window1.button1", "Click")).toBe(0);
    expect(await run.fire("Window2.button1", "Click")).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("[two, from Window1, one]\n");
    await run.vm.dispose();
  });
});

describe("prelude executed on the real VM", () => {
  test("handlers read and write the controls' properties; this is the form", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    text1.text = "Hello, " + input1.value
    System.print([this.toString, toString])
    _clicks = (_clicks || 0) + 1
    System.print(_clicks)
  }
}
`),
    );
    run.type("input1", "value", "World");
    for (let i = 0; i < 2; i++) expect(await run.fire("button1", "Click")).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.get("text1", "text")).toBe("Hello, World");
    // Form fields persist on the one form instance across events.
    expect(run.vm.output()).toBe("[Window1, Window1]\n1\n[Window1, Window1]\n2\n");
    await run.vm.dispose();
  });

  test("a ListView's items and selection; null for none; tag holds any value", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for Window
class Window1 is Window {}`),
    );
    run.type("listView1", "tag", "start");
    expect(
      await run.vm.interpret(`var list = Windows.Window1.listView1
System.print([list.rowCount, list.selectedIndex, list.selectedItem])
list.items(["kiwi", "pear", "fig", "apple"])
System.print(list.rowCount)
list.selectedItem = "fig"
System.print([list.selectedIndex, list.selectedItem])
list.items(["pear", "fig", "apple"])
System.print([list.selectedIndex, list.selectedItem])
list.selectedItem = null
System.print([list.selectedIndex, list.selectedItem])
System.print(list.tag)
list.tag = {"row": 2}
System.print(list.tag["row"])`),
    ).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe(
      ["[0, null, null]", "4", "[2, fig]", "[1, fig]", "[null, null]", "start", "2", ""].join("\n"),
    );
    await run.vm.dispose();
  });

  test("a user constructor runs; an error in a handler blames the handler line", async () => {
    const p = project(`import "gui/toolkit" for Window
class Window1 is Window {
  construct new() {
    _ready = "yes"
  }
  Window_Click() {
    System.print(_ready)
    Fiber.abort("nope")
  }
}
`);
    const run = await startTestRun(p);
    expect(await run.fire("Window", "Click")).toBe(2);
    expect(run.vm.output()).toBe("yes\n");
    const frames = run.vm.errors().filter((e) => e.type === 2);
    // The form's code follows its generated base class in the one text.
    const line = projectSource(wireByName(p)).prefixLines + 8;
    expect(frames[0]).toEqual({ type: 2, module: "main", line, message: "Window_Click()" });
    await run.vm.dispose();
  });

  test("an unknown control fails when its line runs", async () => {
    // Inside a method a lowercase bare name is a send to `this` (M2), so
    // Wren compiles it; the run fails at the line. The language service
    // reports it while typing (sdk/wren/language/diagnostics.ts).
    const code = `import "gui/toolkit" for Window
class Window1 is Window {\n  button1_Click() {\n    text9.text = "a"\n  }\n}\n`;
    const run = await startTestRun(project(code));
    expect(await run.fire("button1", "Click")).toBe(2);
    expect(run.vm.errors().at(0)?.message).toContain("does not implement 'text9'");
    await run.vm.dispose();
  });

  test("a wrong value is the program's error, named by the property", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for Window
class Window1 is Window {}`),
    );
    expect(await run.vm.interpret(`Windows.Window1.input1.visible = "yes"`)).toBe(2);
    expect(run.vm.errors().at(0)?.message).toContain("visible");
    run.vm.reset();
    expect(await run.vm.interpret(`Windows.Window1.text1.textAlign = "middle"`)).toBe(2);
    expect(run.vm.errors().at(0)?.message).toContain("textAlign");
    run.vm.reset();
    // A colour is a Color value, never a string.
    expect(await run.vm.interpret(`Windows.Window1.text1.foreground = "red"`)).toBe(2);
    expect(run.vm.errors().at(0)?.message).toContain("foreground");
    run.vm.reset();
    expect(
      await run.vm.interpret(`import "std/color" for Color
var text1 = Windows.Window1.text1
text1.foreground = Color.hex("#AABBCC")
text1.background = null
System.print([text1.foreground, text1.background])
text1.foreground = Color.accent
text1.background = Color.adaptive("#336699", "#88AADD")
System.print([text1.foreground, text1.background, text1.foreground.isTheme])`),
    ).toBe(0);
    // A theme colour stays its name and a pair its halves: both are painted
    // live, following the desktop's accent and light/dark mode.
    expect(run.vm.output()).toBe("[#aabbcc, null]\n[accent, #336699/#88aadd, true]\n");
    await run.vm.dispose();
  });
});

describe("events and library classes (real VM)", () => {
  test("a handler of any arity: the widget's sample if it takes one, nothing if not", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for KeySample, Window
class Window1 is Window {
  input1_KeyDown(e) { System.print([e.kind, e.key, e.ctrl, e is KeySample]) }
  text1_Click() { System.print("label") }
}
`),
    );
    expect(await run.fire("input1", "KeyDown", { key: "Enter", ctrl: true })).toBe(0);
    expect(await run.fire("text1", "Click")).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("[down, Enter, true, true]\nlabel\n");
    await run.vm.dispose();
  });

  test("assigning a value raises nothing (M1.2)", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for Window
class Window1 is Window {
  input1_Input() { System.print("input") }
}
`),
    );
    expect(await run.vm.interpret(`Windows.Window1.input1.value = "b"`)).toBe(0);
    expect(run.vm.output()).toBe("");
    expect(run.get("input1", "value")).toBe("b");
    await run.vm.dispose();
  });

  test("library classes: the generated Color by import", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for Window
class Window1 is Window {}`),
    );
    expect(
      await run.vm.interpret(`import "std/color" for Color
System.print([Color.red, Color.rgb(255, 128.4, -3), Color.accent].join(","))`),
    ).toBe(0);
    expect(run.vm.output()).toBe("#ff0000,#ff8000,accent\n");
    await run.vm.dispose();
  });
});

describe("M1.13: PrintDocument, Printer.print and this.print() (real VM)", () => {
  test("a document is built line by line, each line keeping its Font", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for Window
class Window1 is Window {}`),
    );
    const rc = await run.vm.interpret(`import "std/font" for Font
import "gui/printer" for Printer, PrintDocument
var doc = PrintDocument.new()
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
Printer.print(doc, {"orientation": "landscape"})`);

    expect([rc, run.vm.errors()]).toEqual([0, []]);
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("1\n[2, code 14px]\n");
    const sent = run.printed;
    expect(sent).toHaveLength(1);
    expect(sent[0].orientation).toBe("landscape");
    expect(sent[0].pages.map((page) => page.map((line) => line.text))).toEqual([
      ["Invoice", "12", ""],
      ["page two", "and three"],
    ]);
    expect(sent[0].pages[0][0].font).toMatchObject({ bold: true, size: 20 });
    expect(sent[0].pages[1][0].font.name).toBe("code");
    await run.vm.dispose();
  });

  test("a bad value is a runtime error in the program", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for Window
class Window1 is Window {}`),
    );
    const printer = `import "gui/printer" for Printer, PrintDocument\n`;
    expect(await run.vm.interpret(`${printer}PrintDocument.new().font = "big"`)).toBe(2);
    expect(await run.vm.interpret(`${printer}Printer.print("not a document")`)).toBe(2);
    const doc = `import "std/font" for Font
${printer}var d = PrintDocument.new()
d.font = Font.new("Arial", 12)
d.line("x")
Printer.print(d)`;
    expect(await run.vm.interpret(doc)).toBe(2);
    expect(run.vm.errors().map((e) => e.message)).toContain(
      'Font: "Arial" is not a face; the faces are "", "display", "code", "classic-mono", "serif", "workbench", "technical", "chat", "handwriting".',
    );
    expect(run.printed).toEqual([]);
    await run.vm.dispose();
  });

  test("this.print() prints the form on its window's page setup and title", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for Window
class Window1 is Window {}`),
    );
    expect(await run.vm.interpret(`Windows.Window1.print({"margin": "narrow"})`)).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(run.printedForms()).toEqual([["f_1", { title: "Window1", margin: "narrow" }]]);
    await run.vm.dispose();
  });
});
