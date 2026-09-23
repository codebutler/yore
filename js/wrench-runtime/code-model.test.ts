import { describe, expect, test } from "bun:test";
import {
  dropdownsAt,
  generalMemberBySignature,
  objectOptions,
  procedureOptions,
  ensureHandler,
  ensureMember,
  findClass,
  generalMembers,
  handlersFor,
  memberAt,
  outline,
  renameFormClass,
  renameHandlers,
  separatorLines,
  sliceProcedure,
  spliceProcedure,
  tokenize,
  unknownHandlers,
} from "./code-model.ts";

const FORM = `class Form1 is Form {
  Button1_Click() {
    Label1.text = "Hello, " + Text1.text
  }

  greet(name) {
    return "hi %(name)"
  }

  count { _count }
  count=(value) { _count = value }
  static make() { Form1 }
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
    expect(toks[3]!.text).toBe(`"""a { " b"""`);
    expect(toks.map((t) => t.text)).toContain("..");
    expect(toks.find((t) => t.text === "for")!.line).toBe(2);
  });

  test("an unterminated string ends at its line", () => {
    const toks = tokenize(`var s = "oops\nclass A {}`);
    expect(toks.map((t) => t.text)).toEqual(["var", "s", "=", `"oops`, "class", "A", "{", "}"]);
    expect(toks[4]!.line).toBe(2);
  });
});

describe("outline", () => {
  test("classes and every member kind with line ranges", () => {
    const o = outline(FORM);
    expect(o.classes.map((c) => [c.name, c.superclass, c.startLine, c.endLine])).toEqual([
      ["Form1", "Form", 1, 14],
    ]);
    const members = o.classes[0]!.members.map((m) => [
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
    expect(o.classes[0]!.members[1]!.signature).toBe("greet(_)");
  });

  test("operators, subscripts and foreign members", () => {
    const o = outline(`class V {
  +(other) { this }
  [i] { i }
  [i]=(v) { v }
  foreign static now
  - { this }
}`);
    expect(o.classes[0]!.members.map((m) => [m.name, m.kind, m.foreign])).toEqual([
      ["+", "method", false],
      ["[]", "method", false],
      ["[]=", "setter", false],
      ["now", "static", true],
      ["-", "getter", false],
    ]);
  });

  test("half-typed code never throws and keeps what it can", () => {
    const partial = `class Form1 is Form {
  Button1_Click() {
    if (x) {
  }
  Text1_Change() {`;
    const o = outline(partial);
    expect(o.classes).toHaveLength(1);
    expect(o.classes[0]!.close).toBeNull();
    expect(o.classes[0]!.members[0]!.name).toBe("Button1_Click");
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

describe("handlers", () => {
  const objects = [
    { name: "Form", events: ["Load", "Unload"] },
    { name: "Button1", events: ["Click"] },
    { name: "Text1", events: ["Change", "Click"] },
  ];

  test("handlersFor names live object/event methods; the rest are general", () => {
    const src = ensureHandler(FORM, "Form1", "Form", "Load").source;
    const handlers = handlersFor(outline(src), "Form1", objects);
    expect([...handlers.keys()].sort()).toEqual(["Button1_Click", "Form_Load"]);
    const general = generalMembers(outline(src), "Form1", objects).map((m) => m.name);
    expect(general).toEqual(["greet", "count", "count=", "make", "new"]);
    // A renamed-away control's handler is just a general procedure.
    expect(handlersFor(outline(src), "Form1", objects.slice(0, 1)).has("Button1_Click")).toBe(
      false,
    );
  });

  test("ensureHandler inserts a stub before the class brace, caret in the body", () => {
    const blank = "class Form1 is Form {\n}\n";
    const once = ensureHandler(blank, "Form1", "Button1", "Click");
    expect(once.source).toBe("class Form1 is Form {\n  Button1_Click() {\n    \n  }\n}\n");
    expect(once.caret).toEqual({ line: 3, col: 5 });
    const twice = ensureHandler(once.source, "Form1", "Text1", "Change");
    expect(twice.source).toBe(
      "class Form1 is Form {\n  Button1_Click() {\n    \n  }\n\n  Text1_Change() {\n    \n  }\n}\n",
    );
    expect(twice.caret).toEqual({ line: 7, col: 5 });
  });

  test("ensureHandler is idempotent and finds an existing handler's body", () => {
    const first = ensureHandler(FORM, "Form1", "Button1", "Click");
    expect(first.source).toBe(FORM);
    expect(first.caret).toEqual({ line: 3, col: 41 });
    const stub = ensureHandler("class Form1 is Form {\n}\n", "Form1", "Button1", "Click");
    expect(ensureHandler(stub.source, "Form1", "Button1", "Click")).toEqual(stub);
  });

  test("a one-line class body is broken open", () => {
    const out = ensureHandler("class Form1 is Form {}", "Form1", "Form", "Load");
    expect(out.source).toBe("class Form1 is Form {\n  Form_Load() {\n    \n  }\n}");
    expect(outline(out.source).classes[0]!.members[0]!.name).toBe("Form_Load");
    expect(out.caret).toEqual({ line: 3, col: 5 });
  });

  test("a deleted class shell is re-created", () => {
    const out = ensureHandler("// nothing here\n", "Form1", "Button1", "Click");
    expect(out.source).toBe(
      "// nothing here\nclass Form1 is Form {\n  Button1_Click() {\n    \n  }\n}\n",
    );
    expect(out.caret).toEqual({ line: 4, col: 5 });
    expect(findClass(outline(out.source), "Form1")?.members[0]?.name).toBe("Button1_Click");
  });

  test("Add Procedure kinds", () => {
    const blank = "class Form1 is Form {\n}\n";
    const getter = ensureMember(blank, "Form1", "getter", "total");
    expect(getter.source).toContain("  total {\n");
    const setter = ensureMember(getter.source, "Form1", "setter", "total", ["n"]);
    expect(setter.source).toContain("  total=(n) {\n");
    const stat = ensureMember(setter.source, "Form1", "static", "helper", ["a", "b"]);
    expect(stat.source).toContain("  static helper(a, b) {\n");
    const kinds = outline(stat.source).classes[0]!.members.map((m) => m.kind);
    expect(kinds).toEqual(["getter", "setter", "static"]);
  });
});

describe("renames", () => {
  test("renameFormClass edits only the class line", () => {
    const src = `class Form1 is Form {\n  x() { Form1.make() }\n}\n`;
    expect(renameFormClass(src, "Form1", "Main")).toBe(
      `class Main is Form {\n  x() { Form1.make() }\n}\n`,
    );
    expect(renameFormClass(src, "Nope", "Main")).toBe(src);
  });

  test("renameHandlers renames the control's handler declarations only", () => {
    const src = `class Form1 is Form {
  Button1_Click() {
    Button1.text = "x"
    Button1_Click()
  }
  Button10_Click() {}
  Other_Click() {}
}
class Helper {
  Button1_Click() {}
}
`;
    expect(renameHandlers(src, "Form1", "Button1", "Go")).toBe(`class Form1 is Form {
  Go_Click() {
    Button1.text = "x"
    Button1_Click()
  }
  Button10_Click() {}
  Other_Click() {}
}
class Helper {
  Button1_Click() {}
}
`);
  });
});

describe("Procedure View", () => {
  test("slice and splice round-trip", () => {
    const range = { startLine: 6, endLine: 8 };
    const text = sliceProcedure(FORM, range);
    expect(text).toBe(`  greet(name) {\n    return "hi %(name)"\n  }`);
    expect(spliceProcedure(FORM, range, text).source).toBe(FORM);
    const grown = spliceProcedure(FORM, range, `  greet(name) {\n    var x = 1\n    return x\n  }`);
    expect(grown.range).toEqual({ startLine: 6, endLine: 9 });
    expect(outline(grown.source).classes[0]!.members[1]!.endLine).toBe(9);
  });
});

describe("Object / Procedure dropdowns", () => {
  const objects = [
    { name: "Form", events: ["Load", "Unload"] },
    { name: "Button1", events: ["Click"] },
  ];
  test("objects, events marked when handled, general procedures by signature", () => {
    const o = outline(FORM);
    expect(objectOptions(objects).map((x) => x.value)).toEqual(["(General)", "Form", "Button1"]);
    expect(procedureOptions(o, "Form1", objects, "Button1")).toEqual([
      { value: "Click", label: "Click", defined: true },
    ]);
    expect(procedureOptions(o, "Form1", objects, "Form").map((x) => x.defined)).toEqual([
      false,
      false,
    ]);
    const general = procedureOptions(o, "Form1", objects, "(General)").map((x) => x.label);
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
    expect(dropdownsAt(o, "Form1", objects, 3)).toEqual({ object: "Button1", procedure: "Click" });
    expect(dropdownsAt(o, "Form1", objects, 7)).toEqual({
      object: "(General)",
      procedure: "greet(_)",
    });
    expect(dropdownsAt(o, "Form1", objects, 5)).toEqual({
      object: "(General)",
      procedure: "(Declarations)",
    });
    expect(generalMemberBySignature(o, "Form1", "greet(_)")?.startLine).toBe(6);
  });
});

describe("unknown handlers (M1.1)", () => {
  const code = `class Form1 is Form {
  Button1_Click() {}
  Buton1_Click() {}
  Form1_Load() {}
  Form_Load() {}
  digit_Click() {}
  Helper_Thing() {}
  Shared_Click(e) {}
}
`;
  const objects = [
    { name: "Form", events: ["Load", "Click"] },
    { name: "Button1", events: ["Click"] },
  ];
  test("a <X>_<Event> method whose X is on no form is a warning; the form's own name says Form_", () => {
    const warnings = unknownHandlers(
      code,
      "Form1",
      objects,
      new Set(["Click", "Load"]),
      new Set(["Shared_Click"]),
    );
    expect(warnings).toEqual([
      { line: 3, message: "No control named Buton1 on Form1; this method never runs." },
      {
        line: 4,
        message:
          "The form's events are Form_Load, whatever the form is called; Form1_Load never runs.",
      },
      { line: 6, message: "No control named digit on Form1; this method never runs." },
    ]);
  });
});
