// F7: several forms in one run, on the real Wren VM (test-run.ts's host).

import { describe, expect, test } from "bun:test";
import { addControl, setCode, type FormDoc } from "./form-model.ts";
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
import { startTestRun } from "./test-run.ts";

function withButton(doc: FormDoc, id: string): FormDoc {
  return addControl(doc, "button", { rect: { x: 10, y: 10 }, id }).doc;
}

/** Form1 (Button1) and Form2 (Button2), with the code given. */
function project(code1: string, code2: string, module = ""): ProjectDoc {
  let p = blankProject();
  p = addForm(p, "f_2").project;
  p = replaceForm(p, "f_1", setCode(withButton(p.forms[0]!.doc, "c_1"), code1));
  const two = addControl(p.forms[1]!.doc, "button", {
    rect: { x: 10, y: 10 },
    id: "c_2",
    taken: ["Button1"],
  });
  p = replaceForm(p, "f_2", setCode(two.doc, code2));
  if (module) p = setModuleCode(addModule(p, "m_1").project, "m_1", module);
  return p;
}

describe("forms in one run", () => {
  test("show / hide / close: Form_Load once per load, Form_Unload on close", async () => {
    const run = await startTestRun(
      project(
        `class Form1 is Form {
  Form_Load() { System.print("load 1") }
  Button1_Click() { Forms.Form2.show() }
}
`,
        `class Form2 is Form {
  Form_Load() { System.print("load 2") }
  Form_Unload() { System.print("unload 2") }
  Button2_Click() { Me.hide() }
}
`,
      ),
    );
    expect(run.shown()).toEqual(["Form1"]);
    await run.fire("Button1", "Click");
    expect(run.shown()).toEqual(["Form1", "Form2"]);
    await run.fire("Button2", "Click");
    // Hidden, still loaded: showing again does not run Form_Load again.
    expect(run.shown()).toEqual(["Form1"]);
    expect(run.loaded()).toEqual(["Form1", "Form2"]);
    await run.fire("Button1", "Click");
    expect(run.vm.interpret("Forms.Form2.close()")).resolves.toBe(0);
    await Bun.sleep(0);
    expect(run.loaded()).toEqual(["Form1"]);
    expect(run.vm.output()).toBe("load 1\nload 2\nunload 2\n");
    expect(run.vm.errors()).toEqual([]);
    run.vm.dispose();
  });

  test("Me is the form whose event runs; a nested show restores it", async () => {
    const run = await startTestRun(
      project(
        `class Form1 is Form {
  Button1_Click() {
    System.print(Me.name)
    Forms.Form2.show()
    System.print(Me.name)
  }
}
`,
        `class Form2 is Form {
  Form_Load() { System.print("in " + Me.name) }
}
`,
      ),
    );
    await run.fire("Button1", "Click");
    expect(run.vm.output()).toBe("Form1\nin Form2\nForm1\n");
    run.vm.dispose();
  });

  test("touching an unloaded form's control loads it (Form_Load runs first)", async () => {
    const run = await startTestRun(
      project(
        `class Form1 is Form {
  Button1_Click() {
    Button2.caption = "set from Form1"
    System.print(Forms.Form2.visible)
  }
}
`,
        `class Form2 is Form {
  Form_Load() { Button2.caption = "loaded" }
}
`,
      ),
    );
    expect(run.loaded()).toEqual(["Form1"]);
    await run.fire("Button1", "Click");
    expect(run.loaded()).toEqual(["Form1", "Form2"]);
    expect(run.get("Button2", "caption")).toBe("set from Form1");
    expect(run.vm.output()).toBe("false\n");
    run.vm.dispose();
  });

  test("show(true) waits: the modal form's events run inside the caller", async () => {
    const run = await startTestRun(
      project(
        `class Form1 is Form {
  Button1_Click() {
    System.print("before")
    Forms.Form2.show(true)
    System.print("after: " + Button2.caption)
  }
}
`,
        `class Form2 is Form {
  Button2_Click() {
    Button2.caption = "clicked"
    System.print("in dialog")
    Me.hide()
  }
}
`,
      ),
    );
    // The user clicks the dialog's button while Button1_Click waits in show(true).
    run.modal("Button2", "Click");
    await run.fire("Button1", "Click");
    expect(run.vm.output()).toBe("before\nin dialog\nafter: clicked\n");
    expect(run.shown()).toEqual(["Form1"]);
    run.vm.dispose();
  });

  test("a modal form's close button unloads it and ends the wait", async () => {
    const run = await startTestRun(
      project(
        `class Form1 is Form {
  Button1_Click() {
    Forms.Form2.show(true)
    System.print("done")
  }
}
`,
        `class Form2 is Form {
  Form_Unload() { System.print("unload") }
}
`,
      ),
    );
    run.modalClose("Form2");
    await run.fire("Button1", "Click");
    expect(run.vm.output()).toBe("unload\ndone\n");
    expect(run.loaded()).toEqual(["Form1"]);
    run.vm.dispose();
  });

  test("setting a control on another form raises ITS form's handler, with Me = that form", async () => {
    let p = project(
      `class Form1 is Form {
  Button1_Click() {
    Text1.text = "x"
    System.print("back in " + Me.name)
  }
}
`,
      `class Form2 is Form {
  Text1_Change() { System.print("change on " + Me.name) }
}
`,
    );
    const two = addControl(p.forms[1]!.doc, "textbox", { rect: { x: 10, y: 50 }, id: "c_t" });
    p = replaceForm(p, "f_2", two.doc);
    const run = await startTestRun(p);
    await run.fire("Button1", "Click");
    expect(run.vm.output()).toBe("change on Form2\nback in Form1\n");
    expect(run.loaded()).toEqual(["Form1", "Form2"]);
    run.vm.dispose();
  });

  test("Main.run() starts the program from a module; modules and forms see each other", async () => {
    let p = project(
      `class Form1 is Form {
  Form_Load() { System.print("greeting: " + Store.greeting) }
}
`,
      `class Form2 is Form {
}
`,
      `class Main {
  static run() {
    System.print("main")
    Forms.Form1.show()
  }
}
class Store {
  static greeting { "hi from " + Forms.Form1.name }
}
`,
    );
    p = setProjectInfo(p, { startup: STARTUP_MAIN });
    const run = await startTestRun(p);
    expect(run.vm.output()).toBe("main\ngreeting: hi from Form1\n");
    expect(run.shown()).toEqual(["Form1"]);
    run.vm.dispose();
  });
});
