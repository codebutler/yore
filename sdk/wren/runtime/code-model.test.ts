import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  dropdownsAt,
  generalMemberBySignature,
  objectOptions,
  procedureOptions,
  ensureMember,
  findClass,
  generalMembers,
  handlerParams,
  handlersFor,
  memberAt,
  outline,
  renameFormClass,
  separatorLines,
  suggestedHandlerName,
  tokenize,
  type EventObject,
} from "./code-model.ts";

const FORM = `class Window1 is Window {
  Button1_Click() {
    Label1.text = "Hello, " + Text1.text
  }

  greet(name) {
    return "hi %(name)"
  }

  count { _count }
  count=(value) { _count = value }
  static make() { Window1 }
  construct new() {}
}
`;

describe("tokenize", () => {
  test("braces inside strings, interpolation and comments are not tokens", () => {
    const src = `var a = "{ %("}" + "(") }" // }
/* { /* nested } */ still comment { */ var b = 1`;
    const texts = tokenize(src).map((t) => t.text);
    expect(texts).not.toContain("{");
    expect(texts).not.toContain("}");
    expect(texts).toEqual(["var", "a", "=", `"{ %("}" + "(") }"`, "var", "b", "=", "1"]);
  });

  test("raw strings and ranges", () => {
    const toks = tokenize(`var s = """a { " b"""\nfor (i in 1..3) {}`);
    expect(toks[3].text).toBe(`"""a { " b"""`);
    expect(toks.map((t) => t.text)).toContain("..");
    expect(
      requireFixture(
        toks.find((t) => t.text === "for"),
        'code-model.test.ts:51: expected toks.find((t) => t.text === "for")',
      ).line,
    ).toBe(2);
  });

  test("an unterminated string ends at its line", () => {
    const toks = tokenize(`var s = "oops\nclass A {}`);
    expect(toks.map((t) => t.text)).toEqual(["var", "s", "=", `"oops`, "class", "A", "{", "}"]);
    expect(toks[4].line).toBe(2);
  });
});

describe("outline", () => {
  test("classes and every member kind with line ranges", () => {
    const o = outline(FORM);
    expect(o.classes.map((c) => [c.name, c.superclass, c.startLine, c.endLine])).toEqual([
      ["Window1", "Window", 1, 14],
    ]);
    const members = o.classes[0].members.map((m) => [
      m.name,
      m.kind,
      m.params.join(","),
      m.startLine,
      m.endLine,
    ]);
    expect(members).toEqual([
      ["Button1_Click", "method", "", 2, 4],
      ["greet", "method", "name", 6, 8],
      ["count", "getter", "", 10, 10],
      ["count=", "setter", "value", 11, 11],
      ["make", "static", "", 12, 12],
      ["new", "constructor", "", 13, 13],
    ]);
    expect(o.classes[0].members[1].signature).toBe("greet(_)");
  });

  test("operators, subscripts and foreign members", () => {
    const o = outline(`class V {
  +(other) { this }
  [i] { i }
  [i]=(v) { v }
  foreign static now
  - { this }
}`);
    expect(o.classes[0].members.map((m) => [m.name, m.kind, m.foreign])).toEqual([
      ["+", "method", false],
      ["[]", "method", false],
      ["[]=", "setter", false],
      ["now", "static", true],
      ["-", "getter", false],
    ]);
  });

  test("half-typed code never throws and keeps what it can", () => {
    const partial = `class Window1 is Window {
  Button1_Click() {
    if (x) {
  }
  Text1_Change() {`;
    const o = outline(partial);
    expect(o.classes).toHaveLength(1);
    expect(o.classes[0].close).toBeNull();
    expect(o.classes[0].members[0].name).toBe("Button1_Click");
    for (const junk of ["class", "class {", "class A is", "}}}{{", "class A { foo(", '"'])
      expect(() => outline(junk)).not.toThrow();
  });

  test("top-level blocks are not classes and do not hide later ones", () => {
    const o = outline(`if (true) { class_ = 1 }\nclass B {\n  x() {}\n}`);
    expect(o.classes.map((c) => c.name)).toEqual(["B"]);
  });

  test("memberAt finds the procedure under a line", () => {
    const o = outline(FORM);
    expect(memberAt(o, 3)?.member.name).toBe("Button1_Click");
    expect(memberAt(o, 5)).toBeNull();
  });

  test("separators sit above every member after the first, and its comment", () => {
    expect(separatorLines(outline(FORM), FORM)).toEqual([6, 10, 11, 12, 13]);
    const commented = FORM.replace(
      "  greet(name) {",
      "  // Says hi.\n  // Twice.\n  greet(name) {",
    );
    expect(separatorLines(outline(commented), commented)).toEqual([6, 12, 13, 14, 15]);
  });
});

/** An event object with its wiring (and no types: they do not matter here). */
function object(name: string, events: string[], wired: Record<string, string> = {}): EventObject {
  return {
    name,
    ...(name === "Form" ? { own: true } : {}),
    events,
    wired,
    samples: Object.fromEntries(events.map((e) => [e, null])),
  };
}

describe("handlers", () => {
  const objects = [
    object("Form", ["Load", "Unload"], { Load: "loaded" }),
    object("Button1", ["Click"], { Click: "Button1_Click" }),
    object("Text1", ["Change", "Click"], { Click: "greet" }),
  ];

  test("handlersFor is the wired methods that exist; the rest are general", () => {
    const src = ensureMember(
      FORM,
      "Window1",
      "method",
      "loaded",
      handlerParams("WindowLoadEvent"),
    ).source;
    const handlers = handlersFor(outline(src), "Window1", objects);
    expect([...handlers.keys()].sort()).toEqual(["Button1_Click", "greet", "loaded"]);
    expect(handlers.get("greet")).toMatchObject({ object: "Text1", event: "Click" });
    const general = generalMembers(outline(src), "Window1", objects).map((m) => m.name);
    expect(general).toEqual(["count", "count=", "make", "new"]);
    // A method named like a handler is general when nothing wires it.
    const unwired = [object("Button1", ["Click"])];
    expect(handlersFor(outline(src), "Window1", unwired).size).toBe(0);
  });

  test("a new handler's name and head: the object and event, the event's class", () => {
    expect(suggestedHandlerName("Button1", "Click")).toBe("button1Click");
    expect(suggestedHandlerName("Form", "Load")).toBe("formLoad");
    expect(handlerParams("PressSample(of Button)")).toEqual(["e as PressSample(of Button)"]);
    expect(handlerParams(null)).toEqual(["e"]);
    const stub = ensureMember(
      "class Window1 is Window {\n}\n",
      "Window1",
      "method",
      "button1Click",
      handlerParams("PressSample(of Button)"),
    );
    expect(stub.source).toBe(
      "class Window1 is Window {\n  button1Click(e as PressSample(of Button)) {\n    \n  }\n}\n",
    );
    expect(stub.caret).toEqual({ line: 3, col: 5 });
    // Idempotent: the method is found, whatever its head says.
    expect(ensureMember(stub.source, "Window1", "method", "button1Click", ["e"]).source).toBe(
      stub.source,
    );
  });

  test("a one-line class body is broken open", () => {
    const out = ensureMember("class Window1 is Window {}", "Window1", "method", "formLoad", ["e"]);
    expect(out.source).toBe("class Window1 is Window {\n  formLoad(e) {\n    \n  }\n}");
    expect(out.caret).toEqual({ line: 3, col: 5 });
  });

  test("a deleted class shell is re-created", () => {
    const out = ensureMember("// nothing here\n", "Window1", "method", "go", ["e"]);
    expect(out.source).toBe(
      "// nothing here\nclass Window1 is Window {\n  go(e) {\n    \n  }\n}\n",
    );
    expect(out.caret).toEqual({ line: 4, col: 5 });
    expect(findClass(outline(out.source), "Window1")?.members[0]?.name).toBe("go");
  });

  test("Add Procedure kinds", () => {
    const blank = "class Window1 is Window {\n}\n";
    const getter = ensureMember(blank, "Window1", "getter", "total");
    expect(getter.source).toContain("  total {\n");
    const setter = ensureMember(getter.source, "Window1", "setter", "total", ["n"]);
    expect(setter.source).toContain("  total=(n) {\n");
    const stat = ensureMember(setter.source, "Window1", "static", "helper", ["a", "b"]);
    expect(stat.source).toContain("  static helper(a, b) {\n");
    const kinds = outline(stat.source).classes[0].members.map((m) => m.kind);
    expect(kinds).toEqual(["getter", "setter", "static"]);
  });
});

describe("renames", () => {
  test("renameFormClass edits only the class line", () => {
    const src = `class Window1 is Window {\n  x() { Window1.make() }\n}\n`;
    expect(renameFormClass(src, "Window1", "Main")).toBe(
      `class Main is Window {\n  x() { Window1.make() }\n}\n`,
    );
    expect(renameFormClass(src, "Nope", "Main")).toBe(src);
  });
});

describe("Object / Procedure dropdowns", () => {
  const objects = [
    object("Form", ["Load", "Unload"]),
    object("Button1", ["Click"], { Click: "Button1_Click" }),
  ];
  test("objects, events marked when handled, general procedures by signature", () => {
    const o = outline(FORM);
    expect(objectOptions(objects).map((x) => x.value)).toEqual(["(General)", "Form", "Button1"]);
    expect(procedureOptions(o, "Window1", objects, "Button1")).toEqual([
      { value: "Click", label: "Click — Button1_Click", defined: true },
    ]);
    expect(procedureOptions(o, "Window1", objects, "Form").map((x) => x.defined)).toEqual([
      false,
      false,
    ]);
    const general = procedureOptions(o, "Window1", objects, "(General)").map((x) => x.label);
    expect(general).toEqual([
      "(Declarations)",
      "greet(_)",
      "count",
      "count=(_)",
      "static make()",
      "new()",
    ]);
  });
  test("the dropdowns follow the caret", () => {
    const o = outline(FORM);
    expect(dropdownsAt(o, "Window1", objects, 3)).toEqual({
      object: "Button1",
      procedure: "Click",
    });
    expect(dropdownsAt(o, "Window1", objects, 7)).toEqual({
      object: "(General)",
      procedure: "greet(_)",
    });
    expect(dropdownsAt(o, "Window1", objects, 5)).toEqual({
      object: "(General)",
      procedure: "(Declarations)",
    });
    expect(generalMemberBySignature(o, "Window1", "greet(_)")?.startLine).toBe(6);
  });
});
