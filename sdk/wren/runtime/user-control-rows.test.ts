import { required as requireFixture } from "../../std/testing/required.ts";
// A UserControl's own bound rows (F16 § 5, § 6): a Repeater on a
// UserControl's surface builds its rows from the UserControl's Items, its
// rows follow the cell, the UserControl's tray is made before its bound rows,
// and at unload its bindings go with it, so a reload does not bind twice.

import { describe, expect, test } from "bun:test";
import {
  addUserControl,
  blankProject,
  parseProject,
  replaceForm,
  serializeProject,
  type ProjectDoc,
} from "./project-model.ts";
import { addControl, blankForm, setBind, setCode } from "./form-model.ts";
import { startTestRun } from "./test-run.ts";

/** A UserControl `List` whose Repeater shows its tray Signal `items`, one
 *  Label per item, placed once on Window1. */
function listProject(opts: { share?: boolean } = {}): ProjectDoc {
  let p = addUserControl(blankProject(), "u_list").project;
  const unit = requireFixture(
    p.userControls.find((u) => u.id === "u_list"),
    'user-control-rows.test.ts:22: expected p.userControls.find((u) => u.id === "u_list")',
  );
  let doc = addControl(unit.doc, "Repeater", {
    rect: { x: 0, y: 0, width: 200, height: 120 },
    id: "c_rep",
    name: "rep",
  }).doc;
  doc = addControl(doc, "Text", {
    rect: { x: 0, y: 0, width: 200, height: 20 },
    id: "c_label",
    name: "itemText",
    parent: "c_rep",
  }).doc;
  doc = setBind(doc, "c_rep", "items", { formula: "items" });
  // The formula prints each time it runs, so a row built late shows.
  doc = setBind(doc, "c_label", "text", { formula: `System.print("row %(item)") && item` });
  doc = {
    ...doc,
    tray: [
      { id: "t_items", kind: "Signal", name: "items", value: '["a", "b"]', props: {} },
      // A Share with no Session row: named after its owner (a UserControl
      // has no title).
      ...(opts.share ? [{ id: "t_share", kind: "Share", name: "share", props: {} }] : []),
    ],
  };
  doc = setCode(doc, `class ${unit.doc.form.name} is UserControl {\n}\n`);
  p = {
    ...p,
    userControls: p.userControls.map((u) => (u.id === "u_list" ? { ...u, doc } : u)),
  };
  let host = addControl(blankForm(), unit.doc.form.name, {
    rect: { x: 0, y: 0, width: 200, height: 120 },
    id: "c_part",
    name: "part",
  }).doc;
  host = setCode(host, 'import "gui/toolkit" for Window\nclass Window1 is Window {\n}\n');
  return replaceForm(p, "f_1", host);
}

describe("a Repeater inside a UserControl", () => {
  test("builds its rows, follows its Items, and binds once across reloads", async () => {
    // Through its file: a UserControl keeps its tray when saved.
    const run = await startTestRun(parseProject(serializeProject(listProject())));
    try {
      expect(run.vm.errors()).toEqual([]);
      const texts = () => run.rows("c_part/c_rep").map((r) => run.get(r.itemText, "text"));
      expect(texts()).toEqual(["a", "b"]);
      await run.vm.interpret('Windows.Window1.part.items.set(["x", "y", "z"])');
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(texts()).toEqual(["x", "y", "z"]);
      // Unload: its bound rows go with it. Its old cell, written after the
      // form closed, builds no row.
      run.vm.reset();
      await run.vm.interpret(
        'var oldItems = Windows.Window1.part.items\nWindows.Window1.close()\noldItems.set(["late"])',
      );
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(run.vm.output()).not.toContain("row late");
      // Reload: the fresh copy's rows are its own Items.
      await run.vm.interpret("Windows.Window1.show()");
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(texts()).toEqual(["a", "b"]);
      await run.vm.interpret('Windows.Window1.part.items.set(["q"])');
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(texts()).toEqual(["q"]);
    } finally {
      await run.vm.dispose();
    }
  });
});

/** The UserControl alone as a library, and a program whose form imports it. */
async function libraryRun(whole: ProjectDoc) {
  const LIB = "/Home/Library/Wrench/Controls/Lists.wrench";
  const name = whole.userControls[0].doc.form.name;
  const library: ProjectDoc = {
    ...whole,
    project: { ...whole.project, name: "Lists", startup: "main" },
    forms: [],
  };
  const program: ProjectDoc = {
    ...whole,
    userControls: [],
    forms: whole.forms.map((f) => ({
      ...f,
      doc: { ...f.doc, code: `import "${LIB}" for ${name}\n${f.doc.code}` },
    })),
  };
  return startTestRun(program, {
    file: "/Home/Documents/Lists Demo.wrench",
    libraries: new Map([[LIB, serializeProject(library)]]),
  });
}

describe("a Share in a UserControl's tray", () => {
  for (const where of ["the project", "a library"] as const)
    test(`starts, its session named after the UserControl (${where})`, async () => {
      const whole = parseProject(serializeProject(listProject({ share: true })));
      const run = where === "a library" ? await libraryRun(whole) : await startTestRun(whole);
      try {
        expect(run.vm.errors()).toEqual([]);
        await run.vm.interpret("System.print(Windows.Window1.part.trayName_)", { library: true });
        await run.settled();
        expect(run.vm.errors()).toEqual([]);
        expect(run.vm.output()).toContain(`${whole.userControls[0].doc.form.name}\n`);
      } finally {
        await run.vm.dispose();
      }
    });
  test("never takes the launch invite: only a form's Share may (deterministic)", async () => {
    const { trayMakerSource } = await import("./tray-model.ts");
    expect(trayMakerSource({ id: "t", kind: "Share", name: "share", props: {} })).toContain(
      'WrenchTray_.invite_(this, "")',
    );
    const run = await startTestRun(listProject({ share: true }));
    try {
      await run.vm.interpret(
        "System.print([Windows.Window1.takesLaunchInvite_, Windows.Window1.part.takesLaunchInvite_])",
        { library: true },
      );
      await run.settled();
      expect(run.vm.output()).toContain("[true, false]\n");
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("a UserControl in a Repeater's row", () => {
  test("starts with its row (tray, bound rows, Load) and stops when the row goes", async () => {
    let p = addUserControl(blankProject(), "u_chip").project;
    const unit = requireFixture(
      p.userControls.find((u) => u.id === "u_chip"),
      'user-control-rows.test.ts:150: expected p.userControls.find((u) => u.id === "u_chip")',
    );
    const chip = unit.doc.form.name;
    let doc = addControl(unit.doc, "Text", {
      rect: { x: 0, y: 0, width: 100, height: 20 },
      id: "c_t",
      name: "caption",
    }).doc;
    doc = setBind(doc, "c_t", "text", { formula: "word.value" });
    doc = {
      ...doc,
      form: { ...doc.form, handlers: { Load: "loaded", Unload: "unloaded" } },
      tray: [{ id: "t_word", kind: "Signal", name: "word", value: '"chip"', props: {} }],
    };
    doc = setCode(
      doc,
      `class ${chip} is UserControl {
  loaded(e) { System.print("load %(word.value)") }
  unloaded(e) { System.print("unload") }
}
`,
    );
    p = { ...p, userControls: p.userControls.map((u) => (u.id === "u_chip" ? { ...u, doc } : u)) };
    let host = addControl(blankForm(), "Repeater", {
      rect: { x: 0, y: 0, width: 200, height: 120 },
      id: "c_rep",
      name: "rep",
    }).doc;
    host = addControl(host, chip, {
      rect: { x: 0, y: 0, width: 100, height: 20 },
      id: "c_chip",
      name: "chip",
      parent: "c_rep",
    }).doc;
    host = setBind(host, "c_rep", "items", { formula: "items" });
    host = {
      ...host,
      tray: [{ id: "t_items", kind: "Signal", name: "items", value: '["a", "b"]', props: {} }],
    };
    host = setCode(host, 'import "gui/toolkit" for Window\nclass Window1 is Window {\n}\n');
    p = replaceForm(p, "f_1", host);
    const run = await startTestRun(parseProject(serializeProject(p)));
    try {
      expect(run.vm.errors()).toEqual([]);
      expect(run.vm.output()).toBe("load chip\nload chip\n");
      run.vm.reset();
      await run.vm.interpret('Windows.Window1.items.set(["a"])', { library: true });
      await run.settled();
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(run.vm.output()).toBe("unload\n");
      // Its form closing stops the rows' parts too: they do not wait for a
      // block the host fires while the form's lifetime is already over.
      run.vm.reset();
      await run.vm.interpret("Windows.Window1.close()", { library: true });
      await run.settled();
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(run.vm.output()).toBe("unload\n");
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("a Repeater inside a library's UserControl", () => {
  test("builds its rows from the library UserControl's own tray", async () => {
    const LIB = "/Home/Library/Wrench/Controls/Lists.wrench";
    const whole = listProject();
    const name = whole.userControls[0].doc.form.name;
    // The UserControl alone as a library; the form imports it from there.
    const library: ProjectDoc = {
      ...whole,
      project: { ...whole.project, name: "Lists", startup: "main" },
      forms: [],
    };
    const program: ProjectDoc = {
      ...whole,
      userControls: [],
      forms: whole.forms.map((f) => ({
        ...f,
        doc: { ...f.doc, code: `import "${LIB}" for ${name}\n${f.doc.code}` },
      })),
    };
    const run = await startTestRun(program, {
      file: "/Home/Documents/Lists Demo.wrench",
      libraries: new Map([[LIB, serializeProject(library)]]),
    });
    try {
      expect(run.vm.errors()).toEqual([]);
      const texts = () => run.rows("c_part/c_rep").map((r) => run.get(r.itemText, "text"));
      expect(texts()).toEqual(["a", "b"]);
      await run.vm.interpret('Windows.Window1.part.items.set(["x"])');
      await run.settled();
      expect(run.vm.errors()).toEqual([]);
      expect(texts()).toEqual(["x"]);
    } finally {
      await run.vm.dispose();
    }
  });
});
