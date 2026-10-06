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
    const add = library.classes.get("List")!.members.find((m) => m.name === "add");
    expect(add?.description).toBeTruthy();
    expect(library.classes.get("Calc")?.members[0]).toMatchObject({
      name: "press",
      isStatic: true,
    });
    // A binding's return types come from its descriptor.
    const every = library.classes.get("Timers")!.members.find((m) => m.name === "every");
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
    expect(completionMembersAt(scope, ["this"], 5)?.map((m) => m.name)).toEqual(
      expect.arrayContaining(["greet", "name"]),
    );
    expect(completionSymbolsAt(scope, 11).find((s) => s.name === "this")).toBeUndefined();
    expect(completionMembersAt(scope, ["g"], 10)?.map((m) => m.name)).toEqual(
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
    const decl = s.declaration("Fiber")!;
    expect(decl.unit).toBe(declarationUnit("Fiber"));
    expect(declarationClass(decl.unit)).toBe("Fiber");
    expect(decl.source.split("\n")[decl.lineOf("abort", true)! - 1]).toContain("static abort(");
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
    const codes = s.diagnostics("main").map((d) => `${d.line} ${d.code}`);
    // Card is the library's but not imported; nope is not a member.
    expect(codes).toEqual(expect.arrayContaining(["3 not-imported", "4 unknown-member"]));
    // Completion offers it, adding it to the library's import line.
    const card = completionSymbolsAt(s.completionScope("main"), 3).find((x) => x.name === "Card");
    expect(card?.additionalEdits).toEqual([
      { line: 1, col: 69, endLine: 1, endCol: 69, text: ", Card" },
    ]);
    expect(
      completionMembersAt(s.completionScope("main"), ["Contacts"], 2)?.map((m) => m.name),
    ).toEqual(expect.arrayContaining(["all", "add"]));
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
    'import "gui/toolkit" for Input, Label',
    'var label = Label.new("x")',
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
    expect(s.hover("main", "same", { line: 6, col: 5 })?.text).toBe("(variable) same as Label");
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
        completionMembersAt(scope, ["this"], 1)!
          .slice(2)
          .map((m) => m.name),
      ),
    );
    expect(completionMembersAt(scope, ["G"], 3)?.map((m) => m.name)).toContain("keys");
    expect(s.declaration("Card")?.source).toContain("class Card {");
  });
});
