import { required as strictFixture } from "../../std/testing/required.ts";
// A control's bound rows (F16 § 5): `binds:` in the file (a one-way formula
// as a string, a two-way one as a map), and when the form loads its
// bindings_() runs after tray_() and before Load — a Label follows a tray
// Signal, a Checkbox linked two ways writes the cell back — and ends with
// the form.

import { describe, expect, test } from "bun:test";
import {
  addControl,
  blankForm,
  formRecord,
  parseFormRecord,
  serializeForm,
  setBind,
  setCode,
  setFormProp,
  type WindowDoc,
} from "./form-model.ts";
import { addUserControl, blankProject, replaceForm } from "./project-model.ts";
import { addCommand } from "./command-model.ts";
import { parseFormRecord as reread } from "./form-model.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";
import type { TrayItemSpec } from "./tray-model.ts";

const count: TrayItemSpec = {
  id: "t_count",
  kind: "Signal",
  name: "count",
  type: "Num",
  value: "2",
  props: {},
};
const done: TrayItemSpec = {
  id: "t_done",
  kind: "Signal",
  name: "done",
  type: "Bool",
  value: "false",
  props: {},
};

function fixture(): WindowDoc {
  let doc = blankForm();
  doc = addControl(doc, "Text", { rect: { x: 10, y: 10 }, id: "c_label", name: "status" }).doc;
  doc = addControl(doc, "Checkbox", { rect: { x: 10, y: 40 }, id: "c_box", name: "doneBox" }).doc;
  return { ...doc, tray: [count, done] };
}

describe("the file form", () => {
  test("binds: a string for one-way, a map for two-way; binding drops the stored value; unbind drops the key", () => {
    let doc = fixture();
    doc = setBind(doc, "c_label", "text", { formula: '"%(count.value) left"' });
    doc = setBind(doc, "c_box", "checked", { formula: "done", twoWay: true });
    const label = doc.controls[0];
    expect(label.binds).toEqual({ text: { formula: '"%(count.value) left"' } });
    // The stored Text went back to the type's default (the file leaves it out).
    expect(label.props.text).toBe("status");
    const text = serializeForm(doc);
    expect(text).toContain('binds:\n      text: "\\"%(count.value) left\\""\n    props: {}');
    expect(text).toContain(
      "binds:\n      checked:\n        formula: done\n        twoWay: true\n    props: {}",
    );
    expect(serializeForm(parseFormRecord(formRecord(doc) as never, "f"))).toBe(text);
    // An unchanged write is identity; unbind drops the key (and `binds` when empty).
    expect(setBind(doc, "c_box", "checked", { formula: "done", twoWay: true })).toBe(doc);
    doc = setBind(doc, "c_box", "checked", null);
    expect("binds" in doc.controls[1]).toBe(false);
    expect(setBind(doc, "c_box", "checked", null)).toBe(doc);
  });
});

describe("the generated base class", () => {
  test("bindings_ makes a computed per one-way row and a link per two-way row, inside one root", async () => {
    const { formBaseSource, formBindings } = await import("./prelude.ts");
    let doc = fixture();
    doc = setBind(doc, "c_label", "text", { formula: '"%(count.value) left"' });
    doc = setBind(doc, "c_box", "checked", { formula: "done", twoWay: true });
    const bindings = formBindings(doc.controls);
    expect(bindings).toEqual([
      {
        id: "c_label",
        key: "text",
        control: "status",
        setter: "text",
        label: "status.Text",
        formula: '"%(count.value) left"',
        twoWay: false,
        default: "",
      },
      {
        id: "c_box",
        key: "checked",
        control: "doneBox",
        setter: "checked",
        label: "doneBox.Checked",
        formula: "done",
        twoWay: true,
        default: false,
      },
    ]);
    const source = formBaseSource({
      id: "f_1",
      name: "Window1",
      handlers: [],
      objects: doc.controls.map((c) => ({ id: c.id, name: c.name })),
      tray: doc.tray,
      bindings,
    });
    expect(source).toContain(
      'this.status.text = Signal.computed(Fn.new { WrenchBind_.read_(Fn.new { "%(count.value) left" }, "", "status.Text", fid_, ["c_label", "text"]) }, "status.Text")',
    );
    expect(source).toContain(
      'WrenchBind_.link_(this.doneBox, "checked", "doneBox.Checked", Fn.new { done }, Fn.new {|w, cell| w.linkChecked(cell) }, Fn.new {|w| w.checked = false }, fid_, ["c_box", "checked"])',
    );
  });
});

describe("a cycle", () => {
  test("two formulas reading each other abort the run with the cycle's path (F16 § 2.4)", async () => {
    let p = blankProject();
    const doc: WindowDoc = {
      ...setCode(fixture(), 'import "gui/toolkit" for Window\nclass Window1 is Window {\n}\n'),
      tray: [
        { id: "t_a", kind: "Computed", name: "a", formula: "b.value + 1", props: {} },
        { id: "t_b", kind: "Computed", name: "b", formula: "a.value + 1", props: {} },
      ],
    };
    p = replaceForm(p, "f_1", setBind(doc, "c_label", "text", { formula: "a.value.toString" }));
    // The run refuses to start: the first flush finds the cycle and names it.
    {
      expect(startRun(wireByName(p))).rejects.toThrow(/CycleError: a → b → a/);
      await Promise.resolve();
    }
  });
});

describe("on the VM", () => {
  test("bindings_ runs after tray_ and before Load: a bound Label follows a tray Signal; a linked Checkbox writes it back; unload ends them", async () => {
    let p = blankProject();
    let doc = fixture();
    doc = setBind(doc, "c_label", "text", { formula: '"%(count.value) left"' });
    doc = setBind(doc, "c_box", "checked", { formula: "done", twoWay: true });
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("load: %(status.text) %(doneBox.checked)") }
  bump() { count.set(count.value + 1) }
}
`,
    );
    p = replaceForm(p, "f_1", doc);
    const run = await startRun(wireByName(p));
    try {
      expect(run.vm.errors()).toEqual([]);
      expect(run.vm.output()).toBe("load: 2 left false\n");
      expect(run.get("status", "text")).toBe("2 left");
      await run.vm.interpret("Windows.Window1.bump()");
      expect(run.get("status", "text")).toBe("3 left");
      // Two-way: the cell drives the box (the box's own Change writing the
      // cell back is std/signal's link_, F16.1; the headless run has no
      // pointer to tick a designed box with).
      await run.vm.interpret("Windows.Window1.done.set(true)");
      expect(run.get("doneBox", "checked")).toBe(true);
      await run.vm.interpret("Windows.Window1.done.set(false)");
      expect(run.get("doneBox", "checked")).toBe(false);
      expect(run.vm.errors()).toEqual([]);
      // Unload disposes the root with the tray.
      await run.vm.interpret("Windows.Window1.close()");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("a command's rows", () => {
  test("enabled, checked, text and icon follow formulas; the file keeps them; null shows the designed value", async () => {
    let p = blankProject();
    let doc = fixture();
    const added = addCommand(doc, { parent: null, index: 0, text: "Send", id: "m_send" });
    doc = {
      ...added.doc,
      commands: added.doc.commands.map((c) =>
        c.id === "m_send"
          ? {
              ...c,
              toggle: true,
              binds: {
                enabled: { formula: "count.value > 2" },
                checked: { formula: "done.value" },
                text: { formula: 'done.value ? "Stop" : "Send %(count.value)"' },
                icon: { formula: 'done.value ? "close" : null' },
              },
            }
          : c,
      ),
    };
    const file = serializeForm(doc);
    expect(file).toContain("binds:\n      checked: done.value\n      enabled: count.value > 2");
    expect(
      strictFixture(
        parseFormRecord(formRecord(doc)).commands[0],
        "expected parseFormRecord(formRecord(doc)).commands[0]",
      ).binds?.enabled,
    ).toEqual({
      formula: "count.value > 2",
    });
    doc = setCode(doc, 'import "gui/toolkit" for Window\nclass Window1 is Window {}\n');
    p = replaceForm(p, "f_1", doc);
    const run = await startRun(wireByName(p));
    const read = async () => {
      run.vm.reset();
      await run.vm.interpret(
        'Fn.new {|c| System.print("%(c.isEnabled()) %(c.isChecked()) %(c.getLabel()) %(c.getIcon())") }.call(Windows.Window1.send)',
      );
      return run.vm.output().trim();
    };
    try {
      expect(run.vm.errors()).toEqual([]);
      expect(await read()).toBe("false false Send 2 null");
      await run.vm.interpret("Windows.Window1.count.set(3)\nWindows.Window1.done.set(true)");
      expect(run.vm.errors()).toEqual([]);
      expect(await read()).toBe("true true Stop close");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("a command binds one way, and only its four rows", () => {
    const base = formRecord(fixture());
    const withCommand = (binds: unknown) => ({
      ...base,
      commands: [{ id: "m_a", name: "a", text: "A", binds }],
    });
    expect(() => reread(withCommand({ tag: "x" }) as never)).toThrow("a command binds only");
    expect(() =>
      reread(withCommand({ checked: { formula: "done", twoWay: true } }) as never),
    ).toThrow("binds one way only");
  });
});

describe("a UserControl's rows", () => {
  /** A Tally: `caption` forwarded to its label, `scores` a list its code takes. */
  const withTally = (binds: Record<string, string>) => {
    const { project, id } = addUserControl(blankProject());
    let unit = setFormProp(project.userControls[0].doc, "name", "Tally");
    unit = addControl(unit, "Text", { rect: { x: 0, y: 0 }, id: "c_text", name: "words" }).doc;
    unit = setFormProp(unit, "exposed", [{ name: "caption", control: "c_text", prop: "text" }]);
    unit = setCode(
      unit,
      `class Tally is UserControl {
  scores { _scores }
  scores=(list as List(of Num) or Null) {
    _scores = list
    System.print("scores %(list)")
  }
}
`,
    );
    let doc = fixture();
    const placed = { ...project, userControls: [{ id, doc: unit }] };
    doc = {
      ...doc,
      controls: [
        ...doc.controls,
        {
          id: "c_tally",
          type: "Tally",
          name: "tally",
          x: 10,
          y: 80,
          width: 100,
          height: 30,
          tabIndex: 2,
          props: { caption: "none" },
          binds: Object.fromEntries(Object.entries(binds).map(([k, formula]) => [k, { formula }])),
        },
      ],
    };
    return replaceForm(
      placed,
      "f_1",
      setCode(doc, 'import "gui/toolkit" for Window\nclass Window1 is Window {}\n'),
    );
  };

  test("a forwarded and a code property each follow a formula; null gives back what it was", async () => {
    const run = await startRun(
      wireByName(
        withTally({
          caption: 'count.value > 9 ? null : "%(count.value) left"',
          scores: "[count.value]",
        }),
      ),
    );
    const caption = async () => {
      run.vm.reset();
      await run.vm.interpret("System.print(Windows.Window1.tally.caption)");
      return run.vm.output().trim();
    };
    try {
      expect(run.vm.errors()).toEqual([]);
      expect(run.vm.output().trim()).toBe("scores [2]");
      expect(await caption()).toBe("2 left");
      await run.vm.interpret("Windows.Window1.count.set(3)");
      expect(run.vm.output()).toContain("scores [3]");
      expect(await caption()).toBe("3 left");
      await run.vm.interpret("Windows.Window1.count.set(10)");
      expect(await caption()).toBe("none");
      expect(run.vm.errors()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("its tray may hold a class of the project, which a stored property's setter writes", async () => {
    const { project, id } = addUserControl(blankProject());
    let unit = setFormProp(project.userControls[0].doc, "name", "Card");
    unit = setCode(
      unit,
      `class Card is UserControl {
  title as String { shown.value.title }
  title=(value as String) { shown.set(Note.new(value)) }
}
`,
    );
    const shown = { ...count, id: "t_shown", name: "shown", type: "Note", value: 'Note.new("")' };
    unit = { ...unit, tray: [shown] };
    const doc = addControl(blankForm(), "Card", {
      rect: { x: 0, y: 0, width: 100, height: 30 },
      id: "c_card",
      name: "card",
    }).doc;
    const note = `class Note {
  construct new(title as String) { _title = title }
  title as String { _title }
}
`;
    const placed = replaceForm(
      {
        ...project,
        userControls: [{ id, doc: unit }],
        modules: [{ id: "m_note", name: "Notes", code: note }],
      },
      "f_1",
      setCode(
        {
          ...doc,
          controls: doc.controls.map((c) => ({ ...c, props: { ...c.props, title: "Kept" } })),
        },
        'import "gui/toolkit" for Window\nclass Window1 is Window {}\n',
      ),
    );
    const run = await startRun(wireByName(placed));
    try {
      expect(run.vm.errors()).toEqual([]);
      await run.vm.interpret("System.print(Windows.Window1.card.title)");
      expect(run.vm.output().trim()).toBe("Kept");
    } finally {
      await run.vm.dispose();
    }
  });

  test("where it is stays the form's: a bound Left is left out", async () => {
    const { formBindings } = await import("./prelude.ts");
    const controls = withTally({ left: "count.value", visible: "done.value" }).forms[0].doc
      .controls;
    expect(formBindings(controls).map((b) => b.key)).toEqual(["visible"]);
  });
});
