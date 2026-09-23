import { describe, expect, test } from "bun:test";
import { createTestVM } from "../../wren/test-vm.ts";
import { CONTROL_TYPES } from "./controls/registry.ts";
import {
  bootClassSource,
  bootSource,
  closeFormSource,
  completionSymbols,
  controlArg,
  dispatchSource,
  eventObjects,
  preludeSource,
  runtimeProps,
  startSource,
  type BootHandler,
} from "./prelude.ts";
import { textbox } from "./controls/textbox.ts";
import {
  printerEndDoc,
  printerGet,
  printerInit,
  printerNewPage,
  printerPrint,
  printerSet,
  type PrinterDoc,
} from "./print-model.ts";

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
    expect(src).toContain("var Me = null");
    expect(src).toContain("class Form {");
    expect(src).toContain("class MsgBox {");
    // Each form by name: `Forms.Form1`.
    expect(src).toContain('class Forms {\n  static Form1 { WrenchForms_.byId_("f_1") }\n}');
  });

  test("accessors come from the registry's PropSpecs (one source)", () => {
    const src = preludeSource(FORMS, TYPES);
    const textboxClass = src.slice(
      src.indexOf("class TextBox"),
      src.indexOf("}\nclass", src.indexOf("class TextBox")),
    );
    for (const prop of runtimeProps(textbox.props)) {
      if (prop.key === "name") continue;
      expect(textboxClass).toContain(`  ${prop.key} { WrenchHost_.get(fid_, id_, "${prop.key}") }`);
      expect(textboxClass).toContain(`  ${prop.key}=(value) {`);
    }
    // The Font row is five stored props in code.
    expect(textboxClass).toContain("fontBold=(value)");
    expect(textboxClass).not.toContain(" font {");
    expect(src).toContain('addItem(text) { WrenchHost_.call(fid_, id_, "addItem", [text]) }');
  });

  test("boot declares a run subclass per form and registers one instance", () => {
    expect(boot1()).toBe(
      'class Form1__Run_ is Form1 {\n  construct new() {}\n}\nWrenchForms_.add_("f_1", Form1__Run_.new())',
    );
    expect(
      bootClassSource({ id: "f_1", name: "Form1", userConstructor: true, handlers: [] }),
    ).toContain("construct new() { super() }");
    expect(dispatchSource("f_1", "Button1_Click")).toBe(
      'WrenchHost_.dispatch_("f_1", "Button1_Click", [])',
    );
    // F17: lists and maps become Wren lists and maps; a drag event is a map
    // the dispatcher turns into a DragEvent.
    expect(
      dispatchSource("f_1", "List2_Drop", [
        {
          drag_: "drop",
          serial: 1,
          source: controlArg("c_1"),
          target: controlArg("c_2"),
          x: 3,
          y: 4,
          paths: ["/a", "/b"],
        },
      ]),
    ).toBe(
      'WrenchHost_.dispatch_("f_1", "List2_Drop", [{"drag_": "drop", "serial": 1, "source": {"control_": "c_1"}, "target": {"control_": "c_2"}, "x": 3, "y": 4, "paths": ["/a", "/b"]}])',
    );
    expect(startSource({ form: "f_2" })).toBe('WrenchForms_.byId_("f_2").show()');
    expect(startSource("main")).toBe("Main.run()");
    expect(closeFormSource("f_2")).toBe('WrenchForms_.byId_("f_2").close()');
  });

  test("completion scope: Me, controls with members, VB dialogs", () => {
    const symbols = completionSymbols(CONTROLS, [], FORMS);
    expect(symbols.map((s) => s.name).slice(0, 21)).toEqual([
      "Me",
      "Forms",
      "Button1",
      "Text1",
      "Label1",
      "List1",
      "Menu",
      "MsgBox",
      "InputBox",
      "Event",
      "Program",
      "Printer",
      "Screen",
      "Now",
      "Keys",
      "Modifiers",
      "Mouse",
      "Color",
      "Align",
      "DragEvent",
      "Form_Load",
    ]);
    // Handlers complete as bare words, with their arguments in the detail.
    expect(symbols.find((s) => s.name === "Text1_KeyDown")?.detail).toBe(
      "Text1_KeyDown(keyCode, shift)",
    );
    // Members carry their descriptions (the editor shows them as info).
    expect(symbols.find((s) => s.name === "Keys")!.members.find((m) => m.name === "enter")).toEqual(
      expect.objectContaining({ detail: "= 13" }),
    );
    expect(symbols.find((s) => s.name === "Forms")!.members.map((m) => m.name)).toEqual(["Form1"]);
    const text1 = symbols.find((s) => s.name === "Text1")!;
    expect(text1.detail).toBe("TextBox");
    expect(text1.members.map((m) => m.name)).toContain("text");
    expect(text1.members.map((m) => m.name)).toContain("fontSize");
    expect(symbols.find((s) => s.name === "List1")!.members.map((m) => m.name)).toContain(
      "addItem",
    );
    expect(eventObjects(CONTROLS)[0]!.events.slice(0, 2)).toEqual(["Load", "Unload"]);
    expect(eventObjects(CONTROLS)[2]!.params?.KeyDown).toEqual(["keyCode", "shift"]);
  });
});

describe("prelude executed on the real VM", () => {
  test("handlers read and write props through the host bridge", async () => {
    const store: Record<string, unknown> = {
      "c_txt/text": "World",
      "c_lbl/caption": "Label1",
      "f_1/name": "Form1",
    };
    const calls: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      library: preludeSource(FORMS, TYPES),
      methods: {
        ...LIFECYCLE,
        "wrench.get": (json) => {
          const [id, key] = JSON.parse(json) as [string, string];
          return JSON.stringify(store[`${id}/${key}`] ?? null);
        },
        "wrench.set": (json) => {
          const [id, key, value] = JSON.parse(json) as [string, string, unknown];
          store[`${id}/${key}`] = value;
          return "null";
        },
        "wrench.call": (json) => {
          calls.push(JSON.parse(json));
          return "3";
        },
        "wrench.msgbox": async (json) => {
          calls.push(["msgbox", JSON.parse(json)]);
          return "null";
        },
      },
    });
    const user = `class Form1 is Form {
  Button1_Click() {
    Label1.caption = "Hello, " + Text1.text
    MsgBox.show(Label1.caption)
    System.print(List1.listCount)
    List1.addItem("x")
    System.print(Me.name)
    _clicks = (_clicks || 0) + 1
    System.print(_clicks)
  }
}
`;
    expect(await vm.interpret(user)).toBe(0);
    const click = [{ method: "Button1_Click", arity: 0 }];
    expect(await vm.interpret(boot1(false, click), { library: true })).toBe(0);
    expect(await vm.interpret(START, { library: true })).toBe(0);
    expect(await vm.interpret(dispatchSource("f_1", "Button1_Click"), { library: true })).toBe(0);
    expect(await vm.interpret(dispatchSource("f_1", "Button1_Click"), { library: true })).toBe(0);
    expect(vm.errors()).toEqual([]);
    expect(store["c_lbl/caption"]).toBe("Hello, World");
    expect(calls).toContainEqual([
      "msgbox",
      { form: "f_1", prompt: "Hello, World", title: "", buttons: "ok", icon: "" },
    ]);
    expect(calls).toContainEqual(["c_lst", "addItem", ["x"]]);
    // Form fields persist on the one Me instance across events.
    expect(vm.output()).toBe("3\nForm1\n1\n3\nForm1\n2\n");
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
    expect(await vm.interpret(dispatchSource("f_1", "Button1_Click"), { library: true })).toBe(2);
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

describe("F5: arguments, raise-on-set, library classes (real VM)", () => {
  async function boot(user: string, handlers: { method: string; arity: number }[]) {
    const store: Record<string, unknown> = { "c_txt/text": "a", "c_lbl/caption": "" };
    const vm = await createTestVM({
      stdlib: true,
      library: preludeSource(FORMS, TYPES),
      methods: {
        ...LIFECYCLE,
        "wrench.get": (json) => {
          const [id, key] = JSON.parse(json) as [string, string];
          return JSON.stringify(store[`${id}/${key}`] ?? null);
        },
        // The host answers a Text assignment with the route to raise:
        // [form, kind, handler, sender].
        "wrench.set": (json) => {
          const [id, key, value] = JSON.parse(json) as [string, string, unknown];
          const changed = store[`${id}/${key}`] !== value;
          store[`${id}/${key}`] = value;
          return JSON.stringify(
            id === "c_txt" && key === "text" && changed
              ? ["f_1", "method", "Text1_Change", null, null]
              : null,
          );
        },
      },
    });
    expect(await vm.interpret(user)).toBe(0);
    expect(await vm.interpret(boot1(false, handlers), { library: true })).toBe(0);
    expect(await vm.interpret(START, { library: true })).toBe(0);
    return { vm, store };
  }

  test("an event's arguments reach a handler of any arity", async () => {
    const { vm } = await boot(
      `class Form1 is Form {
  Text1_KeyDown(keyCode, shift) { System.print("%(keyCode) %(shift)") }
  Button1_MouseDown(button) { System.print(button) }
  Label1_Click(extra) { System.print(extra) }
}
`,
      [
        { method: "Text1_KeyDown", arity: 2 },
        { method: "Button1_MouseDown", arity: 1 },
        { method: "Label1_Click", arity: 1 },
      ],
    );
    expect(
      await vm.interpret(dispatchSource("f_1", "Text1_KeyDown", [13, 2]), { library: true }),
    ).toBe(0);
    // A handler declaring fewer parameters takes the first ones…
    expect(
      await vm.interpret(dispatchSource("f_1", "Button1_MouseDown", [1, 0, 5, 6]), {
        library: true,
      }),
    ).toBe(0);
    // …and one declaring more gets null past the event's own.
    expect(await vm.interpret(dispatchSource("f_1", "Label1_Click", []), { library: true })).toBe(
      0,
    );
    expect(vm.output()).toBe("13 2\n1\nnull\n");
    expect(dispatchSource("f_1", "Text1_KeyPress", ['a"%'])).toBe(
      'WrenchHost_.dispatch_("f_1", "Text1_KeyPress", ["a\\"\\%"])',
    );
    vm.dispose();
  });

  test("assigning Text runs Text1_Change inside the assignment (VB6), once per change", async () => {
    const { vm, store } = await boot(
      `class Form1 is Form {
  Text1_Change() { Label1.caption = Label1.caption + "[" + Text1.text + "]" }
  Button1_Click() {
    Text1.text = "b"
    System.print(Label1.caption)
    Text1.text = "b"
    System.print(Label1.caption)
  }
}
`,
      [
        { method: "Text1_Change", arity: 0 },
        { method: "Button1_Click", arity: 0 },
      ],
    );
    expect(await vm.interpret(dispatchSource("f_1", "Button1_Click"), { library: true })).toBe(0);
    // The handler ran before the next statement; the unchanged value raised nothing.
    expect(vm.output()).toBe("[b]\n[b]\n");
    expect(store["c_lbl/caption"]).toBe("[b]");
    vm.dispose();
  });

  test("library classes: constants, Color.rgb, MsgBox values", async () => {
    const vm = await createTestVM({ stdlib: true, library: preludeSource(FORMS, TYPES) });
    expect(
      await vm.interpret(
        `System.print([Keys.enter, Keys.a, Keys.digit0, Keys.f12, Modifiers.ctrl, Mouse.right].join(","))
System.print([Color.red, Color.rgb(255, 128.4, -3), Color.theme, Align.center].join(","))
System.print([MsgBox.yesNo, MsgBox.yes, MsgBox.question].join(","))
System.print(5 & Modifiers.shift != 0)`,
      ),
    ).toBe(0);
    expect(vm.output()).toBe(
      "13,65,48,123,2,2\n#ff0000,#ff8000,null,center\nyesNo,yes,question\ntrue\n",
    );
    vm.dispose();
  });
});

describe("F13: Printer and printForm (real VM)", () => {
  // The host drives the same reducer runtime.ts does; endDoc records the
  // finished document instead of printing it.
  async function printerVM() {
    let state = printerInit({ orientation: "portrait", margin: "normal" });
    const sent: PrinterDoc[] = [];
    const calls: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      library: preludeSource(FORMS, TYPES),
      methods: {
        ...LIFECYCLE,
        "wrench.printer": (json) => {
          const [op, key, value] = JSON.parse(json) as [string, string?, unknown?];
          if (op === "print") state = printerPrint(state, String(key));
          else if (op === "newPage") state = printerNewPage(state);
          else if (op === "get") return JSON.stringify(printerGet(state, String(key)));
          else if (op === "set") state = printerSet(state, String(key), value);
          else if (op === "endDoc") {
            const { doc, next } = printerEndDoc(state);
            state = next;
            if (doc) sent.push(doc);
          }
          return "null";
        },
        "wrench.call": (json) => {
          calls.push(JSON.parse(json));
          return "null";
        },
      },
    });
    return { vm, sent, calls };
  }

  test("print / newPage / endDoc build a two-page document with per-line fonts", async () => {
    const { vm, sent } = await printerVM();
    expect(
      await vm.interpret(`Printer.fontBold = true
Printer.fontSize = 20
Printer.print("Invoice")
Printer.fontBold = false
Printer.fontSize = 14
Printer.print(3 * 4)
Printer.print()
System.print(Printer.page)
Printer.newPage()
Printer.orientation = "landscape"
Printer.fontName = "code"
Printer.print("page two")
System.print([Printer.page, Printer.fontName, Printer.fontBold].join(","))
Printer.endDoc()
System.print(Printer.page)`),
    ).toBe(0);
    expect(vm.output()).toBe("1\n2,code,false\n1\n");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.orientation).toBe("landscape");
    expect(sent[0]!.pages.map((page) => page.map((line) => line.text))).toEqual([
      ["Invoice", "12", ""],
      ["page two"],
    ]);
    expect(sent[0]!.pages[0]![0]!.font).toMatchObject({ fontBold: true, fontSize: 20 });
    expect(sent[0]!.pages[1]![0]!.font.fontName).toBe("code");
    vm.dispose();
  });

  test("a bad Printer value is a runtime error in the program", async () => {
    const { vm } = await printerVM();
    expect(await vm.interpret(`Printer.fontSize = "big"`)).toBe(2);
    vm.dispose();
  });

  test("Me.printForm() reaches the host as a form method", async () => {
    const { vm, calls } = await printerVM();
    expect(await vm.interpret(`class Form1 is Form {}`)).toBe(0);
    expect(await vm.interpret(boot1(), { library: true })).toBe(0);
    expect(await vm.interpret(START, { library: true })).toBe(0);
    expect(await vm.interpret(`Forms.Form1.printForm()`)).toBe(0);
    expect(calls).toEqual([["f_1", "printForm", []]]);
    vm.dispose();
  });
});
