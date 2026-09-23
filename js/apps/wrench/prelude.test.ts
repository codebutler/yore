import { describe, expect, test } from "bun:test";
import { createTestVM } from "../../wren/test-vm.ts";
import { CONTROL_TYPES } from "./controls/registry.ts";
import {
  FORM_ID,
  bootSource,
  completionSymbols,
  dispatchSource,
  eventObjects,
  preludeSource,
  runtimeProps,
} from "./prelude.ts";
import { textbox } from "./controls/textbox.ts";

const TYPES = CONTROL_TYPES.map((t) => t.type);
const CONTROLS = [
  { id: "c_btn", name: "Button1", type: "button" },
  { id: "c_txt", name: "Text1", type: "textbox" },
  { id: "c_lbl", name: "Label1", type: "label" },
  { id: "c_lst", name: "List1", type: "listbox" },
];

describe("prelude source", () => {
  test("one class per type (plain names) and one variable per control", () => {
    const src = preludeSource(CONTROLS, TYPES);
    for (const kind of CONTROL_TYPES) expect(src).toContain(`class ${kind.label} is Control {`);
    expect(src).toContain('var Button1 = Button.new_("c_btn", "Button1")');
    expect(src).toContain('var Text1 = TextBox.new_("c_txt", "Text1")');
    expect(src).toContain("var Me = null");
    expect(src).toContain("class Form {");
    expect(src).toContain("class MsgBox {");
  });

  test("accessors come from the registry's PropSpecs (one source)", () => {
    const src = preludeSource(CONTROLS, TYPES);
    const textboxClass = src.slice(
      src.indexOf("class TextBox"),
      src.indexOf("}\nclass", src.indexOf("class TextBox")),
    );
    for (const prop of runtimeProps(textbox.props)) {
      if (prop.key === "name") continue;
      expect(textboxClass).toContain(`  ${prop.key} { WrenchHost_.get(id_, "${prop.key}") }`);
      expect(textboxClass).toContain(`  ${prop.key}=(value) {`);
    }
    // The Font row is five stored props in code.
    expect(textboxClass).toContain("fontBold=(value)");
    expect(textboxClass).not.toContain(" font {");
    expect(src).toContain('addItem(text) { WrenchHost_.call(id_, "addItem", [text]) }');
  });

  test("boot declares a run subclass after the user's text", () => {
    expect(bootSource("Form1", false)).toBe(
      "class Form1__Run_ is Form1 {\n  construct new() {}\n}\nMe = Form1__Run_.new()",
    );
    expect(bootSource("Form1", true)).toContain("construct new() { super() }");
    expect(dispatchSource("Button1", "Click")).toBe("Me.Button1_Click()");
  });

  test("completion scope: Me, controls with members, VB dialogs", () => {
    const symbols = completionSymbols(CONTROLS);
    expect(symbols.map((s) => s.name).slice(0, 16)).toEqual([
      "Me",
      "Button1",
      "Text1",
      "Label1",
      "List1",
      "MsgBox",
      "InputBox",
      "Program",
      "Screen",
      "Keys",
      "Modifiers",
      "Mouse",
      "Color",
      "Align",
      "Form_Load",
      "Form_Unload",
    ]);
    // Handlers complete as bare words, with their arguments in the detail.
    expect(symbols.find((s) => s.name === "Text1_KeyDown")?.detail).toBe(
      "Text1_KeyDown(keyCode, shift)",
    );
    // Members carry their descriptions (the editor shows them as info).
    expect(symbols.find((s) => s.name === "Keys")!.members.find((m) => m.name === "enter")).toEqual(
      expect.objectContaining({ detail: "= 13" }),
    );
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
      [`${FORM_ID}/name`]: "Form1",
    };
    const calls: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      library: preludeSource(CONTROLS, TYPES),
      methods: {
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
    expect(await vm.interpret(bootSource("Form1", false))).toBe(0);
    expect(await vm.interpret(dispatchSource("Button1", "Click"))).toBe(0);
    expect(await vm.interpret(dispatchSource("Button1", "Click"))).toBe(0);
    expect(vm.errors()).toEqual([]);
    expect(store["c_lbl/caption"]).toBe("Hello, World");
    expect(calls).toContainEqual([
      "msgbox",
      { prompt: "Hello, World", title: "", buttons: "ok", icon: "" },
    ]);
    expect(calls).toContainEqual(["c_lst", "addItem", ["x"]]);
    // Form fields persist on the one Me instance across events.
    expect(vm.output()).toBe("3\nForm1\n1\n3\nForm1\n2\n");
    vm.dispose();
  });

  test("a user constructor runs; an error in a handler blames the handler line", async () => {
    const vm = await createTestVM({ stdlib: true, library: preludeSource(CONTROLS, TYPES) });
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
    expect(await vm.interpret(bootSource("Form1", true))).toBe(0);
    expect(await vm.interpret(dispatchSource("Button1", "Click"))).toBe(2);
    expect(vm.output()).toBe("yes\n");
    const frames = vm.errors().filter((e) => e.type === 2);
    expect(frames[0]).toEqual({ type: 2, module: "main", line: 7, message: "Button1_Click()" });
    vm.dispose();
  });

  test("an unknown control is a compile error at the user's line", async () => {
    const vm = await createTestVM({ stdlib: true, library: preludeSource(CONTROLS, TYPES) });
    const rc = await vm.interpret(`class Form1 is Form {\n  x() {\n    Text9.text = "a"\n  }\n}\n`);
    expect(rc).toBe(1);
    expect(vm.errors()[0]).toMatchObject({ type: 0, module: "main", line: 3 });
    vm.dispose();
  });
});
