import { required as requireFixture } from "../../std/testing/required.ts";
// The Wren language service, app-agnostic: a plain script editor's provider
// (only files — Scribe's shape) and a scripted-object provider (a receiver,
// and object-model classes — Slide's shape) resolve through
// the same rules. The Wrench matrix is apps/wrench/language-provider.test.ts.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  completionChain,
  completionMembersAt,
  completionSymbolsAt,
} from "../../platform/renderer/code-editor-completion.ts";
import { docSummary, loadWrenLibrary, memberName, type WrenLibrary } from "./library.ts";
import { checkWren } from "../compile-check.ts";
import { createWrenLanguageService, declarationClass, declarationUnit } from "./service.ts";
import type { LangClass, LanguageProvider } from "./types.ts";

const ROOT = join(import.meta.dir, "../../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary((path) => Bun.file(join(ROOT, path)).text(), {
    calc: {
      label: "Calc",
      verbs: { press: { description: "Press a key.", args: { key: "string" } } },
    },
  });
});

describe("library", () => {
  test("core, desktop and app classes, with authored descriptions", () => {
    for (const name of [
      "Object",
      "List",
      "String",
      "Fiber",
      "Sequence",
      "Files",
      "Dialog",
      "Timers",
      "JSON",
      "Calc",
    ])
      expect(library.classes.get(name)?.name).toBe(name);
    expect(library.classes.get("List")?.superclass).toBe("Sequence");
    const add = requireFixture(
      library.classes.get("List"),
      'service.test.ts:45: expected library.classes.get("List")',
    ).members.find((m) => m.name === "add");
    expect(add?.description).toBeTruthy();
    expect(library.classes.get("Calc")?.members[0]).toMatchObject({
      name: "press",
      isStatic: true,
    });
    // A binding's return types come from its descriptor.
    const every = requireFixture(
      library.classes.get("Timers"),
      'service.test.ts:52: expected library.classes.get("Timers")',
    ).members.find((m) => m.name === "every");
    expect(every?.returns).toEqual({ kind: "class", name: "Timer" });
  });
  test("helpers", () => {
    expect(memberName("read(path)")).toBe("read");
    expect(memberName("[index]=(value)")).toBe("[]=");
    expect(memberName("text=(value)")).toBe("text=");
    expect(docSummary("See [lists](help://x) here.\n\n```wren\nx\n```")).toBe("See lists here.");
  });
});

const SCRIPT = `// A helper the script uses.
class Greeter {
  construct new(name) { _name = name }
  // Says hello.
  greet() { System.print("Hello, %(_name)") }
  name { _name }
}

var g = Greeter.new("Ada")
g.greet()
var words = "a b".split(" ")
for (w in words) System.print(w.trim())
Timers.every(1000) {|t| t.cancel() }
`;

describe("a plain script (Scribe's shape: files only)", () => {
  const provider: LanguageProvider = {
    units: () => [
      { id: "main", source: SCRIPT, label: "main.wren" },
      { id: "other", source: "class Other {\n  static ping() { 1 }\n}\n", label: "other.wren" },
    ],
  };
  const svc = () => createWrenLanguageService({ library: () => library, provider });

  test("module variables, their classes, and members through them", () => {
    const s = svc();
    expect(s.hover("main", "g", { line: 10, col: 1 })?.text).toBe("(variable) g as Greeter");
    expect(s.definition("main", "g.greet", { line: 10, col: 3 })).toEqual({
      kind: "source",
      unit: "main",
      line: 5,
      col: 3,
    });
    expect(s.hover("main", "g.greet", { line: 10, col: 3 })?.detail).toContain("Says hello.");
    expect(s.hover("main", "words", { line: 12, col: 16 })?.text).toBe(
      "(variable) words as List(of String)",
    );
    // A class in another file of the program.
    expect(s.definition("main", "Other.ping", { line: 10, col: 1 })).toMatchObject({
      unit: "other",
      line: 2,
    });
  });

  test("a closure's parameter, a loop variable and a stdlib return", () => {
    const s = svc();
    expect(s.hover("main", "t", { line: 13, col: 25 })?.text).toBe("(parameter) t");
    expect(s.definition("main", "w", { line: 12, col: 33 })).toEqual({
      kind: "source",
      unit: "main",
      line: 12,
      col: 6,
    });
    expect(s.definition("main", "Timers.every", { line: 13, col: 7 })).toMatchObject({
      kind: "declaration",
      className: "Timers",
      member: "every",
    });
  });

  test("inside a class: this, fields and implicit-this members", () => {
    const s = svc();
    expect(s.hover("main", "this", { line: 5, col: 13 })?.text).toBe("this as Greeter");
    expect(s.definition("main", "_name", { line: 6, col: 10 })).toEqual({
      kind: "source",
      unit: "main",
      line: 3,
      col: 25,
    });
    expect(s.definition("main", "greet", { line: 6, col: 10 })).toMatchObject({ line: 5 });
  });

  test("completion: scoped locals, typed chains, and the renderer's walk agree", () => {
    const scope = svc().completionScope("main");
    expect(scope.sourceDocument).toBe(SCRIPT);
    // Inside Greeter `this` is a Greeter; at the top level there is no this.
    expect(completionMembersAt(scope, ["this"], 5)?.map((m) => m.name)).toEqual<unknown>(
      expect.arrayContaining(["greet", "name"]),
    );
    expect(completionSymbolsAt(scope, 11).find((s) => s.name === "this")).toBeUndefined();
    expect(completionMembersAt(scope, ["g"], 10)?.map((m) => m.name)).toEqual<unknown>(
      expect.arrayContaining(["greet", "name"]),
    );
    expect(completionMembersAt(scope, ["words"], 12)?.map((m) => m.name)).toContain("add");
    // The loop variable is visible on its line only.
    expect(completionSymbolsAt(scope, 12).some((s) => s.name === "w")).toBe(true);
    expect(completionSymbolsAt(scope, 10).some((s) => s.name === "w")).toBe(false);
    // Core and desktop classes complete, and so do their statics.
    expect(completionMembersAt(scope, ["List"], 10)?.map((m) => m.name)).toContain("filled");
    expect(completionMembersAt(scope, ["Files"], 10)?.map((m) => m.name)).toContain("read");
  });

  test("declarations: read-only Wren for a library class, none for the user's", () => {
    const s = svc();
    const decl = requireFixture(
      s.declaration("Fiber"),
      'service.test.ts:157: expected s.declaration("Fiber")',
    );
    expect(decl.unit).toBe(declarationUnit("Fiber"));
    expect(declarationClass(decl.unit)).toBe("Fiber");
    expect(
      decl.source.split("\n")[
        requireFixture(
          decl.lineOf("abort", true),
          'service.test.ts:160: expected decl.lineOf("abort", true)',
        ) - 1
      ],
    ).toContain("static abort(");
    expect(decl.help).toEqual({ wrenClass: "Fiber" });
    expect(s.declaration("Greeter")).toBeNull();
  });
});

describe("an imported project (a Wrench library, F12)", () => {
  const LIB = "/Home/Library/Wrench/Libraries/Contacts.wrench";
  const CONTACTS = [
    "// Everyone you know.",
    "class Contacts {",
    "  // Every contact.",
    "  static all { [] }",
    "  static add(name, phone) { name }",
    "}",
    "class Card {",
    "  construct new() {}",
    "}",
  ].join("\n");
  const MAIN = [
    `import "${LIB}" for Contacts`,
    'Contacts.add("Ada", "1")',
    "var c = Card",
    "var x = Contacts.nope",
  ].join("\n");
  const provider: LanguageProvider = {
    units: () => [
      { id: "main", source: MAIN, label: "main.wren" },
      {
        id: "lib:contacts",
        source: CONTACTS,
        label: "Contacts › Contacts",
        imported: { module: LIB, library: "the Contacts library" },
      },
    ],
  };
  const svc = () => createWrenLanguageService({ library: () => library, provider });

  test("its classes hover and open from its source", () => {
    const s = svc();
    const hover = s.hover("main", "Contacts", { line: 2, col: 1 });
    expect(hover?.text).toBe("class Contacts");
    expect(hover?.detail).toContain("Everyone you know.");
    expect(hover?.detail).toContain("Declared in Contacts › Contacts");
    expect(s.definition("main", "Contacts.add", { line: 2, col: 10 })).toEqual({
      kind: "source",
      unit: "lib:contacts",
      line: 5,
      col: 10,
    });
    expect(s.declaration("Contacts")).toBeNull();
  });

  test("a class it declares is another module's: imported by name, or not in scope", () => {
    const s = svc();
    const codes = s.diagnostics("main").map((d) => `${String(d.line)} ${d.code}`);
    // Card is the library's but not imported; nope is not a member.
    expect(codes).toEqual<unknown>(expect.arrayContaining(["3 not-imported", "4 unknown-member"]));
    // Completion offers it, adding it to the library's import line.
    const card = completionSymbolsAt(s.completionScope("main"), 3).find((x) => x.name === "Card");
    expect(card?.additionalEdits).toEqual([
      { line: 1, col: 69, endLine: 1, endCol: 69, text: ", Card" },
    ]);
    expect(
      completionMembersAt(s.completionScope("main"), ["Contacts"], 2)?.map((m) => m.name),
    ).toEqual<unknown>(expect.arrayContaining(["all", "add"]));
  });

  test("scratch completion offers only classes already in the running program", () => {
    const scratch: LanguageProvider = {
      units: () => [...provider.units(), { id: "immediate", source: "Car", scratch: true }],
    };
    const s = createWrenLanguageService({ library: () => library, provider: scratch });
    const symbols = completionSymbolsAt(s.completionScope("immediate"), 1);
    expect(symbols.find((symbol) => symbol.name === "Contacts")?.additionalEdits).toBeUndefined();
    expect(symbols.some((symbol) => symbol.name === "Card")).toBe(false);
  });

  test("it is not the program's: no problems of its own, and no rename", () => {
    const s = svc();
    expect([...s.problems().keys()]).toEqual(["main"]);
    const r = s.prepareRename("main", { line: 2, col: 1 });
    expect("error" in r && r.error).toBe(
      "Contacts comes from the Contacts library, so it can't be renamed.",
    );
  });
});

describe("a widget property and its same-named fluent setter", () => {
  // Every toolkit property is a getter plus a fluent setter of one name:
  // reading `input.value` is a String, calling `label.text("Hi")` gives the
  // Label back. The chain walk knows which one a step was.
  const SOURCE = [
    'import "gui/toolkit" for Input, Text',
    'var label = Text.new("x")',
    "var input = Input.new()",
    "var trimmed = input.value.trim()",
    'label.text("Hi").tooltip("Greets")',
    'var same = label.text("Hi")',
    "",
  ].join("\n");
  const provider: LanguageProvider = {
    units: () => [{ id: "main", source: SOURCE, label: "main.wren" }],
  };
  const svc = () => createWrenLanguageService({ library: () => library, provider });

  test("a read is the property's class; a called setter is the widget's", () => {
    const s = svc();
    expect(s.definition("main", "input.value.trim", { line: 4, col: 27 })).toMatchObject({
      kind: "declaration",
      className: "String",
      member: "trim",
    });
    expect(s.hover("main", "trimmed", { line: 4, col: 5 })?.text).toBe(
      "(variable) trimmed as String",
    );
    // A called setter gives the Label back — not the String `text` reads.
    expect(s.hover("main", "same", { line: 6, col: 5 })?.text).toBe("(variable) same as Text");
    expect(s.diagnostics("main")).toEqual([]);
  });

  test("completion follows the same rule, through the renderer's walk", () => {
    const scope = svc().completionScope("main");
    expect(completionChain('label.text("Hi")')).toEqual(["label", "text()"]);
    expect(completionChain("input.value")).toEqual(["input", "value"]);
    expect(completionMembersAt(scope, ["input", "value"], 5)?.map((m) => m.name)).toContain("trim");
    expect(completionMembersAt(scope, ["label", "text()"], 5)?.map((m) => m.name)).toContain(
      "tooltip",
    );
  });
});

describe("scripted objects (Slide's shape: a receiver, globals, a model)", () => {
  const CARD: LangClass = {
    name: "Card",
    origin: "model",
    superclass: "Object",
    description: "The card this script is on.",
    members: [
      {
        name: "title",
        kind: "getter",
        isStatic: false,
        display: "title",
        returns: { kind: "class", name: "String" },
      },
      { name: "go", kind: "method", isStatic: false, display: "go(n)" },
    ],
    help: { wrenClass: "Card" },
    definition: { kind: "declaration", className: "Card" },
    library: "Slide object model",
  };
  const provider: LanguageProvider = {
    units: () => [{ id: "Button", source: 'title.trim()\nthis.go(2)\nG["n"] = 1\n' }],
    classes: () => [CARD],
    receiver: () => "Card",
    globals: () => [
      { name: "G", type: { kind: "class", name: "Map" }, description: "The deck's globals." },
    ],
  };
  const svc = () => createWrenLanguageService({ library: () => library, provider });

  test("top-level code has the receiver: this and bare members", () => {
    const s = svc();
    expect(s.hover("Button", "this", { line: 2, col: 1 })?.text).toBe("this as Card");
    expect(s.definition("Button", "this.go", { line: 2, col: 6 })).toEqual({
      kind: "declaration",
      className: "Card",
      member: "go",
    });
    expect(s.definition("Button", "title.trim", { line: 1, col: 7 })).toMatchObject({
      className: "String",
      member: "trim",
    });
    expect(s.hover("Button", "title", { line: 1, col: 1 })?.help).toEqual({ wrenClass: "Card" });
  });

  test("globals and the model class declaration", () => {
    const s = svc();
    expect(s.hover("Button", "G", { line: 3, col: 1 })?.detail).toBe("The deck's globals.");
    // A method's name means nothing: nothing is "a handler" by its name.
    expect(s.hover("Button", "mouseUp", { line: 1, col: 1 })).toBeNull();
    const scope = s.completionScope("Button");
    expect(completionMembersAt(scope, ["this"], 1)?.map((m) => m.name)).toEqual(
      ["title", "go"].concat(
        requireFixture(
          completionMembersAt(scope, ["this"], 1),
          'service.test.ts:345: expected completionMembersAt(scope, ["this"], 1)',
        )
          .slice(2)
          .map((m) => m.name),
      ),
    );
    expect(completionMembersAt(scope, ["G"], 3)?.map((m) => m.name)).toContain("keys");
    expect(s.declaration("Card")?.source).toContain("class Card {");
  });
});

// A constructor makes an instance of the class the call names, and the three
// places that show a member's head say so. The library's typed one-liner
// cannot: `construct` takes no `as` in the fork's grammar, so the result is
// the editor's to add — and a subclass call reads the subclass, not the
// class that declared the constructor.
const MADE = `import "gui/toolkit" for Button
class MyButton is Button {}
class Book {
  construct new(title as String) { _title = title }
  title as String { _title }
}
var b = Button.new("OK")
var m = MyButton.new("OK")
var k = Book.new("Dune")
`;

describe("what a constructor makes", () => {
  const provider: LanguageProvider = {
    units: () => [{ id: "main", source: MADE, label: "main.wren" }],
  };
  const svc = () => createWrenLanguageService({ library: () => library, provider });

  test("hover names the result, on the class the call names", () => {
    const s = svc();
    // Not `static Button.new()`: a constructor is not read as a static method.
    expect(s.hover("main", "Button.new", { line: 7, col: 16 })?.text).toBe(
      "Button.new() as Button",
    );
    expect(s.hover("main", "MyButton.new", { line: 8, col: 18 })?.text).toBe(
      "MyButton.new() as MyButton",
    );
    expect(s.hover("main", "Book.new", { line: 9, col: 14 })?.text).toBe(
      "Book.new(title as String) as Book",
    );
    expect(s.hover("main", "Button.new", { line: 7, col: 16 })?.help).toEqual({
      wrenClass: "Button",
    });
  });

  test("signature help names the result", () => {
    const s = svc();
    expect(s.signatureHelp("main", { line: 7, col: 20 })?.signatures.map((x) => x.label)).toEqual([
      "Button.new() as Button",
      "Button.new(label as String) as Button",
    ]);
    expect(s.signatureHelp("main", { line: 8, col: 22 })?.signatures.map((x) => x.label)).toEqual([
      "MyButton.new() as MyButton",
      "MyButton.new(label as String) as MyButton",
    ]);
    expect(s.signatureHelp("main", { line: 9, col: 18 })?.signatures.map((x) => x.label)).toEqual([
      "Book.new(title as String) as Book",
    ]);
  });

  test("the completion list's detail names the result", () => {
    const s = svc();
    const scope = s.completionScope("main");
    const detail = (chain: string[], name: string) =>
      completionMembersAt(scope, chain, 10)?.find((m) => m.name === name)?.detail;
    expect(detail(["Button"], "new")).toBe("new() as Button");
    expect(detail(["MyButton"], "new")).toBe("new() as MyButton");
    // A user member's row is its display as written (the completion list
    // does not annotate parameters), plus the result this adds.
    expect(detail(["Book"], "new")).toBe("new(title) as Book");
    // Any other member is untouched.
    expect(detail(["Timers"], "every")).toBe("every(ms as Num, fn as Fn()) as Timer");
    expect(detail(["Book", "new"], "title")).toBe("title");
  });

  test("the declaration view stays Wren a program could write", async () => {
    const s = svc();
    const source = requireFixture(
      s.declaration("Button"),
      'service.test.ts:426: expected s.declaration("Button")',
    ).source;
    // No `as` on a `construct`: the fork's compiler rejects one.
    expect(source).toContain("  construct new(label as String)");
    expect(source).not.toMatch(/construct [^\n]*\) as /);
    expect(
      await checkWren("class Foo {\n  construct new(a as Num) as Foo { _a = a }\n}\n"),
    ).toMatchObject([
      { message: expect.stringContaining("constructor cannot have a return type") as unknown },
    ]);
  });

  test("inference through a constructor still works", () => {
    const s = svc();
    const scope = s.completionScope("main");
    expect(completionMembersAt(scope, ["MyButton", "new"], 10)?.map((m) => m.name)).toContain(
      "tint",
    );
    expect(completionMembersAt(scope, ["Book", "new"], 10)?.map((m) => m.name)).toContain("title");
  });
});

describe("members a provider adds", () => {
  test("a member the provider adds later reaches the class's completion rows", () => {
    const added: string[] = ["button1"];
    const provider: LanguageProvider = {
      units: () => [{ id: "f", source: "class Window1 {\n  construct new() {}\n}\n" }],
      receiver: () => "Window1",
      classMembers: (name) =>
        name === "Window1"
          ? added.map((member) => ({
              name: member,
              kind: "getter" as const,
              isStatic: false,
              display: member,
              returns: { kind: "class" as const, name: "Button" },
            }))
          : [],
    };
    const service = createWrenLanguageService({ library: () => library, provider });
    const rows = () => {
      const scope = service.completionScope("f");
      const self = requireFixture(
        scope.symbols.find((s) => s.name === "this" && !s.lines),
        'service.test.ts:490: expected scope.symbols.find((s) => s.name === "this" && !s.lines)',
      );
      return requireFixture(
        (scope.types ?? []).find((t) => t.name === self.type),
        "service.test.ts:491: expected (scope.types ?? []).find((t) => t.name === self.type)",
      ).members.map((m) => m.name);
    };
    expect(rows()).toContain("button1");
    // A control dropped in a designer: no source changed.
    added.push("store1");
    expect(rows()).toContain("store1");
  });
});
