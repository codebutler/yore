// F11 + M1 on the real Wren VM (over test-run's in-memory host): every
// handler gets one Event (e.sender …; a KeyEvent / MouseEvent for keys and
// the mouse), shared handlers, Groups as Lists, controls made at run time —
// Button.new(), this.add, remove(), on<Event> closures that run after the
// form's own handler. Events fire for the user only, never for code setting
// a property.

import { describe, expect, test } from "bun:test";
import { addControl, blankForm, setCode, setHandler, setProp, type FormDoc } from "./form-model.ts";
import { blankProject, replaceForm } from "./project-model.ts";
import { addMenuItem } from "./menu-model.ts";
import { preludeForms, preludeSource } from "./prelude.ts";
import { startTestRun } from "./test-run.ts";

/** Button1 ("1"), Button2 ("2"), a Label1 display and a CheckBox. */
function keypad(code: string): FormDoc {
  let doc = blankForm();
  doc = addControl(doc, "button", { rect: { x: 0, y: 0 }, id: "b1" }).doc;
  doc = addControl(doc, "button", { rect: { x: 100, y: 0 }, id: "b2" }).doc;
  doc = addControl(doc, "label", { rect: { x: 0, y: 100 }, id: "l1" }).doc;
  doc = addControl(doc, "checkbox", { rect: { x: 0, y: 200 }, id: "k1" }).doc;
  doc = setProp(doc, "b1", "text", "1");
  doc = setProp(doc, "b2", "text", "2");
  doc = setProp(doc, "l1", "text", "");
  return setCode(doc, code);
}

const run = (doc: FormDoc) => startTestRun(replaceForm(blankProject(), "f_1", doc));

describe("shared handlers", () => {
  test("controls of different types share one handler; it gets an Event with the sender", async () => {
    let doc = keypad(`class Form1 is Form {
  digitClick(e) {
    Label1.text = Label1.text + e.sender.text
    System.print([e.type, e.sender.name, e.sender is Button, e.sender == Button2])
  }
}
`);
    doc = setHandler(doc, ["b1", "b2", "k1"], "Click", "digitClick");
    const sample = await run(doc);
    await sample.fire("Button1", "Click");
    await sample.fire("Button2", "Click");
    await sample.fire("Check1", "Click");
    expect(sample.get("Label1", "text")).toBe("12Check1");
    expect(sample.vm.output()).toBe(
      "[Click, Button1, true, false]\n[Click, Button2, true, true]\n[Click, Check1, false, false]\n",
    );
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("mouse and key events are a MouseEvent and a KeyEvent", async () => {
    let doc = keypad(`class Form1 is Form {
  anyDown(e) {
    System.print([e is MouseEvent, e.sender.name, e.button, e.buttons, e.x, e.y, e.shift, e.ctrl, e.alt, e.meta])
  }
  anyKey(e) { System.print([e is KeyEvent, e.type, e.key, e.repeat, e.shift, e.ctrl]) }
  Button1_KeyUp(e) { System.print([e.type, e.key]) }
}
`);
    doc = setHandler(doc, ["b1", "l1"], "MouseDown", "anyDown");
    doc = setHandler(doc, ["b1"], "KeyDown", "anyKey");
    const sample = await run(doc);
    await sample.fire("Label1", "MouseDown", {
      button: "right",
      buttons: ["right"],
      x: 7,
      y: 9,
      shift: true,
      ctrl: false,
      alt: true,
      meta: false,
    });
    await sample.fire("Button1", "KeyDown", { key: "a", repeat: false, shift: false, ctrl: true });
    await sample.fire("Button1", "KeyUp", { key: "a" });
    expect(sample.vm.output()).toBe(
      "[true, Label1, right, [right], 7, 9, true, false, true, false]\n[true, KeyDown, a, false, false, true]\n[KeyUp, a]\n",
    );
    sample.vm.dispose();
  });

  test("preventDefault() on a held key reports its serial; on a press it swallows that press's Click", async () => {
    const sample = await run(
      keypad(`class Form1 is Form {
  Form_KeyDown(e) {
    if (e.ctrl && e.key == "s") e.preventDefault()
    System.print([e.key, e.defaultPrevented])
  }
  Button1_MouseDown(e) {
    if (e.button == "right") e.preventDefault()
  }
  Button1_Click() { System.print("clicked") }
}
`),
    );
    await sample.fire("Form", "KeyDown", { key: "s", ctrl: true, serial: 7 });
    await sample.fire("Form", "KeyDown", { key: "x", ctrl: true, serial: 8 });
    expect(sample.prevented).toEqual([7]);
    // A right press: its Click (carrying the press's serial) does not run; a
    // left one's does.
    await sample.fire("Button1", "MouseDown", { button: "right", serial: 9 });
    await sample.fire("Button1", "Click", { press: 9 });
    await sample.fire("Button1", "MouseDown", { button: "left", serial: 10 });
    await sample.fire("Button1", "Click", { press: 10 });
    expect(sample.vm.output()).toBe("[s, true]\n[x, false]\nclicked\n");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("no assignment keeps the default <Name>_<Event> handler; assigned replaces it", async () => {
    let doc = keypad(`class Form1 is Form {
  Button1_Click() { System.print("default") }
  shared(e) { System.print("shared " + e.sender.name) }
}
`);
    doc = setHandler(doc, ["b2"], "Click", "shared");
    const sample = await run(doc);
    await sample.fire("Button1", "Click");
    await sample.fire("Button2", "Click");
    expect(sample.vm.output()).toBe("default\nshared Button2\n");
    sample.vm.dispose();
  });

  test("code setting a property fires no handler, default or shared (M1.2)", async () => {
    let doc = blankForm();
    doc = addControl(doc, "textbox", { rect: { x: 0, y: 0 }, id: "t1" }).doc;
    doc = addControl(doc, "textbox", { rect: { x: 0, y: 40 }, id: "t2" }).doc;
    doc = addControl(doc, "button", { rect: { x: 0, y: 80 }, id: "b" }).doc;
    doc = setHandler(doc, ["t2"], "Change", "edited");
    doc = setCode(
      doc,
      `class Form1 is Form {
  edited(e) { System.print("edited " + e.sender.name) }
  Text1_Change() { System.print("Text1_Change") }
  Button1_Click() {
    Text1.text = "a"
    Text2.text = "b"
  }
}
`,
    );
    const sample = await run(doc);
    await sample.fire("Button1", "Click");
    expect(sample.vm.output()).toBe("");
    expect(sample.get("Text1", "text")).toBe("a");
    // The user typing does reach both.
    await sample.fire("Text1", "Change");
    await sample.fire("Text2", "Change");
    expect(sample.vm.output()).toBe("Text1_Change\nedited Text2\n");
    sample.vm.dispose();
  });
});

describe("groups", () => {
  test("this.group is a List of the Group's controls in Tab order; controls lists all", async () => {
    let doc = keypad(`class Form1 is Form {
  Form_Load() {
    var digits = this.group("digits")
    System.print([digits is List, digits, this.group("none"), this.controls.count])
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
    expect(sample.vm.output()).toBe("[true, [Button1, Button2], [], 4]\n");
    expect(sample.get("Button1", "enabled")).toBe(false);
    expect(sample.get("Label1", "enabled")).toBe(true);
    sample.vm.dispose();
  });
});

describe("controls made at run time", () => {
  test("Button.new(), set it up, this.add it; its closure gets the Event", async () => {
    const sample = await run(
      keypad(`class Form1 is Form {
  Form_Load() {
    for (i in 1..3) {
      var b = Button.new()
      b.text = "#%(i)"
      b.move(i * 40, 50, 30, 30)
      b.group = "made"
      var n = i
      b.onClick {|e| Label1.text = "%(e.sender.text) was %(n)" }
      this.add(b)
    }
    System.print(this.group("made"))
    System.print(this.group("made")[0].name)
  }
}
`),
    );
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.vm.output()).toBe("[Button, Button, Button]\nnull\n");
    const made = sample.controls("Form1", "made");
    expect(made).toHaveLength(3);
    expect(sample.get(made[1]!, "left")).toBe(80);
    // Visible straight away: nothing is hidden by default.
    expect(sample.get(made[1]!, "visible")).toBe(true);
    await sample.fire(made[1]!, "Click");
    expect(sample.get("Label1", "text")).toBe("#2 was 2");
    sample.vm.dispose();
  });

  test("on<Event> {…}; null takes it off; remove takes the control off", async () => {
    const sample = await run(
      keypad(`class Form1 is Form {
  Form_Load() {
    _b = Button.new()
    _b.onClick {|e| pressed(e) }
    this.add(_b)
  }
  pressed(e) { System.print("pressed " + e.sender.toString) }
  Button1_Click() { _b.onClick(null) }
  Button2_Click() {
    _b.remove()
    System.print(this.controls.count)
    this.add(_b)
    System.print(this.controls.count)
  }
}
`),
    );
    const [made] = sample.controls("Form1").filter((id) => id.startsWith("rt_"));
    await sample.fire(made!, "Click");
    await sample.fire("Button1", "Click");
    await sample.fire(made!, "Click");
    await sample.fire("Button2", "Click");
    expect(sample.vm.output()).toBe("pressed Button\n4\n5\n");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("a closure runs after the control's own handler, with the same Event; a bad one is an error", async () => {
    const sample = await run(
      keypad(`class Form1 is Form {
  Form_Load() {
    Button1.onClick {|e| System.print("closure " + e.sender.name + " " + e.type) }
    this.onClick {|e| System.print("form closure " + e.sender.name) }
  }
  Button1_Click(e) { System.print("default " + e.sender.name) }
  Button2_Click() { Button1.onClick(42) }
}
`),
    );
    await sample.fire("Button1", "Click");
    await sample.fire("Form", "Click");
    expect(sample.vm.output()).toBe("default Button1\nclosure Button1 Click\nform closure Form1\n");
    expect(await sample.fire("Button2", "Click")).toBe(2);
    expect(
      sample.vm
        .errors()
        .map((e) => e.message)
        .join("\n"),
    ).toContain("onClick takes a function: onClick {|e| … }.");
    sample.vm.dispose();
  });
});

describe("one Event class (F6 menus, F11 controls, F17 drags)", () => {
  test("the prelude declares Event once; DragEvent is an Event; a menu Click gets the same class", async () => {
    let doc = keypad(`class Form1 is Form {
  Form_Load() {
    System.print([DragEvent.supertype == Event, KeyEvent.supertype == Event, MouseEvent.supertype == Event])
  }
  FileOpen_Click(e) { System.print(["menu", e is Event, e.type, e.sender.toString]) }
  shared(e) { System.print(["control", e is Event, e.type, e.sender.name]) }
}
`);
    doc = addMenuItem(doc, { parent: null, index: 0, text: "File", id: "m_file" }).doc;
    doc = addMenuItem(doc, { parent: "m_file", index: 0, text: "Open", id: "m_open" }).doc;
    doc = setHandler(doc, ["b1"], "Click", "shared");
    const source = preludeSource(preludeForms(replaceForm(blankProject(), "f_1", doc).forms));
    expect(source.match(/^class Event\b/gm)).toHaveLength(1);
    expect(source.match(/^class DragEvent is Event\b/gm)).toHaveLength(1);
    const sample = await run(doc);
    await sample.menu("FileOpen");
    await sample.fire("Button1", "Click");
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.vm.output()).toBe(
      "[true, true, true]\n[menu, true, Click, FileOpen]\n[control, true, Click, Button1]\n",
    );
    sample.vm.dispose();
  });
});
