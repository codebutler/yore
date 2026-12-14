// F7: several forms in one run, on the real Wren VM (test-run.ts's host).

import { describe, expect, test } from "bun:test";
import { addControl, setCode, setProp, type WindowDoc } from "./form-model.ts";
import { addCommand, setCommandProp } from "./command-model.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";
import {
  STARTUP_MAIN,
  addForm,
  addModule,
  blankProject,
  replaceForm,
  setModuleCode,
  setProjectInfo,
  type ProjectDoc,
} from "./project-model.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";
import { createFakes } from "./testing/fakes.ts";
import { startProgramHost } from "./testing/program-host.ts";

/** The fixtures write their handlers as `button1_Click`; test-wiring.ts
 *  wires them, as the Events panel would. */
const startTestRun: typeof startRun = (p, ...rest) => startRun(wireByName(p), ...rest);

function withButton(doc: WindowDoc, id: string): WindowDoc {
  return addControl(doc, "Button", { rect: { x: 10, y: 10 }, id }).doc;
}

/** Window1 and Window2, each with a control named button1 (names belong to
 *  their form, M2), with the code given. */
function project(code1: string, code2: string, module = ""): ProjectDoc {
  let p = blankProject();
  p = addForm(p, "f_2").project;
  p = replaceForm(p, "f_1", setCode(withButton(p.forms[0].doc, "c_1"), code1));
  const two = addControl(p.forms[1].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_2" });
  p = replaceForm(p, "f_2", setCode(two.doc, code2));
  if (module) p = setModuleCode(addModule(p, "m_1").project, "m_1", module);
  return p;
}

describe("forms in one run", () => {
  test("a later click runs while an earlier handler sleeps", async () => {
    let doc = blankProject().forms[0].doc;
    doc = addControl(doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
    doc = addControl(doc, "Button", { rect: { x: 10, y: 50 }, id: "c_2" }).doc;
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
import "std/time" for Time
class Window1 is Window {
  button1_Click() {
    Time.sleep(80)
    System.print("slept")
  }
  button2_Click() { System.print("two") }
}`,
    );
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    try {
      const first = run.fire("button1", "Click");
      await new Promise((resolve) => setTimeout(resolve, 10));
      const second = run.fire("button2", "Click");
      await Promise.all([first, second]);
      expect(run.vm.output()).toBe("two\nslept\n");
    } finally {
      await run.vm.dispose();
    }
  });
  test("a form KeyDown refuses Ctrl+S while its command remains runnable", async () => {
    let doc = addCommand(blankProject().forms[0].doc, {
      parent: null,
      index: 0,
      text: "Save",
      id: "c_save",
    }).doc;
    doc = setCommandProp(doc, "c_save", "shortcut", "Ctrl+S");
    doc = setCode(
      doc,
      `
import "gui/toolkit" for Window
class Window1 is Window {
  Window_KeyDown(e) {
    if (e.ctrl && e.key == "s") e.preventDefault()
  }
  save_Run() { System.print("saved") }
}
`,
    );
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    try {
      const sample = {
        key: "s",
        code: "KeyS",
        ctrl: true,
        meta: false,
        alt: false,
        shift: false,
        inText: false,
      };
      await run.fire("Window", "KeyDown", { ...sample, serial: 83 });
      expect(run.vm.output()).not.toContain("saved");
      expect(windowSystem(run.formWindow()).runCommandKeys(sample)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(run.vm.output()).toBe("saved\n");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });
  test("a placed Input KeyDown filters a digit from typed keys", async () => {
    let doc = addControl(blankProject().forms[0].doc, "Input", {
      rect: { x: 10, y: 10 },
      id: "c_input",
    }).doc;
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  input1_KeyDown(e) {
    if (e.key == "1") e.preventDefault()
  }
}
`,
    );
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    try {
      for (const letter of "a1b")
        await run.fire("input1", "KeyDown", {
          key: letter,
          code: `Key${letter.toUpperCase()}`,
          serial: letter.charCodeAt(0),
        });
      expect(run.get("input1", "value")).toBe("ab");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("Enter presses a form Default button after its Input KeyDown lets go", async () => {
    let doc = addControl(blankProject().forms[0].doc, "Input", {
      rect: { x: 10, y: 10 },
      id: "c_input",
    }).doc;
    doc = addControl(doc, "Button", { rect: { x: 10, y: 50 }, id: "c_default" }).doc;
    doc = setProp(doc, "c_default", "defaultButton", true);
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  input1_KeyDown(e) { System.print("key %(e.key)") }
  button1_Click() { System.print("default") }
}
`,
    );
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    try {
      await run.fire("input1", "KeyDown", { key: "Enter", code: "Enter", serial: 13 });
      expect(run.vm.output()).toBe("key Enter\ndefault\n");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("a KeyDown may show a dialog while its Input receives another key", async () => {
    let p = project(
      `import "gui/toolkit" for Window
class Window1 is Window {
  input1_KeyDown(e) {
    if (e.key == "Enter") {
      System.print("before dialog")
      Windows.Window2.showDialog()
      System.print("after dialog")
    }
  }
  button1_Click() { System.print("outer default") }
}
`,
      `import "gui/toolkit" for Window
class Window2 is Window {
  input1_KeyDown(e) { System.print("inner key %(e.key)") }
  button1_Click() { close("done") }
}
`,
    );
    let one = addControl(p.forms[0].doc, "Input", { rect: { x: 10, y: 50 }, id: "c_input" }).doc;
    one = setProp(one, "c_1", "defaultButton", true);
    p = replaceForm(p, "f_1", one);
    const two = addControl(p.forms[1].doc, "Input", { rect: { x: 10, y: 50 }, id: "c_inner" });
    p = replaceForm(p, "f_2", two.doc);
    const run = await startTestRun(p);
    try {
      run.modal("Window2.input1", "KeyDown", { key: "b", code: "KeyB", serial: 98 });
      run.modal("Window2.button1", "Click");
      await run.fire("input1", "KeyDown", { key: "Enter", code: "Enter", serial: 13 });
      expect(run.vm.output()).toContain("inner key b");
      expect(run.vm.output()).toContain("outer default");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });
  test("Window2's Load timer opens its dialog after show and hide/re-show", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() { Windows.Window2.show() }
}
`,
        `import "gui/toolkit" for Window
import "std/timers" for Timers
import "system/dialog" for Dialog
class Window2 is Window {
  Window_Load() { Timers.every(100) { Dialog.alert("Window2 tick") } }
}
`,
      ),
    );
    try {
      await run.fire("button1", "Click");
      const [timer] = run.timers();
      expect(timer).toMatchObject({ kind: "every", formId: "f_2" });
      await run.tick(timer.id);
      expect(run.messages).toEqual(["Window2 tick"]);
      expect(await run.vm.interpret("Windows.Window2.hide()\nWindows.Window2.show()")).toBe(0);
      await run.tick(timer.id);
      expect(run.messages).toEqual(["Window2 tick", "Window2 tick"]);
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("show / hide / close: Window_Load once per load, Window_Unload on close", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("load 1") }
  button1_Click() { Windows.Window2.show() }
}
`,
        `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load() { System.print("load 2") }
  Window_Unload() { System.print("unload 2") }
  button1_Click() { this.hide() }
}
`,
      ),
    );
    expect(run.shown()).toEqual(["Window1"]);
    await run.fire("button1", "Click");
    expect(run.shown()).toEqual(["Window1", "Window2"]);
    await run.fire("Window2.button1", "Click");
    // Hidden, still loaded: showing again does not run Window_Load again.
    expect(run.shown()).toEqual(["Window1"]);
    expect(run.loaded()).toEqual(["Window1", "Window2"]);
    await run.fire("button1", "Click");
    expect(run.vm.interpret("Windows.Window2.close()")).resolves.toBe(0);
    await Bun.sleep(0);
    expect(run.loaded()).toEqual(["Window1"]);
    expect(run.vm.output()).toBe("load 1\nload 2\nunload 2\n");
    expect(run.vm.errors()).toEqual([]);
    await run.vm.dispose();
  });

  test("this is the form; a nested load runs as the loading form and gives it back", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    System.print(this.toString)
    Windows.Window2.show()
    System.print(toString)
  }
}
`,
        `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load() { System.print("in " + this.toString) }
}
`,
      ),
    );
    await run.fire("button1", "Click");
    expect(run.vm.output()).toBe("Window1\nin Window2\nWindow1\n");
    await run.vm.dispose();
  });

  test("touching an unloaded form's control loads it (Window_Load runs first)", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    Windows.Window2.button1.text = "set from Window1"
    System.print(Windows.Window2.visible)
  }
}
`,
        `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load() { button1.text = "loaded" }
}
`,
      ),
    );
    expect(run.loaded()).toEqual(["Window1"]);
    await run.fire("button1", "Click");
    expect(run.loaded()).toEqual(["Window1", "Window2"]);
    expect(run.get("Window2.button1", "text")).toBe("set from Window1");
    expect(run.get("Window1.button1", "text")).toBe("button1");
    expect(run.vm.output()).toBe("false\n");
    await run.vm.dispose();
  });

  test("showDialog(arg) waits: its Load gets e.arg, the dialog's events run inside the caller, close(result) returns", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    System.print("before")
    var answer = Windows.Window2.showDialog("hello")
    System.print("after: %(answer)")
  }
}
`,
        `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load(e) { button1.text = e.arg }
  button1_Click() {
    System.print("in dialog: " + button1.text)
    close(button1.text + "!")
  }
}
`,
      ),
    );
    // The user clicks the dialog's button while button1_Click waits in showDialog.
    run.modal("Window2.button1", "Click");
    await run.fire("button1", "Click");
    expect(run.vm.output()).toBe("before\nin dialog: hello\nafter: hello!\n");
    // A dialog unloads: the next showDialog loads it fresh.
    expect(run.loaded()).toEqual(["Window1"]);
    expect(run.vm.errors()).toEqual([]);
    await run.vm.dispose();
  });

  test("a failed dialog event leaves its waiting caller alive and a later click closes it", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    System.print("before")
    System.print("answer: %(Windows.Window2.showDialog())")
  }
  Window_Click() { System.print("later") }
}`,
        `import "gui/toolkit" for Window
class Window2 is Window {
  __clicks as Num
  button1_Click() {
    __clicks = (__clicks == null ? 0 : __clicks) + 1
    if (__clicks == 1) Fiber.abort("dialog failed")
    close("ok")
  }
}`,
      ),
      { holdDialogs: true },
    );
    try {
      const waiting = run.fire("button1", "Click");
      for (let i = 0; i < 100 && !run.shown().includes("Window2"); i++)
        await new Promise((resolve) => setTimeout(resolve, 1));
      expect(run.shown()).toContain("Window2");
      const failedClick = run.fire("Window2.button1", "Click");
      for (let i = 0; i < 100 && !run.vm.errors().length; i++)
        await new Promise((resolve) => setTimeout(resolve, 1));
      expect(run.vm.errors().some((error) => error.message.includes("dialog failed"))).toBe(true);
      expect(run.shown()).toContain("Window2");
      expect(run.vm.output()).toBe("before\n");
      const closingClick = run.fire("Window2.button1", "Click");
      await Promise.all([waiting, failedClick, closingClick]);
      expect(run.vm.output()).toBe("before\nanswer: ok\n");
      await run.fire("Window", "Click", {}, "Window1");
      expect(run.vm.output()).toContain("later");
    } finally {
      await run.vm.dispose();
    }
  });

  test("a timer failure during a handler's tried sleep leaves the handler waiting", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
import "std/time" for Time
import "std/timers" for Timers
class Window1 is Window {
  Window_Load() { Timers.after(1000) { Fiber.abort("tick failed") } }
  button1_Click() {
    var f = Fiber.new {
      Time.sleep(80)
      System.print("woke")
      return null
    }
    System.print("try: %(f.try())")
  }
}`,
        `import "gui/toolkit" for Window
class Window2 is Window {}`,
      ),
    );
    try {
      const waiting = run.fire("button1", "Click");
      await new Promise((resolve) => setTimeout(resolve, 10));
      const timer = run.timers()[0];
      expect(timer).toBeDefined();
      const ticking = run.tick(timer.id);
      for (let i = 0; i < 100 && !run.vm.errors().length; i++)
        await new Promise((resolve) => setTimeout(resolve, 1));
      expect(run.vm.errors().some((error) => error.message.includes("tick failed"))).toBe(true);
      expect(run.vm.output()).not.toContain("woke");
      await Promise.all([waiting, ticking]);
      expect(run.vm.output()).toBe("woke\ntry: null\n");
    } finally {
      await run.vm.dispose();
    }
  });

  test("a failing Unload still closes the dialog: its error is the block's, and showDialog answers null", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() { System.print("answer: %(Windows.Window2.showDialog())") }
}`,
        `import "gui/toolkit" for Window
import "std/time" for Time
class Window2 is Window {
  Window_Unload() {
    System.print("unload")
    Time.sleep(20)
    Fiber.abort("unload failed")
  }
}`,
      ),
      { holdDialogs: true },
    );
    try {
      run.modalClose("Window2");
      await run.fire("button1", "Click");
      expect(run.vm.errors().some((error) => error.message.includes("unload failed"))).toBe(true);
      expect(run.shown()).not.toContain("Window2");
      expect(run.loaded()).toEqual(["Window1"]);
      expect(run.vm.output()).toBe("unload\nanswer: null\n");
    } finally {
      await run.vm.dispose();
    }
  });

  test("a dialog may park a second dialog and return to the outer caller", async () => {
    let p = project(
      `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() { System.print("outer %(Windows.Window2.showDialog())") }
}`,
      `import "gui/toolkit" for Window
class Window2 is Window {
  button1_Click() {
    System.print("inner %(Windows.Window3.showDialog())")
    close("two")
  }
}`,
    );
    p = addForm(p, "f_3").project;
    const three = setCode(
      withButton(p.forms[2].doc, "c_3"),
      `import "gui/toolkit" for Window
class Window3 is Window {
  button1_Click() { close("three") }
}`,
    );
    p = replaceForm(p, "f_3", three);
    const run = await startTestRun(p);
    try {
      run.modal("Window2.button1", "Click");
      run.modal("Window3.button1", "Click");
      await run.fire("button1", "Click");
      expect(run.vm.output()).toBe("inner three\nouter two\n");
      expect(run.loaded()).toEqual(["Window1"]);
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("a dialog's close button (or close()) returns null; hide() cannot end it", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    System.print(Windows.Window2.showDialog())
  }
}
`,
        `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Unload() { System.print("unload %(this)") }
}
`,
      ),
    );
    run.modalClose("Window2");
    await run.fire("button1", "Click");
    expect(run.vm.output()).toBe("unload Window2\nnull\n");
    expect(run.loaded()).toEqual(["Window1"]);
    await run.vm.dispose();
  });

  test("showDialog refuses a form already loaded; a dialog that closes in Window_Load never shows", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    Windows.Window2.load()
    Windows.Window2.showDialog()
  }
  Window_Click() {
    Windows.Window2.close()
    System.print(Windows.Window2.showDialog(42))
  }
}
`,
        `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load(e) {
    if (e.arg == 42) close("early")
  }
}
`,
      ),
    );
    expect(await run.fire("button1", "Click")).toBe(2);
    expect(
      run.vm
        .errors()
        .map((e) => e.message)
        .join("\n"),
    ).toContain("the window is already loaded: close() it first");
    run.vm.reset();
    await run.fire("Window", "Click");
    expect(run.vm.output()).toBe("early\n");
    expect(run.shown()).toEqual(["Window1"]);
    await run.vm.dispose();
  });

  test("setting a control on another form loads it but raises nothing (M1.2)", async () => {
    let p = project(
      `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    Windows.Window2.input1.value = "x"
    System.print("back in %(this)")
  }
}
`,
      `import "gui/toolkit" for Window
class Window2 is Window {
  input1_Input() { System.print("change on %(this)") }
}
`,
    );
    const two = addControl(p.forms[1].doc, "Input", { rect: { x: 10, y: 50 }, id: "c_t" });
    p = replaceForm(p, "f_2", two.doc);
    const run = await startTestRun(p);
    await run.fire("button1", "Click");
    expect(run.vm.output()).toBe("back in Window1\n");
    expect(run.loaded()).toEqual(["Window1", "Window2"]);
    await run.vm.dispose();
  });

  test("Main.run() starts the program from a module; modules and forms see each other", async () => {
    let p = project(
      `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("greeting: " + Store.greeting) }
}
`,
      `import "gui/toolkit" for Window
class Window2 is Window {
}
`,
      `class Main {
  static run() {
    System.print("main")
    Windows.Window1.show()
  }
}
class Store {
  static greeting { "hi from %(Windows.Window1)" }
}
`,
    );
    p = setProjectInfo(p, { startup: STARTUP_MAIN });
    const run = await startTestRun(p);
    expect(run.vm.output()).toBe("main\ngreeting: hi from Window1\n");
    expect(run.shown()).toEqual(["Window1"]);
    await run.vm.dispose();
  });
});

describe("copies of a form (G3.3)", () => {
  /** Window1 (a button) opens notes; Note is a form with a label, made once
   *  per path by its own constructor. */
  function notes(noteCode: string): ProjectDoc {
    let p = blankProject();
    p = replaceForm(
      p,
      "f_1",
      setCode(
        withButton(p.forms[0].doc, "c_1"),
        `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    Note.open("/a")
    Note.open("/b")
    Note.open("/a")
  }
}
`,
      ),
    );
    p = addForm(p, "f_2").project;
    const base = p.forms[1].doc;
    const labelled = addControl(
      { ...base, form: { ...base.form, name: "Note", text: "Note" } },
      "Text",
      { rect: { x: 10, y: 10 }, id: "c_note" },
    ).doc;
    return replaceForm(p, "f_2", setCode(labelled, noteCode));
  }
  const NOTE = `import "gui/toolkit" for Window
class Note is Window {
  construct new(path) {
    _path = path
    this.key = path
    text1.text = path
  }
  static open(path) {
    var note = Windows.find(Note, path)
    if (note == null) note = Note.new(path)
    note.show()
  }
  Window_Load(e) { System.print("load %(_path)") }
  text1_Click(e) { System.print("clicked %(_path)") }
}
`;

  test("Note.new(path) makes a copy with its own controls, events and key", async () => {
    const run = await startTestRun(notes(NOTE));
    expect(await run.fire("button1", "Click")).toBe(0);
    // One copy per path: the second /a found the first by its key.
    expect(run.copies()).toEqual([
      { id: "f_2~1", name: "Note", loaded: true, shown: true },
      { id: "f_2~2", name: "Note", loaded: true, shown: true },
    ]);
    expect(run.vm.output()).toBe("load /a\nload /b\n");
    // Its key is its Wren's.
    expect(await run.vm.interpret('System.print(Windows.find(Note, "/b").key)')).toBe(0);
    expect(run.vm.output()).toEndWith("/b\n");
    // Each copy has its own label, and its events run on that copy.
    expect(run.controlOf("f_2~1", "text1")).toBe("/a");
    expect(run.controlOf("f_2~2", "text1")).toBe("/b");
    expect(await run.fire("c_note~2", "Click")).toBe(0);
    expect(run.vm.output()).toContain("clicked /b\n");
    // Loaded names include the live copies once; the default is untouched.
    expect(run.loaded()).toEqual(["Window1", "Note"]);
    expect(() => run.formWindow("f_2")).toThrow("has not been used yet");
  });

  test("a closed copy is not found again: opening its path makes a new one", async () => {
    const run = await startTestRun(notes(NOTE));
    await run.fire("button1", "Click");
    expect(await run.vm.interpret('Windows.find(Note, "/a").close()')).toBe(0);
    expect(run.copies()[0]).toMatchObject({ id: "f_2~1", loaded: false, shown: false });
    expect(await run.vm.interpret('Note.open("/a")')).toBe(0);
    expect(run.copies().map((c) => [c.id, c.loaded])).toEqual([
      ["f_2~1", false],
      ["f_2~2", true],
      ["f_2~3", true],
    ]);
    expect(run.vm.output()).toBe("load /a\nload /b\nload /a\n");
  });
});

describe("verbs (G3.4)", () => {
  test("Apps.tell reaches Verbs.<verb>(args) in the program, and answers what it returns", async () => {
    let p = project(
      `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {}
}
`,
      `import "gui/toolkit" for Window
class Window2 is Window {}
`,
      `class Verbs {
  static addNote(args) {
    Notes.all.add(args["text"])
    return Notes.all.count
  }
  static count() { Notes.all.count }
}
class Notes {
  static all {
    if (__all == null) __all = []
    return __all
  }
}
`,
    );
    p = setProjectInfo(p, {});
    const run = await startTestRun(p);
    expect(await run.tell("addNote", { text: "milk" })).toBe(1);
    expect(await run.tell("addNote", { text: "eggs" })).toBe(2);
    expect(await run.tell("count")).toBe(2);
    {
      expect(run.tell("missing")).rejects.toThrow("VERB_NOT_IMPLEMENTED");
      await Promise.resolve();
    }
  });

  test("the verbs are what the program registered with Program.onVerb, Verbs class or not", async () => {
    const p = project(
      `import "gui/toolkit" for Window
import "system/program" for Program
class Window1 is Window {
  Window_Load() {
    Program.onVerb("greet") {|req| req.answer("Hello, %(req.args["name"])") }
    Program.onVerb("refuse") {|req| req.fail("not today") }
  }
}
`,
      `import "gui/toolkit" for Window
class Window2 is Window {}
`,
    );
    const run = await startTestRun(p);
    expect(await run.tell("greet", { name: "Ada" })).toBe("Hello, Ada");
    {
      expect(run.tell("refuse")).rejects.toThrow("not today");
      await Promise.resolve();
    }
    {
      expect(run.tell("count")).rejects.toThrow("VERB_NOT_IMPLEMENTED");
      await Promise.resolve();
    }
  });

  test("a verb asked while a form waits on a dialog runs inside that wait: answered, or failing with its own error", async () => {
    const run = await startTestRun(
      project(
        `import "gui/toolkit" for Window
import "system/program" for Program
class Window1 is Window {
  Window_Load() {
    Program.onVerb("greet") {|req|
      System.print("greet %(req.args["name"])")
      req.answer("Hello, %(req.args["name"])")
    }
    Program.onVerb("boom") {|req| Fiber.abort("verb boom") }
  }
  button1_Click() { System.print("answer: %(Windows.Window2.showDialog())") }
}
`,
        `import "gui/toolkit" for Window
class Window2 is Window {
  button1_Click() { close("done") }
}
`,
      ),
    );
    try {
      // Window1's handler is parked in showDialog while the verbs are asked.
      let asks: Promise<unknown>[] = [];
      run.modalDo(() => {
        asks = [
          run.tell("greet", { name: "Ada" }),
          run.tell("boom"),
          run.tell("greet", { name: "Grace" }),
        ];
        for (const a of asks) a.catch(() => {});
      });
      run.modal("Window2.button1", "Click");
      await run.fire("button1", "Click");
      // The verbs ran inside the wait, before showDialog returned.
      expect(run.vm.output()).toBe("greet Ada\ngreet Grace\nanswer: done\n");
      expect(asks).toHaveLength(3);
      expect(await asks[0]).toBe("Hello, Ada");
      {
        expect(asks[1]).rejects.toThrow("verb boom");
        await Promise.resolve();
      }
      expect(await asks[2]).toBe("Hello, Grace");
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("the close box (R3)", () => {
  const code = `import "gui/toolkit" for Window
import "system/tray" for Tray
class Window1 is Window {
  Window_Load() { Tray.add({"id": "main"}) }
  Window_Unload() { System.print("unload") }
}`;
  const closingToTray = (on: boolean): ProjectDoc => {
    const p = replaceForm(blankProject(), "f_1", setCode(blankProject().forms[0].doc, code));
    return { ...p, project: { ...p.project, app: { ...p.project.app, closeToTray: on } } };
  };
  const loaded = async (run: Awaited<ReturnType<typeof startTestRun>>) => {
    await run.vm.interpret("System.print(Windows.Window1.isLoaded())", { library: true });
    return run.vm.output().trim().split("\n").at(-1);
  };

  test("closing to the tray, it hides the form while the program has an icon there", async () => {
    // The tray is a stand-in of its own (testing/stand-ins.ts).
    const run = await startTestRun(closingToTray(true), {
      fakes: createFakes({ standIns: true }),
    });
    try {
      expect(run.vm.errors()).toEqual([]);
      expect(await run.close()).toBe(0);
      expect(run.vm.output()).not.toContain("unload");
      expect(await loaded(run)).toBe("true");
      // No icon left: the close box closes it, its Unload first.
      await run.vm.interpret('import "system/tray" for Tray\nTray.remove("main")', {
        library: true,
      });
      expect(await run.close()).toBe(0);
      expect(run.vm.output()).toContain("unload");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("without close to tray, it closes whatever the tray holds", async () => {
    const run = await startTestRun(closingToTray(false), {
      fakes: createFakes({ standIns: true }),
    });
    try {
      expect(await run.close()).toBe(0);
      expect(run.vm.output()).toContain("unload");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("the debugger and the form's glue", () => {
  test("an error that starts in the glue stops; one passing through it after a stop does not stop again", async () => {
    const pauses: { reason: string; message?: string }[] = [];
    const run = await startProgramHost(
      wireByName(
        project(
          `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    var f = Fiber.new { Windows.Window2.showDialog() }
    f.try()
  }
}`,
          `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load() { this.hide() }
}`,
        ),
      ),
      {
        thread: "worker",
        debug: {
          breakpoints: () => new Map(),
          onPause: (pause, debug) => {
            pauses.push({
              reason: pause.reason,
              ...(pause.message ? { message: pause.message } : {}),
            });
            debug.debugger.resume("continue");
          },
        },
      },
    );
    try {
      await run.fire("button1", "Click");
      const errors = pauses.filter((p) => p.reason === "error");
      // hide() refused in the glue (a dialog ends with close): it stops.
      expect(errors.some((p) => p.message?.includes("is a dialog"))).toBe(true);
      // The show's "Load failed" passes through the base class after that
      // stop: no second stop.
      expect(errors.filter((p) => p.message?.includes("Load failed"))).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });
});
