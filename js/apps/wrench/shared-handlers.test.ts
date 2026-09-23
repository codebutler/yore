// F11 on the real Wren VM (over test-run's in-memory host): shared handlers
// that get the sender, Groups as lists, and controls made at run time —
// Button.new(), Me.add, remove(), on<Event> closures.

import { describe, expect, test } from "bun:test";
import { addControl, blankForm, setCode, setHandler, setProp, type FormDoc } from "./form-model.ts";
import { blankProject, replaceForm } from "./project-model.ts";
import { startTestRun } from "./test-run.ts";

/** Button1, Button2, a Label1 display and a CheckBox, with `code`. */
function keypad(code: string): FormDoc {
  let doc = blankForm();
  doc = addControl(doc, "button", { rect: { x: 0, y: 0 }, id: "b1" }).doc;
  doc = addControl(doc, "button", { rect: { x: 100, y: 0 }, id: "b2" }).doc;
  doc = addControl(doc, "label", { rect: { x: 0, y: 100 }, id: "l1" }).doc;
  doc = addControl(doc, "checkbox", { rect: { x: 0, y: 200 }, id: "k1" }).doc;
  doc = setProp(doc, "b1", "caption", "1");
  doc = setProp(doc, "b2", "caption", "2");
  doc = setProp(doc, "l1", "caption", "");
  return setCode(doc, code);
}

const run = (doc: FormDoc) => startTestRun(replaceForm(blankProject(), "f_1", doc));

describe("shared handlers", () => {
  test("controls of different types share one handler, which gets the sender", async () => {
    let doc = keypad(`class Form1 is Form {
  digitClick(sender) {
    Label1.caption = Label1.caption + sender.caption
    System.print([sender.name, sender is Button, sender == Button2])
  }
}
`);
    doc = setHandler(doc, ["b1", "b2", "k1"], "Click", "digitClick");
    const sample = await run(doc);
    await sample.fire("Button1", "Click");
    await sample.fire("Button2", "Click");
    await sample.fire("Check1", "Click");
    expect(sample.get("Label1", "caption")).toBe("12Check1");
    expect(sample.vm.output()).toBe(
      "[Button1, true, false]\n[Button2, true, true]\n[Check1, false, false]\n",
    );
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("a shared handler gets the event's own arguments after the sender", async () => {
    let doc = keypad(`class Form1 is Form {
  anyDown(sender, button, shift, x, y) { System.print([sender.name, button, x, y]) }
}
`);
    doc = setHandler(doc, ["b1", "l1"], "MouseDown", "anyDown");
    const sample = await run(doc);
    await sample.fire("Label1", "MouseDown", [2, 0, 5, 6]);
    expect(sample.vm.output()).toBe("[Label1, 2, 5, 6]\n");
    sample.vm.dispose();
  });

  test("no assignment keeps the default <Name>_<Event> handler; assigned replaces it", async () => {
    let doc = keypad(`class Form1 is Form {
  Button1_Click() { System.print("default") }
  shared(sender) { System.print("shared " + sender.name) }
}
`);
    doc = setHandler(doc, ["b2"], "Click", "shared");
    const sample = await run(doc);
    await sample.fire("Button1", "Click");
    await sample.fire("Button2", "Click");
    expect(sample.vm.output()).toBe("default\nshared Button2\n");
    sample.vm.dispose();
  });

  test("assigning a property raises the shared handler with its sender", async () => {
    let doc = blankForm();
    doc = addControl(doc, "textbox", { rect: { x: 0, y: 0 }, id: "t1" }).doc;
    doc = addControl(doc, "textbox", { rect: { x: 0, y: 40 }, id: "t2" }).doc;
    doc = addControl(doc, "button", { rect: { x: 0, y: 80 }, id: "b" }).doc;
    doc = setHandler(doc, ["t1", "t2"], "Change", "edited");
    doc = setCode(
      doc,
      `class Form1 is Form {
  edited(sender) { System.print("changed " + sender.name) }
  Button1_Click() { Text2.text = "hi" }
}
`,
    );
    const sample = await run(doc);
    await sample.fire("Button1", "Click");
    expect(sample.vm.output()).toBe("changed Text2\n");
    sample.vm.dispose();
  });
});

describe("groups", () => {
  test("Me.group lists a Group's controls in Tab order; Me.controls lists all", async () => {
    let doc = keypad(`class Form1 is Form {
  Form_Load() {
    System.print(Me.group("digits"))
    System.print(Me.group("none"))
    System.print(Me.controls.count)
    for (b in Me.group("digits")) b.enabled = false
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
    expect(sample.vm.output()).toBe("[Button1, Button2]\n[]\n4\n");
    expect(sample.get("Button1", "enabled")).toBe(false);
    expect(sample.get("Label1", "enabled")).toBe(true);
    sample.vm.dispose();
  });
});

describe("controls made at run time", () => {
  test("Button.new(), set it up, Me.add it; its closure gets the sender", async () => {
    const sample = await run(
      keypad(`class Form1 is Form {
  Form_Load() {
    for (i in 1..3) {
      var b = Button.new()
      b.caption = "#%(i)"
      b.move(i * 40, 50, 30, 30)
      b.group = "made"
      var n = i
      b.onClick {|sender| Label1.caption = "%(sender.caption) was %(n)" }
      Me.add(b)
    }
    System.print(Me.group("made"))
    System.print(Me.group("made")[0].name)
  }
}
`),
    );
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.vm.output()).toBe("[Button, Button, Button]\nnull\n");
    const made = sample.controls("Form1", "made");
    expect(made).toHaveLength(3);
    expect(sample.get(made[1]!, "left")).toBe(80);
    // Visible straight away: no hidden template.
    expect(sample.get(made[1]!, "visible")).toBe(true);
    await sample.fire(made[1]!, "Click");
    expect(sample.get("Label1", "caption")).toBe("#2 was 2");
    sample.vm.dispose();
  });

  test("on<Event> with a method name; null goes back; remove takes it off", async () => {
    let doc = keypad(`class Form1 is Form {
  Form_Load() {
    _b = Button.new()
    _b.onClick("pressed")
    Me.add(_b)
  }
  pressed(sender) { System.print("pressed " + sender.toString) }
  Button1_Click() { _b.onClick(null) }
  Button2_Click() {
    _b.remove()
    System.print(Me.controls.count)
    Me.add(_b)
    System.print(Me.controls.count)
  }
}
`);
    doc = setHandler(doc, [], "Click", null);
    const sample = await run(doc);
    const [made] = sample.controls("Form1").filter((id) => id.startsWith("rt_"));
    await sample.fire(made!, "Click");
    await sample.fire("Button1", "Click");
    await sample.fire(made!, "Click");
    await sample.fire("Button2", "Click");
    expect(sample.vm.output()).toBe("pressed Button\n4\n5\n");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("a closure on a designed control replaces its handler; a bad handler is an error", async () => {
    const sample = await run(
      keypad(`class Form1 is Form {
  Form_Load() { Button1.onClick {|sender| System.print("closure") } }
  Button1_Click() { System.print("default") }
  Button2_Click() { Button1.onClick(42) }
}
`),
    );
    await sample.fire("Button1", "Click");
    expect(sample.vm.output()).toBe("closure\n");
    expect(await sample.fire("Button2", "Click")).toBe(2);
    expect(
      sample.vm
        .errors()
        .map((e) => e.message)
        .join("\n"),
    ).toContain("onClick takes a function or a method name.");
    sample.vm.dispose();
  });
});
