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
  preludeSource,
  runtimeProps,
  startSource,
  type BootHandler,
} from "./prelude.ts";
import { textbox } from "./controls/textbox.ts";
import { listOp, listStateOf } from "./run-bridge.ts";
import { printerDocument, type PrinterDoc } from "./print-model.ts";
import { stub } from "../wren/bindings/define.ts";
import { Printer } from "./model/printer.ts";

const TYPES = CONTROL_TYPES.map((t) => t.type);
const CONTROLS = [
  { id: "c_btn", name: "Button1", type: "button" },
  { id: "c_txt", name: "Text1", type: "textbox" },
  { id: "c_lbl", name: "Label1", type: "label" },
  { id: "c_lst", name: "List1", type: "listbox" },
];
const FORMS = [{ id: "f_1", name: "Form1", controls: CONTROLS }];

/** One form's boot: its run class and instance. */
function boot1(userConstructor = false, handlers: BootHandler[] = []): string {
  return bootSource([{ id: "f_1", name: "Form1", userConstructor, handlers }]);
}
/** Load + show Form1 (the startup form). */
const START = startSource({ form: "f_1" });
/** Host methods the form lifecycle needs, for tests that are not about it. */
const LIFECYCLE = {
  "wrench.form": () => "null",
};

describe("prelude source", () => {
  test("one class per type (plain names) and one variable per control", () => {
    const src = preludeSource(FORMS, TYPES);
    for (const kind of CONTROL_TYPES) expect(src).toContain(`class ${kind.label} is Control {`);
    expect(src).toContain('var Button1 = Button.new_("c_btn", "Button1", "f_1")');
    expect(src).toContain('var Text1 = TextBox.new_("c_txt", "Text1", "f_1")');
    // `this` is the form: there is no Me.
    expect(src).not.toMatch(/\bvar Me\b/);
    expect(src).toContain("class Form {");
    expect(src).toContain("class KeyEvent is Event {");
    expect(src).toContain("class MouseEvent is Event {");
    // Each form by name: `Forms.Form1`.
    expect(src).toContain('class Forms {\n  static Form1 { WrenchForms_.byId_("f_1") }\n}');
  });

  test("accessors come from the registry's PropSpecs (one source)", () => {
    const src = preludeSource(FORMS, TYPES);
    const classOf = (name: string) =>
      src.slice(
        src.indexOf(`class ${name} is`),
        src.indexOf("}\nclass", src.indexOf(`class ${name} is`)),
      );
    const textboxClass = classOf("TextBox");
    for (const prop of runtimeProps(textbox.props)) {
      if (prop.key === "name" || prop.key === "tag" || prop.key === "font") continue;
      expect(textboxClass).toContain(`  ${prop.key} { WrenchHost_.get(fid_, id_, "${prop.key}") }`);
      expect(textboxClass).toContain(`  ${prop.key}=(value) {`);
    }
    // Tag holds any value: it lives on Control, not over the bridge.
    expect(textboxClass).not.toContain('"tag"');
    // The Font row is one Font value, on Control (every control with text).
    expect(textboxClass).not.toContain("fontBold");
    expect(src).toMatch(/ {2}font \{ Font\.fromMap_\(WrenchHost_\.get\(/);
    // A list's items are a live sequence; its selection is null-able.
    const listClass = classOf("ListBox");
    expect(listClass).toContain("  items { WrenchItems_.new_(this) }");
    expect(listClass).toContain(
      '  selectedIndex { WrenchHost_.call(fid_, id_, "selectedIndex", []) }',
    );
    expect(listClass).not.toContain("addItem");
    // bringToFront / sendToBack; no zOrder, and refresh only on a PictureBox.
    expect(textboxClass).toContain("bringToFront()");
    expect(textboxClass).not.toContain("zOrder");
    expect(textboxClass).not.toContain("refresh()");
    expect(classOf("PictureBox")).toContain("refresh()");
    // Every event can take a closure.
    expect(classOf("Button")).toContain('  onClick(fn) { on_("Click", fn) }');
  });

  test("boot declares a run subclass per form; one event is one run_ call", () => {
    expect(boot1()).toBe(
      'class Form1__Run_ is Form1 {\n  construct new() {}\n}\nWrenchForms_.add_("f_1", Form1__Run_.new())',
    );
    expect(
      bootClassSource({ id: "f_1", name: "Form1", userConstructor: true, handlers: [] }),
    ).toContain("construct new() { super() }");
    const click = { method: "Button1_Click", listen: false, sender: "c_btn" };
    expect(eventSource("f_1", click, { type: "Click" })).toBe(
      'WrenchHost_.run_("f_1", "Button1_Click", "c_btn", false, {"type": "Click"})',
    );
    expect(eventTuple("f_1", click, { type: "Click" })).toEqual([
      "f_1",
      "event",
      "Button1_Click",
      "c_btn",
      false,
      { type: "Click" },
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
      'WrenchHost_.run_("f_1", null, "c_2", true, {"drag_": "drop", "serial": 1, "source": {"control_": "c_1"}, "target": {"control_": "c_2"}, "x": 3, "y": 4, "paths": ["/a", "/b"]})',
    );
    expect(startSource({ form: "f_2" })).toBe('WrenchForms_.byId_("f_2").show()');
    expect(startSource("main")).toBe("Main.run()");
    expect(closeFormSource("f_2")).toBe('WrenchForms_.byId_("f_2").close()');
  });

  test("completion scope: this, controls with members, the library", () => {
    const symbols = completionSymbols(CONTROLS, [], FORMS);
    const names = symbols.map((s) => s.name);
    expect(names.slice(0, 6)).toEqual(["this", "Forms", "Button1", "Text1", "Label1", "List1"]);
    for (const gone of ["Me", "Keys", "Modifiers", "Mouse"]) expect(names).not.toContain(gone);
    for (const kept of ["Event", "KeyEvent", "MouseEvent", "DragEvent", "Color", "Align"])
      expect(names).toContain(kept);
    // Handlers complete as bare words; a key or mouse handler takes the Event.
    expect(symbols.find((s) => s.name === "Text1_KeyDown")?.detail).toBe("Text1_KeyDown(e)");
    expect(symbols.find((s) => s.name === "Button1_Click")?.detail).toBe("Button1_Click()");
    expect(symbols.find((s) => s.name === "Forms")!.members.map((m) => m.name)).toEqual(["Form1"]);
    const text1 = symbols.find((s) => s.name === "Text1")!;
    expect(text1.detail).toBe("TextBox");
    expect(text1.members.map((m) => m.name)).toContain("text");
    expect(text1.members.map((m) => m.name)).toContain("onKeyDown");
    const list1 = symbols.find((s) => s.name === "List1")!.members.map((m) => m.name);
    expect(list1).toEqual(expect.arrayContaining(["items", "selectedIndex", "selected"]));
    expect(list1).not.toContain("addItem");
    expect(symbols.find((s) => s.name === "this")!.members.map((m) => m.name)).toEqual(
      expect.arrayContaining(["showDialog", "close", "onResize"]),
    );
    expect(eventObjects(CONTROLS)[0]!.events.slice(0, 2)).toEqual(["Load", "Unload"]);
    expect(eventObjects(CONTROLS)[2]!.params?.KeyDown).toEqual(["e"]);
    expect(eventObjects(CONTROLS)[2]!.events).not.toContain("KeyPress");
  });
});

/** Host methods for a prelude run: props in `store` ("id/key"), list ops on
 *  List1 over run-bridge's listOp, every other call recorded. */
function host(store: Record<string, unknown>, calls: unknown[]) {
  return {
    ...LIFECYCLE,
    "wrench.get": (json: string) => {
      const [id, key] = JSON.parse(json) as [string, string];
      return JSON.stringify(store[`${id}/${key}`] ?? null);
    },
    "wrench.set": (json: string) => {
      const [id, key, value] = JSON.parse(json) as [string, string, unknown];
      store[`${id}/${key}`] = value;
      return "null";
    },
    "wrench.call": (json: string) => {
      const [id, name, args] = JSON.parse(json) as [string, string, unknown[]];
      if (name.startsWith("items.") || name.startsWith("selected")) {
        const out = listOp(
          "List1",
          listStateOf({ get: (key) => store[`${id}/${key}`] ?? null }),
          name,
          args,
        );
        store[`${id}/items`] = out.state.items.join("\n");
        store[`${id}/selectedIndex`] = out.state.selectedIndex;
        return JSON.stringify(out.result ?? null);
      }
      calls.push([id, name, args]);
      return "null";
    },
  };
}

describe("prelude executed on the real VM", () => {
  test("handlers read and write props through the host bridge; this is the form", async () => {
    const store: Record<string, unknown> = {
      "c_txt/text": "World",
      "c_lbl/text": "Label1",
      "f_1/name": "Form1",
    };
    const calls: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      library: preludeSource(FORMS, TYPES),
      methods: host(store, calls),
    });
    const user = `class Form1 is Form {
  Button1_Click(e) {
    Label1.text = "Hello, " + Text1.text
    System.print([this.name, name, e.type, e.sender.name])
    _clicks = (_clicks || 0) + 1
    System.print(_clicks)
  }
}
`;
    expect(await vm.interpret(user)).toBe(0);
    const click = [{ method: "Button1_Click", arity: 1 }];
    expect(await vm.interpret(boot1(false, click), { library: true })).toBe(0);
    expect(await vm.interpret(START, { library: true })).toBe(0);
    const route = { method: "Button1_Click", listen: false, sender: "c_btn" };
    for (let i = 0; i < 2; i++)
      expect(
        await vm.interpret(eventSource("f_1", route, { type: "Click" }), { library: true }),
      ).toBe(0);
    expect(vm.errors()).toEqual([]);
    expect(store["c_lbl/text"]).toBe("Hello, World");
    // Form fields persist on the one form instance across events.
    expect(vm.output()).toBe(
      "[Form1, Form1, Click, Button1]\n1\n[Form1, Form1, Click, Button1]\n2\n",
    );
    vm.dispose();
  });

  test("items is a live sequence; the selection is null for none; tag holds any value", async () => {
    const store: Record<string, unknown> = { "c_lst/items": "", "c_lst/tag": "start" };
    const vm = await createTestVM({
      stdlib: true,
      library: preludeSource(FORMS, TYPES),
      methods: host(store, []),
    });
    expect(await vm.interpret(`class Form1 is Form {}`)).toBe(0);
    expect(await vm.interpret(boot1(), { library: true })).toBe(0);
    expect(await vm.interpret(START, { library: true })).toBe(0);
    expect(
      await vm.interpret(`System.print([List1.items.count, List1.selectedIndex, List1.selected])
List1.items = ["pear", "fig"]
List1.items.add("apple")
List1.items.insert(0, 7)
System.print([List1.items.count, List1.items[0], List1.items.indexOf("fig")])
System.print(List1.items.map {|x| x.count }.toList)
for (item in List1.items) System.print(item)
List1.selected = "fig"
System.print([List1.selectedIndex, List1.selected])
System.print(List1.items.removeAt(0))
System.print([List1.selectedIndex, List1.items.toList])
List1.selectedIndex = null
System.print(List1.selected)
System.print(List1.tag)
List1.tag = {"row": 2}
System.print(List1.tag["row"])`),
    ).toBe(0);
    expect(vm.output()).toBe(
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
    expect(store["c_lst/items"]).toBe("pear\nfig\napple");
    // A bad index is the program's error, on its own line.
    expect(await vm.interpret(`List1.items[9]`)).toBe(2);
    expect(vm.errors().at(0)?.message).toContain("9 is not an index of the list (0 to 2)");
    vm.dispose();
  });

  test("a user constructor runs; an error in a handler blames the handler line", async () => {
    const vm = await createTestVM({
      stdlib: true,
      library: preludeSource(FORMS, TYPES),
      methods: LIFECYCLE,
    });
    const user = `class Form1 is Form {
  construct new() {
    _ready = "yes"
  }
  Button1_Click() {
    System.print(_ready)
    Fiber.abort("nope")
  }
}
`;
    expect(await vm.interpret(user)).toBe(0);
    expect(
      await vm.interpret(boot1(true, [{ method: "Button1_Click", arity: 0 }]), { library: true }),
    ).toBe(0);
    expect(await vm.interpret(START, { library: true })).toBe(0);
    const route = { method: "Button1_Click", listen: false, sender: null };
    expect(
      await vm.interpret(eventSource("f_1", route, { type: "Click" }), { library: true }),
    ).toBe(2);
    expect(vm.output()).toBe("yes\n");
    const frames = vm.errors().filter((e) => e.type === 2);
    expect(frames[0]).toEqual({ type: 2, module: "main", line: 7, message: "Button1_Click()" });
    vm.dispose();
  });

  test("an unknown control is a compile error at the user's line", async () => {
    const vm = await createTestVM({ stdlib: true, library: preludeSource(FORMS, TYPES) });
    const rc = await vm.interpret(`class Form1 is Form {\n  x() {\n    Text9.text = "a"\n  }\n}\n`);
    expect(rc).toBe(1);
    expect(vm.errors()[0]).toMatchObject({ type: 0, module: "main", line: 3 });
    vm.dispose();
  });
});

describe("events and library classes (real VM)", () => {
  test("a handler of any arity: the Event if it takes one, nothing if not", async () => {
    const store: Record<string, unknown> = {};
    const vm = await createTestVM({
      stdlib: true,
      library: preludeSource(FORMS, TYPES),
      methods: host(store, []),
    });
    expect(
      await vm.interpret(`class Form1 is Form {
  Text1_KeyDown(e) { System.print([e.type, e.key, e.ctrl]) }
  Label1_Click() { System.print("label") }
}
`),
    ).toBe(0);
    expect(
      await vm.interpret(
        boot1(false, [
          { method: "Text1_KeyDown", arity: 1 },
          { method: "Label1_Click", arity: 0 },
        ]),
        { library: true },
      ),
    ).toBe(0);
    const key = { method: "Text1_KeyDown", listen: false, sender: "c_txt" };
    const data = { type: "KeyDown", key: "Enter", ctrl: true } as const;
    expect(await vm.interpret(eventSource("f_1", key, data as never), { library: true })).toBe(0);
    const label = { method: "Label1_Click", listen: false, sender: "c_lbl" };
    expect(
      await vm.interpret(eventSource("f_1", label, { type: "Click" }), { library: true }),
    ).toBe(0);
    expect(vm.output()).toBe("[KeyDown, Enter, true]\nlabel\n");
    // A `%` or a quote in a key reaches Wren as written.
    expect(eventSource("f_1", key, { type: "KeyDown", key: 'a"%' } as never)).toContain(
      '"key": "a\\"\\%"',
    );
    vm.dispose();
  });

  test("assigning Text raises nothing (M1.2)", async () => {
    const store: Record<string, unknown> = { "c_txt/text": "a" };
    const vm = await createTestVM({
      stdlib: true,
      library: preludeSource(FORMS, TYPES),
      methods: host(store, []),
    });
    expect(
      await vm.interpret(`class Form1 is Form {
  Text1_Change() { System.print("change") }
}
`),
    ).toBe(0);
    expect(
      await vm.interpret(boot1(false, [{ method: "Text1_Change", arity: 0 }]), { library: true }),
    ).toBe(0);
    expect(await vm.interpret(START, { library: true })).toBe(0);
    expect(await vm.interpret(`Text1.text = "b"`)).toBe(0);
    expect(vm.output()).toBe("");
    expect(store["c_txt/text"]).toBe("b");
    vm.dispose();
  });

  test("library classes: Color.rgb, Align", async () => {
    const vm = await createTestVM({ stdlib: true, library: preludeSource(FORMS, TYPES) });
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
  // Printer.print runs the same checks runtime.ts does and records the
  // finished document instead of printing it.
  async function printerVM() {
    const sent: PrinterDoc[] = [];
    const calls: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      library: preludeSource(FORMS, TYPES),
      methods: {
        ...LIFECYCLE,
        "wrench.call": (json) => {
          calls.push(JSON.parse(json));
          return "null";
        },
      },
      hosts: {
        bindings: [
          stub(Printer, {
            print: ({ doc, options }) => {
              const printed = printerDocument(doc, options ?? null);
              if (printed) sent.push(printed);
            },
          }),
        ],
      },
    });
    return { vm, sent, calls };
  }

  test("a document is built line by line, each line keeping its Font", async () => {
    const { vm, sent } = await printerVM();
    expect(
      await vm.interpret(`var doc = PrintDocument.new()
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
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("1\n[2, code 14px]\n");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.orientation).toBe("landscape");
    expect(sent[0]!.pages.map((page) => page.map((line) => line.text))).toEqual([
      ["Invoice", "12", ""],
      ["page two", "and three"],
    ]);
    expect(sent[0]!.pages[0]![0]!.font).toMatchObject({ fontBold: true, fontSize: 20 });
    expect(sent[0]!.pages[1]![0]!.font.fontName).toBe("code");
    vm.dispose();
  });

  test("a bad value is a runtime error in the program", async () => {
    const { vm, sent } = await printerVM();
    expect(await vm.interpret(`PrintDocument.new().font = "big"`)).toBe(2);
    expect(await vm.interpret(`Printer.print("not a document")`)).toBe(2);
    const doc = `var d = PrintDocument.new()
d.font = Font.new("Arial", 12)
d.line("x")
Printer.print(d)`;
    expect(await vm.interpret(doc)).toBe(2);
    expect(vm.errors().map((e) => e.message)).toContain(
      'Printer.print: the font must be one of "", "display", "code", "classic-mono", "serif", "workbench", "technical", "chat", "handwriting".',
    );
    expect(sent).toEqual([]);
    vm.dispose();
  });

  test("this.printForm() reaches the host as a form method", async () => {
    const { vm, calls } = await printerVM();
    expect(await vm.interpret(`class Form1 is Form {}`)).toBe(0);
    expect(await vm.interpret(boot1(), { library: true })).toBe(0);
    expect(await vm.interpret(START, { library: true })).toBe(0);
    expect(await vm.interpret(`Forms.Form1.printForm()`)).toBe(0);
    expect(calls).toEqual([["f_1", "printForm", []]]);
    vm.dispose();
  });
});
