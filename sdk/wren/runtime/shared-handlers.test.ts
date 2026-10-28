// Handlers on the real Wren VM (over test-run's in-memory host), with
// Wrench's controls as the toolkit widgets they are (G1.3c-2b): a control's
// handler gets its widget's sample value (a PressSample for Click, a
// MouseSample, a KeySample) — what an `on<Event>` block on the widget gets —
// and its `e.source` is the control, so several controls can share one
// handler — one signature, (e), everywhere. Groups are Lists; controls made at run time are
// ordinary widgets (Button.new(), this.add, this.remove). Events fire for
// the user only, never for code setting a property.

import { describe, expect, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import { addControl, blankForm, setCode, setHandler, setProp, type FormDoc } from "./form-model.ts";
import { blankProject, replaceForm } from "./project-model.ts";
import { addCommand, setCommandProp } from "./command-model.ts";
import { preludeForms, preludeSource } from "./prelude.ts";
import { startTestRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";

/** button1 ("1"), button2 ("2"), a text1 display and a Checkbox. */
function keypad(code: string): FormDoc {
  let doc = blankForm();
  doc = addControl(doc, "Button", { rect: { x: 0, y: 0 }, id: "b1" }).doc;
  doc = addControl(doc, "Button", { rect: { x: 100, y: 0 }, id: "b2" }).doc;
  doc = addControl(doc, "Text", { rect: { x: 0, y: 100 }, id: "l1" }).doc;
  doc = addControl(doc, "Checkbox", { rect: { x: 0, y: 200 }, id: "k1" }).doc;
  doc = setProp(doc, "b1", "text", "1");
  doc = setProp(doc, "b2", "text", "2");
  doc = setProp(doc, "l1", "text", "");
  return setCode(doc, code);
}

/** The fixtures' `button1_Click`-style handlers are wired by their names
 *  (test-wiring.ts), as the Events panel would wire them. */
const run = (doc: FormDoc) => startTestRun(wireByName(replaceForm(blankProject(), "f_1", doc)));

describe("shared handlers", () => {
  test("controls of different types share one handler; e.source is the control", async () => {
    let doc = keypad(`import "gui/form" for Form
import "gui/toolkit" for Button, PressSample
class Form1 is Form {
  digitClick(e) {
    text1.text = text1.text + e.source.text
    System.print([e is PressSample, e.source is Button, e.source == button2])
  }
}
`);
    doc = setHandler(BUILTIN_CONTROLS, doc, ["b1", "b2", "k1"], "Click", "digitClick");
    const sample = await run(doc);
    await sample.fire("button1", "Click");
    await sample.fire("button2", "Click");
    await sample.fire("checkbox1", "Click");
    expect(sample.get("text1", "text")).toBe("12checkbox1");
    expect(sample.vm.output()).toBe(
      "[true, true, false]\n[true, true, true]\n[true, false, false]\n",
    );
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("mouse and key events are the widget's MouseSample and KeySample", async () => {
    let doc = keypad(`import "gui/form" for Form
import "gui/toolkit" for KeySample, MouseSample
class Form1 is Form {
  anyDown(e) {
    System.print([e is MouseSample, e.source == text1, e.button, e.buttons, e.x, e.y, e.shift, e.ctrl, e.alt, e.meta])
  }
  anyKey(e) { System.print([e is KeySample, e.kind, e.key, e.repeat, e.shift, e.ctrl]) }
  button1_KeyUp(e) { System.print([e.kind, e.key]) }
}
`);
    doc = setHandler(BUILTIN_CONTROLS, doc, ["b1", "l1"], "MouseDown", "anyDown");
    doc = setHandler(BUILTIN_CONTROLS, doc, ["b1"], "KeyDown", "anyKey");
    const sample = await run(doc);
    await sample.fire("text1", "MouseDown", {
      button: "right",
      x: 7,
      y: 9,
      shift: true,
      alt: true,
    });
    await sample.fire("button1", "KeyDown", { key: "a", ctrl: true });
    await sample.fire("button1", "KeyUp", { key: "a" });
    expect(sample.vm.output()).toBe(
      "[true, true, right, [right], 7, 9, true, false, true, false]\n[true, down, a, false, false, true]\n[up, a]\n",
    );
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("preventDefault() on a held key reports its serial; on a press it swallows that press's Click", async () => {
    const sample = await run(
      keypad(`import "gui/form" for Form
class Form1 is Form {
  Form_KeyDown(e) {
    if (e.ctrl && e.key == "s") e.preventDefault()
    System.print(e.key)
  }
  button1_KeyDown(e) {
    if (e.key == "q") e.preventDefault()
  }
  button1_MouseDown(e) {
    if (e.button == "left" && e.shift) e.preventDefault()
  }
  button1_Click() { System.print("clicked") }
}
`),
    );
    await sample.fire("Form", "KeyDown", { key: "s", ctrl: true, serial: 7 });
    await sample.fire("Form", "KeyDown", { key: "x", ctrl: true, serial: 8 });
    // A control's KeySample: preventDefault() is recorded in the VM and
    // reported after the handler.
    await sample.fire("button1", "KeyDown", { key: "q", serial: 11 });
    expect(sample.prevented).toEqual([7, 11]);
    // A Shift press: its Click (carrying the press's serial) does not run; a
    // plain one's does.
    await sample.fire("button1", "MouseDown", { button: "left", shift: true, serial: 9 });
    await sample.fire("button1", "Click", { press: 9 });
    await sample.fire("button1", "MouseDown", { button: "left", serial: 10 });
    await sample.fire("button1", "Click", { press: 10 });
    expect(sample.vm.output()).toBe("s\nx\nclicked\n");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("an event runs only the method it is wired to; a method's name means nothing", async () => {
    let doc = keypad(`import "gui/form" for Form
class Form1 is Form {
  button1_Click() { System.print("named for it") }
  shared(e) { System.print("shared " + e.source.text) }
  Form_Load(e) { System.print("named for the form") }
}
`);
    doc = setHandler(BUILTIN_CONTROLS, doc, ["b2"], "Click", "shared");
    // No fixture wiring here: only what the Events panel set.
    const sample = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    await sample.fire("button1", "Click");
    await sample.fire("button2", "Click");
    expect(sample.vm.output()).toBe("shared 2\n");
    // Wired, the same method runs; unwired again, it does not.
    sample.vm.dispose();
    const wired = await startTestRun(
      replaceForm(
        blankProject(),
        "f_1",
        setHandler(BUILTIN_CONTROLS, doc, ["b1"], "Click", "button1_Click"),
      ),
    );
    await wired.fire("button1", "Click");
    expect(wired.vm.output()).toBe("named for it\n");
    wired.vm.dispose();
  });

  test("code setting a property fires no handler, default or shared (M1.2)", async () => {
    let doc = blankForm();
    doc = addControl(doc, "Input", { rect: { x: 0, y: 0 }, id: "t1" }).doc;
    doc = addControl(doc, "Input", { rect: { x: 0, y: 40 }, id: "t2" }).doc;
    doc = addControl(doc, "Button", { rect: { x: 0, y: 80 }, id: "b" }).doc;
    doc = setHandler(BUILTIN_CONTROLS, doc, ["t2"], "Input", "edited");
    doc = setCode(
      doc,
      `import "gui/form" for Form
class Form1 is Form {
  edited(e) { System.print("edited " + e.source.value) }
  input1_Input() { System.print("input1_Input") }
  button1_Click() {
    input1.value = "a"
    input2.value = "b"
  }
}
`,
    );
    const sample = await run(doc);
    await sample.fire("button1", "Click");
    expect(sample.vm.output()).toBe("");
    expect(sample.get("input1", "value")).toBe("a");
    // The user typing does reach both.
    await sample.fire("input1", "Input", { value: "ab" });
    await sample.fire("input2", "Input", { value: "bc" });
    expect([sample.vm.output(), sample.vm.errors()]).toEqual(["input1_Input\nedited b\n", []]);
    sample.vm.dispose();
  });
});

describe("groups", () => {
  test("this.group is a List of the Group's controls in Tab order; controls lists all", async () => {
    let doc = keypad(`import "gui/form" for Form
class Form1 is Form {
  Form_Load() {
    var digits = this.group("digits")
    System.print([digits is List, digits.map {|b| b.text }.toList, this.group("none"), this.controls.count])
    for (b in digits) b.enabled = false
  }
}
`);
    doc = setProp(doc, "b2", "group", "digits");
    doc = setProp(doc, "b1", "group", "digits");
    // Tab order, not z-order or the order Group was set in.
    doc = {
      ...doc,
      controls: doc.controls.map((c) => (c.id === "b2" ? { ...c, tabIndex: 9 } : c)),
    };
    const sample = await run(doc);
    expect(sample.vm.output()).toBe("[true, [1, 2], [], 4]\n");
    expect(sample.get("button1", "enabled")).toBe(false);
    expect(sample.get("text1", "enabled")).toBe(true);
    sample.vm.dispose();
  });
});

describe("controls made at run time", () => {
  test("Button.new(), set it up, this.add it; its block gets the widget's sample", async () => {
    const sample = await run(
      keypad(`import "gui/form" for Form
import "gui/toolkit" for Button
class Form1 is Form {
  Form_Load() {
    for (i in 1..3) {
      var b = Button.new()
      b.text = "#%(i)"
      b.move(i * 40, 50, 30, 30)
      var n = i
      b.onClick {|e| text1.text = "#%(n) was %(n)" }
      this.add(b)
    }
    System.print(this.controls.count)
  }
}
`),
    );
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.vm.output()).toBe("7\n");
    const made = sample.controls("Form1").filter((id) => id.startsWith("rt_"));
    expect(made).toHaveLength(3);
    expect(sample.get(made[1]!, "left")).toBe(80);
    // Visible straight away: nothing is hidden by default.
    expect(sample.get(made[1]!, "visible")).toBe(true);
    await sample.fire(made[1]!, "Click");
    expect(sample.get("text1", "text")).toBe("#2 was 2");
    sample.vm.dispose();
  });

  test("this.add(control, container, slot) puts it in a slot of a container made in code", async () => {
    const sample = await run(
      keypad(`import "gui/form" for Form
import "gui/toolkit" for Button, SplitView
class Form1 is Form {
  Form_Load() {
    var split = SplitView.new()
    this.add(split)
    this.add(Button.new("left"), split)
    this.add(Button.new("right"), split, "b")
    System.print(this.controls.count)
  }
}
`),
    );
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.vm.output()).toBe("7\n");
    sample.vm.dispose();
  });

  test("a block stays until replaced; this.remove takes the control off and add puts it back", async () => {
    const sample = await run(
      keypad(`import "gui/form" for Form
import "gui/toolkit" for Button
class Form1 is Form {
  Form_Load() {
    _b = Button.new()
    _b.onClick {|e| System.print("pressed " + _b.text) }
    _b.text = "made"
    this.add(_b)
  }
  button2_Click() {
    this.remove(_b)
    System.print(this.controls.count)
    this.add(_b)
    System.print(this.controls.count)
  }
}
`),
    );
    const [made] = sample.controls("Form1").filter((id) => id.startsWith("rt_"));
    await sample.fire(made!, "Click");
    await sample.fire("button2", "Click");
    expect(sample.vm.output()).toBe("pressed made\n4\n5\n");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("a block runs after the control's own handler; a bad one is an error", async () => {
    const sample = await run(
      keypad(`import "gui/form" for Form
class Form1 is Form {
  Form_Load() {
    button1.onClick {|e| System.print("block " + button1.text) }
  }
  button1_Click(e) { System.print("default " + button1.text) }
  button2_Click() { button1.onClick(42) }
}
`),
    );
    await sample.fire("button1", "Click");
    expect(sample.vm.output()).toBe("default 1\nblock 1\n");
    expect(await sample.fire("button2", "Click")).toBe(2);
    expect(sample.vm.errors().length).toBeGreaterThan(0);
    sample.vm.dispose();
  });
});

describe("a command's event", () => {
  test("the prelude declares no event classes; a command's Run gets its sample", async () => {
    let doc = keypad(`import "gui/form" for Form
class Form1 is Form {
  openRun(e) { System.print(["command", e.command.label, e.command == open, e.source == open]) }
  Shared_Run(e) { System.print(["shared", e.command.label, e.command.tag]) }
}
`);
    doc = addCommand(doc, { parent: null, index: 0, text: "Open", id: "m_open" }).doc;
    doc = addCommand(doc, { parent: null, index: 1, text: "Leave", id: "m_close" }).doc;
    doc = setCommandProp(doc, "m_open", "handler", "openRun");
    doc = setCommandProp(doc, "m_close", "handler", "Shared_Run");
    doc = setCommandProp(doc, "m_close", "tag", "bye");
    const source = preludeSource(preludeForms(replaceForm(blankProject(), "f_1", doc).forms));
    expect(source).not.toMatch(/^class (Event|DragEvent)\b/m);
    const sample = await run(doc);
    await sample.command("open");
    await sample.command("leave");
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.vm.output()).toBe("[command, Open, true, true]\n[shared, Leave, bye]\n");
    sample.vm.dispose();
  });
});
