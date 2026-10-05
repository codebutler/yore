// The Wren language service, app-agnostic: a plain script editor's provider
// (only files — Scribe's shape) and a scripted-object provider (a receiver,
// message handlers and object-model classes — Slide's shape) resolve through
// the same rules. The Wrench matrix is apps/wrench/language-provider.test.ts.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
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
    expect(every?.returns).toEqual({ className: "TimerHandle" });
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
    expect(s.hover("main", "g", { line: 10, col: 1 })?.text).toBe("(variable) g: Greeter");
    expect(s.definition("main", "g.greet", { line: 10, col: 3 })).toEqual({
      kind: "source",
      unit: "main",
      line: 5,
      col: 3,
    });
    expect(s.hover("main", "g.greet", { line: 10, col: 3 })?.detail).toContain("Says hello.");
    expect(s.hover("main", "words", { line: 12, col: 16 })?.text).toBe("(variable) words: List");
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
    expect(s.hover("main", "this", { line: 5, col: 13 })?.text).toBe("this: Greeter");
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

describe("scripted objects (Slide's shape: a receiver, handlers, a model)", () => {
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
        returns: { className: "String" },
      },
      { name: "go", kind: "method", isStatic: false, display: "go(n)" },
    ],
    help: { wrenClass: "Card", objectModel: "slide" },
    definition: { kind: "declaration", className: "Card" },
    library: "Slide object model",
  };
  const provider: LanguageProvider = {
    units: () => [{ id: "button", source: 'title.trim()\nthis.go(2)\nG["n"] = 1\n' }],
    classes: () => [CARD],
    receiver: () => "Card",
    globals: () => [{ name: "G", type: { className: "Map" }, description: "The deck's globals." }],
    handlers: () => [{ name: "mouseUp", params: [], description: "The button was clicked." }],
  };
  const svc = () => createWrenLanguageService({ library: () => library, provider });

  test("top-level code has the receiver: this and bare members", () => {
    const s = svc();
    expect(s.hover("button", "this", { line: 2, col: 1 })?.text).toBe("this: Card");
    expect(s.definition("button", "this.go", { line: 2, col: 6 })).toEqual({
      kind: "declaration",
      className: "Card",
      member: "go",
    });
    expect(s.definition("button", "title.trim", { line: 1, col: 7 })).toMatchObject({
      className: "String",
      member: "trim",
    });
    expect(s.hover("button", "title", { line: 1, col: 1 })?.help).toEqual({
      wrenClass: "Card",
      objectModel: "slide",
    });
  });

  test("globals, handler names and the model class declaration", () => {
    const s = svc();
    expect(s.hover("button", "G", { line: 3, col: 1 })?.detail).toBe("The deck's globals.");
    expect(s.hover("button", "mouseUp", { line: 1, col: 1 })?.text).toBe("mouseUp()");
    const scope = s.completionScope("button");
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
