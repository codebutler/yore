import { required as requireFixture } from "../../std/testing/required.ts";
// Type annotations in the language service (T2 of
// docs/superpowers/plans/2026-09-29-wren-type-hints.md): annotated Wren is
// read correctly, and nothing is inferred from it yet. The words of the
// notation are not names, a type in a head is not a parameter, and a value
// after an annotation is still the value. The fixture is real Wren: the
// vendored VM compiles it.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { TEST_APP_TABLE as APP_TABLE } from "../../../test-fixtures/test-app-table.ts";
import type { AppsRegistry } from "../../system/scripting/internal/dictionary-model.ts";
import { completionMembersAt } from "../../platform/renderer/code-editor-completion.ts";
import { checkWren } from "../compile-check.ts";
import { ROOT } from "../corpus.test.ts";
import { parseWrenClasses } from "../reference.ts";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import { analyzeUnit } from "./scopes.ts";
import { parseType as parseOptionalType, type ParseOptions } from "../typing/parse.ts";

function parseType(text: string, options?: ParseOptions) {
  return requireFixture(parseOptionalType(text, options), `Invalid expected type: ${text}`);
}
import { createWrenLanguageService } from "./service.ts";

const SOURCE = `record Contact { name as String, phone as String or Null }

class Store(of K) {
  construct new() { _keys = [] }
  keep(key as K) { _keys.add(key) }
}

class Stack(of T) is Store(of T) {
  _items as List(of T)
  __made as Num

  construct new() {
    super()
    _items = []
  }
  push(item as T) { _items.add(item) }
  pop() as T or Null { _items.count == 0 ? null : _items.removeAt(-1) }
  count as Num { _items.count }
  map(of U)(fn as Fn(T) as U) as List(of U) { _items.map(fn).toList }
  find(name as String) as Contact or Null { null }
}

var total as Num = 0
var stack as Stack(of Num) = Stack.new()
stack.push(1)
for (n as Num in [1, 2]) total = total + n
var doubled = [1, 2].reduce(0) {|n as Num or Null, i| n * 2 + i }
var named as String = "Ada"
var again as Stack(of Num) = stack
var plain = stack
System.print(total + stack.count)
`;

const lineOf = (needle: string) => SOURCE.slice(0, SOURCE.indexOf(needle)).split("\n").length;

let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    APP_TABLE as AppsRegistry,
  );
});
const service = () =>
  createWrenLanguageService({
    library: () => library,
    provider: { units: () => [{ id: "s", source: SOURCE }] },
  });

test("the fixture is Wren the VM compiles", async () => {
  expect(await checkWren(SOURCE)).toEqual([]);
});

test("number literal types compile, and read as their literals", async () => {
  const source = `class Heading {
  static size(level as 1 or 2 or 3) as 24 or 18 or 14 { [24, 18, 14][level - 1] }
}
var ratio as 0.5 or 1.5 = 0.5
`;
  expect(await checkWren(source)).toEqual([]);
  const scopes = analyzeUnit(source);
  expect(scopes.outline.classes[0].members[0].parameters[0].type?.text).toBe("1 or 2 or 3");
});

describe("scopes", () => {
  const scopes = analyzeUnit(SOURCE);
  const local = (name: string, kind?: string) =>
    scopes.locals.find((l) => l.name === name && (!kind || l.kind === kind));

  test("a type in a head or a block is not a parameter", () => {
    expect(scopes.locals.map((l) => `${l.kind}:${l.name}`).sort()).toEqual(
      [
        "module:total",
        "module:stack",
        "local:n",
        "module:doubled",
        "module:named",
        "module:again",
        "module:plain",
        "param:n",
        "param:i",
        "param:key",
        "param:item",
        "param:fn",
        "param:name",
      ].sort(),
    );
  });

  test("names keep their annotations as written", () => {
    expect(local("total")?.annotation?.text).toBe("Num");
    expect(local("stack")?.annotation?.text).toBe("Stack(of Num)");
    expect(local("n", "local")?.annotation?.text).toBe("Num");
    expect(local("n", "param")?.annotation?.text).toBe("Num or Null");
    expect(local("i")?.annotation).toBeUndefined();
    expect(local("fn")?.annotation?.text).toBe("Fn(T) as U");
    expect(scopes.fields.get("Stack")?.map((f) => [f.name, f.annotation?.text])).toEqual([
      ["_items", "List(of T)"],
      ["__made", "Num"],
    ]);
  });

  test("a value after an annotation is still the value", () => {
    const text = (range: readonly [number, number] | undefined) =>
      range &&
      scopes.tokens
        .slice(range[0], range[1])
        .map((t) => t.text)
        .join(" ");
    expect(text(local("total")?.init)).toBe("0");
    expect(text(local("stack")?.init)).toBe("Stack . new ( )");
    expect(text(local("n", "local")?.iterates)).toBe("[ 1 , 2 ]");
  });

  test("the notation's words are listed, and nothing else", () => {
    const words = [...scopes.typeWords]
      .sort((a, b) => a - b)
      .map(
        (start) =>
          requireFixture(
            scopes.tokens.find((t) => t.start === start),
            "annotations.test.ts:137: expected scopes.tokens.find((t) => t.start === start)",
          ).text,
      );
    // record Contact { name … phone … or }, Store(of K), Stack(of T) is
    // Store(of T), List(of T), T or Null, map(of U)… List(of U),
    // Contact or Null, Stack(of Num), Num or Null, Stack(of Num).
    expect(words.join(" ")).toBe("record name phone or of of of of or of of or of or of");
    // `name` above is the record's field; the parameter `name` is a name.
    const param = requireFixture(
      local("name", "param"),
      'annotations.test.ts:143: expected local("name", "param")',
    );
    expect(scopes.typeWords.has(param.at.start)).toBe(false);
  });
});

describe("the service", () => {
  test("reports nothing about annotated code", () => {
    expect(service().diagnostics("s")).toEqual([]);
  });

  test("colours no word of the notation as a name", () => {
    const lines = SOURCE.split("\n");
    const words = service()
      .semanticTokens("s")
      .map((t) => lines[t.line - 1].slice(t.col - 1, t.endCol - 1));
    for (const word of ["of", "or", "as", "record"]) expect(words).not.toContain(word);
  });

  test("draws no type hint where an annotation already says it", () => {
    const hints = service().inlayHints("s", { parameters: false, types: true });
    const annotated = ["var total", "var stack", "var named", "var again", "for (n"].map(lineOf);
    expect(hints.filter((h) => annotated.includes(h.line))).toEqual([]);
    // Without an annotation the same value is hinted.
    expect(hints.filter((h) => h.line === lineOf("var plain")).map((h) => h.label)).toEqual([
      ": Stack(of Num)",
    ]);
  });

  test("renames a parameter in its body, never in a type", () => {
    const line = lineOf("find(name");
    const col = SOURCE.split("\n")[line - 1].indexOf("name") + 1;
    const plan = service().rename("s", { line, col }, "who");
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.units[0]?.edits.map((e) => [e.line, e.text])).toEqual([[line, "who"]]);
  });
});

test("Help's reference parser reads annotated heads by their names", () => {
  const [store, stack] = parseWrenClasses(SOURCE, { includePrivate: true });
  expect(store.name).toBe("Store");
  expect(stack.superclass).toBe("Store");
  expect(stack.members.map((m) => `${m.kind} ${m.display}`)).toEqual([
    "constructor new()",
    "method push(item)",
    "method pop()",
    "getter count",
    "method map(fn)",
    "method find(name)",
  ]);
  const [ops] = parseWrenClasses(
    "class V {\n  +(other as V) as V { this }\n  - as V { this }\n  [i as Num, j as Map(of String, Num)] as Num { i }\n  [i as Num]=(v as Num) { v }\n  static empty(of X) as List(of X) { [] }\n}",
  );
  expect(ops.members.map((m) => `${m.kind} ${m.signature}`)).toEqual([
    "operator +(_)",
    "operator -",
    "method [_,_]",
    "setter [_]=(_)",
    "getter static empty",
  ]);
});

// ── T3: a parameter annotated with a class is that class ───────────────────

describe("annotated parameters are typed", () => {
  const typed = (head: string) => {
    const source = `import "gui/toolkit" for PressSample, Button\nclass F {\n  ${head} {\n    e\n  }\n}\n`;
    const svc = createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
    return svc.resolve("u", "e", { line: 4, col: 5 });
  };

  // An annotation's type is exactly what it says (T5c: no narrowing edge).
  const T = (text: string) =>
    requireFixture(parseType(text), "annotations.test.ts:217: expected parseType(text)");

  test("a class, with or without type arguments", () => {
    expect(typed("f(e as PressSample)")?.type).toEqual(T("PressSample"));
    expect(typed("f(e as PressSample(of Button))")?.type).toEqual(T("PressSample(of Button)"));
    expect(typed("f(x, e as Button)")?.type).toEqual(T("Button"));
  });

  test("unions, blocks, literals and generics are kept whole", () => {
    for (const text of [
      "PressSample or Null",
      "Fn(Num)",
      '"left" or "right"',
      "List(of Button)",
      "Int",
      "Any",
      "Button or Num",
      "Printable",
    ])
      expect(typed(`f(e as ${text})`)?.type).toEqual(T(text));
  });

  test("and none without an annotation", () => {
    expect(typed("f(e)")?.type).toBeUndefined();
  });

  test("the member lists its annotated parameters", () => {
    const source = "class F {\n  f(e as PressSample(of Button), n) { e }\n}\n";
    const svc = createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
    expect(svc.classNamed("F")?.members.find((m) => m.name === "f")?.params).toEqual([
      { name: "e", type: parseType("PressSample(of Button)") },
      { name: "n" },
    ]);
  });

  test("completion after `e.` offers the annotated class's members", () => {
    const source =
      'import "gui/toolkit" for PressSample\nclass F {\n  f(e as PressSample) {\n    e\n  }\n  g(e) {\n    e\n  }\n}\n';
    const scope = createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    }).completionScope("u");
    expect(completionMembersAt(scope, ["e"], 4)?.map((m) => m.name)).toContain("preventDefault");
    expect(completionMembersAt(scope, ["e"], 7) ?? []).toEqual([]);
  });
});

// T5a: every annotation is a type — results, locals, fields, block and loop
// variables — and an override is typed by what it overrides (design § 3.9).
describe("every annotation is a type (T5a)", () => {
  const svcOf = (source: string) =>
    createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
  /** The type of `expression` where `marker` (a comment) is in `source`. */
  const typeAt = (source: string, marker: string, expression: string) => {
    const before = source.slice(0, source.indexOf(marker)).split("\n");
    return svcOf(source).resolve("u", expression, {
      line: before.length,
      col:
        requireFixture(before.at(-1), "annotations.test.ts:280: expected before.at(-1)").length + 1,
    })?.type;
  };
  const IMPORT = 'import "gui/toolkit" for Button, Text\n';

  test("a method's and a getter's declared result", () => {
    const source = `${IMPORT}class C {
  construct new() {}
  find(name as String) as Button or Null { null }
  first as Text { null }
}
var c = C.new()
/*here*/
`;
    expect(typeAt(source, "/*here*/", "c.find")).toEqual(parseType("Button or Null"));
    expect(typeAt(source, "/*here*/", "c.first")).toEqual({ kind: "class", name: "Text" });
  });

  test("a var, a loop variable and a block parameter", () => {
    const source = `${IMPORT}var b as Button = null
for (x as Text in []) {
  /*loop*/
}
[1].each {|y as Button| /*block*/ }
/*top*/
`;
    expect(typeAt(source, "/*top*/", "b")).toEqual({ kind: "class", name: "Button" });
    expect(typeAt(source, "/*loop*/", "x")).toEqual({ kind: "class", name: "Text" });
    expect(typeAt(source, "/*block*/", "y")).toEqual({ kind: "class", name: "Button" });
  });

  test("an annotated var assigned again keeps its type under the strict query", () => {
    const source = `${IMPORT}var b as Button = null
b = null
b.noSuchMember
`;
    const found = svcOf(source).diagnostics("u");
    expect(found.map((d) => d.code)).toContain("unknown-member");
    // Without the annotation, the reassignment leaves it untyped: silent.
    const plain = svcOf(source.replace(" as Button", "")).diagnostics("u");
    expect(plain.map((d) => d.code)).not.toContain("unknown-member");
  });

  test("a field's declaration, with or without an element", () => {
    const source = `${IMPORT}class F {
  _items as List(of Button)
  _label as Text
  construct new() {
    _items = []
    /*here*/
  }
}
`;
    expect(typeAt(source, "/*here*/", "_items")).toEqual(parseType("List(of Button)"));
    expect(typeAt(source, "/*here*/", "_items[0]")).toEqual({ kind: "class", name: "Button" });
    expect(typeAt(source, "/*here*/", "_label")).toEqual({ kind: "class", name: "Text" });
  });

  test("a type parameter names no class", () => {
    const source = `class Box(of T) {
  _v as T
  construct new(v as T) {
    _v = v
    /*here*/
  }
  map(of U)(fn as Fn(T) as U) as U { fn.call(_v) }
}
`;
    // T is a type parameter: a `param`, which answers no members (§ 3.4).
    const T = parseType("T", { typeParams: new Set(["T"]) });
    expect(typeAt(source, "/*here*/", "_v")).toEqual(T);
    expect(typeAt(source, "/*here*/", "v")).toEqual(T);
    const map = svcOf(source)
      .classNamed("Box")
      ?.members.find((m) => m.name === "map");
    expect(map?.returns).toEqual(parseType("U", { typeParams: new Set(["U"]) }));
    expect(map?.params).toEqual([
      { name: "fn", type: parseType("Fn(T) as U", { typeParams: new Set(["T", "U"]) }) },
    ]);
  });

  test("an override takes its parameters' and result's types from what it overrides", () => {
    const source = `${IMPORT}class Base {
  construct new() {}
  handle(e as Button, n as Num) {}
  made as Text { null }
}
class Derived is Base {
  construct new() { super() }
  handle(e, n) {
    /*here*/
  }
  made { null }
}
var d = Derived.new()
/*top*/
`;
    expect(typeAt(source, "/*here*/", "e")).toEqual({ kind: "class", name: "Button" });
    expect(typeAt(source, "/*here*/", "n")).toEqual({ kind: "class", name: "Num" });
    expect(typeAt(source, "/*top*/", "d.made")).toEqual({ kind: "class", name: "Text" });
  });

  test("an override with a different arity overrides nothing", () => {
    const source = `${IMPORT}class Base {
  handle(e as Button) {}
}
class Derived is Base {
  handle(e, extra) {
    /*here*/
  }
}
`;
    expect(typeAt(source, "/*here*/", "e")).toBeUndefined();
  });

  test("an edit to an annotation re-indexes the units that depend on it", () => {
    let a = `${IMPORT}class A {\n  construct new() {}\n  f() as Button { null }\n}\n`;
    const b = "var x = A.new().f()\nx.text\n";
    const svc = createWrenLanguageService({
      library: () => library,
      provider: {
        units: () => [
          { id: "a", source: a },
          { id: "b", source: b },
        ],
      },
    });
    svc.references("b", { line: 1, col: 5 });
    const before = svc.indexStats.reindexed;
    a = a.replace("as Button", "as Text");
    svc.references("b", { line: 1, col: 5 });
    // Both units: `a` because its text changed, `b` because a declaration
    // it depends on did (without annotations in the signature, only `a`).
    expect(svc.indexStats.reindexed - before).toBe(2);
  });
});

// T5b: one query. Only what is certain is typed (design § 3.8): no first
// item, no adds, no field assignment, no method body.
describe("only what is certain (T5b)", () => {
  const svcOf = (source: string) =>
    createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
  const typeAt = (source: string, marker: string, expression: string) => {
    const before = source.slice(0, source.indexOf(marker)).split("\n");
    return svcOf(source).resolve("u", expression, {
      line: before.length,
      col:
        requireFixture(before.at(-1), "annotations.test.ts:429: expected before.at(-1)").length + 1,
    })?.type;
  };

  test("a list literal's element only when every item is certain and one class", () => {
    const source = `var a = ["x", "y"]
var b = ["x", 1]
var c = []
var d = ["x", Fn.new {}]
/*here*/
`;
    expect(typeAt(source, "/*here*/", "a")).toEqual(parseType("List(of String)"));
    expect(typeAt(source, "/*here*/", "b")).toEqual({ kind: "class", name: "List" });
    expect(typeAt(source, "/*here*/", "c")).toEqual({ kind: "class", name: "List" });
  });

  test("what is added to an empty list says nothing", () => {
    const source = `class Item {
  construct new() {}
}
var all = []
all.add(Item.new())
/*here*/
`;
    expect(typeAt(source, "/*here*/", "all")).toEqual({ kind: "class", name: "List" });
  });

  test("a field is its declaration line, not its assignment", () => {
    const source = `class Item {
  construct new() {}
}
class Store {
  _declared as Item
  construct new() {
    _declared = Item.new()
    _assigned = Item.new()
    /*here*/
  }
}
`;
    expect(typeAt(source, "/*here*/", "_declared")).toEqual({ kind: "class", name: "Item" });
    expect(typeAt(source, "/*here*/", "_assigned")).toBeUndefined();
  });

  test("a one-line body is its result; a block body that returns a value says nothing", () => {
    const source = `class Item {
  construct new() {}
  static make() { Item.new() }
  static made { Item.new() }
  static built {
    return Item.new()
  }
}
/*here*/
`;
    const item = { kind: "class", name: "Item" };
    expect(typeAt(source, "/*here*/", "Item.make")).toEqual(item);
    expect(typeAt(source, "/*here*/", "Item.made")).toEqual(item);
    expect(typeAt(source, "/*here*/", "Item.built")).toBeUndefined();
  });

  test("iterating a Map gives MapEntries; its subscript gives the value", () => {
    const source = `var m = {"paul": "mccartney"}
for (entry in m) {
  /*loop*/
}
m.each {|e| /*block*/ }
`;
    // core.wren: a Map is a Sequence of its entries, so an entry knows its
    // key's and value's classes (a literal's keys are read like its values).
    const entry = parseType("MapEntry(of String, String)");
    expect(typeAt(source, "/*loop*/", "entry")).toEqual(entry);
    expect(typeAt(source, "/*block*/", "e")).toEqual(entry);
    expect(typeAt(source, "/*loop*/", "entry.value")).toEqual({ kind: "class", name: "String" });
    expect(typeAt(source, "/*loop*/", 'm["paul"]')).toEqual({ kind: "class", name: "String" });
  });

  test("a declared field's definition is its declaration line", () => {
    const source = `class Store {
  _items as List(of Num)
  construct new() {
    _items = []
    /*here*/
  }
}
`;
    const before = source.slice(0, source.indexOf("/*here*/")).split("\n");
    const found = svcOf(source).resolve("u", "_items", {
      line: before.length,
      col:
        requireFixture(before.at(-1), "annotations.test.ts:513: expected before.at(-1)").length + 1,
    });
    expect(found?.definition).toMatchObject({ kind: "source", line: 2, col: 3 });
  });
});

// T5c: the resolver speaks the type model — type arguments substitute,
// unions answer what every alternative has, Null is dropped for lookup.
describe("the resolver speaks Type (T5c)", () => {
  const svcOf = (source: string) =>
    createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
  const place = (source: string, marker: string) => {
    const before = source.slice(0, source.indexOf(marker)).split("\n");
    return {
      line: before.length,
      col:
        requireFixture(before.at(-1), "annotations.test.ts:529: expected before.at(-1)").length + 1,
    };
  };
  const membersAt = (source: string, marker: string, chain: string[]) =>
    (
      completionMembersAt(svcOf(source).completionScope("u"), chain, place(source, marker).line) ??
      []
    ).map((m) => m.name);

  test("a sample's source is the object it was annotated with", () => {
    const source = `import "gui/toolkit" for PressSample, Button
class F {
  f(e as PressSample(of Button)) {
    /*here*/
  }
  g(e as PressSample) {
    /*bare*/
  }
}
`;
    const svc = svcOf(source);
    expect(svc.resolve("u", "e.source", place(source, "/*here*/"))?.type).toEqual(
      parseType("Button or Null"),
    );
    // A bare sample's source is its bound's.
    expect(svc.resolve("u", "e.source", place(source, "/*bare*/"))?.type).toEqual(
      parseType("Widget or Null"),
    );
    // Button's own members, not only Widget's.
    expect(membersAt(source, "/*here*/", ["e", "source"])).toContain("tint");
    expect(membersAt(source, "/*bare*/", ["e", "source"])).not.toContain("tint");
  });

  test("a user generic class's members are seen through its arguments", () => {
    const source = `class Stack(of T) {
  construct new() { _items = [] }
  push(item as T) { _items.add(item) }
  pop() as T or Null { _items.removeAt(-1) }
  top as T { _items[-1] }
}
var s as Stack(of Num) = Stack.new()
/*here*/
`;
    const svc = svcOf(source);
    expect(svc.resolve("u", "s.pop", place(source, "/*here*/"))?.type).toEqual(
      parseType("Num or Null"),
    );
    expect(svc.resolve("u", "s.top", place(source, "/*here*/"))?.type).toEqual(parseType("Num"));
    expect(membersAt(source, "/*here*/", ["s", "top"])).toContain("sqrt");
  });

  test("X or Null completes X's members", () => {
    const source = `class Contact {
  construct new() {}
  name as String { "" }
}
class Book {
  static find(n) as Contact or Null { null }
}
/*here*/
`;
    expect(membersAt(source, "/*here*/", ["Book", "find"])).toContain("name");
  });

  test("a union completes the members every alternative has", () => {
    const source = `import "gui/toolkit" for Button, Text
var w as Button or Text = null
/*here*/
`;
    const names = membersAt(source, "/*here*/", ["w"]);
    expect(names).toContain("tooltip"); // both are Widgets
    expect(names).not.toContain("tint"); // only a Button has it
  });

  test("a subclass passes its arguments on", () => {
    const source = `class Item {
  construct new() {}
  label as String { "" }
}
class Shelf is List(of Item) {
  construct new() {}
}
var shelf as Shelf = Shelf.new()
/*here*/
`;
    expect(svcOf(source).resolve("u", "shelf[0]", place(source, "/*here*/"))?.type).toEqual(
      parseType("Item"),
    );
  });
});

// T5d: a name in a type position is a class, a record, a type parameter or
// a built-in type name — hovered, followed, found, renamed and checked.
describe("names in types (T5d)", () => {
  const SOURCE_T = `record Contact { name as String, phone as String or Null }
class Stack(of T) {
  construct new() {}
  push(item as T) {}
  pop() as T or Null { null }
}
class Book {
  static find(name as String) as Contact or Null { null }
  count as Int { 0 }
  any as Any { null }
}
`;
  const lines = SOURCE_T.split("\n");
  const at = (line: number, word: string, nth = 0) => {
    let col = -1;
    for (let i = 0; i <= nth; i++) col = lines[line - 1].indexOf(word, col + 1);
    return { line, col: col + 1 };
  };
  const svc = () =>
    createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source: SOURCE_T }] },
    });

  test("a record: hover, definition, references and rename", () => {
    const s = svc();
    expect(s.hover("u", "Contact", at(8, "Contact"))?.text).toBe(
      "record Contact { name as String, phone as String or Null }",
    );
    expect(s.definition("u", "Contact", at(8, "Contact"))).toEqual({
      kind: "source",
      unit: "u",
      line: 1,
      col: 8,
    });
    const refs = requireFixture(
      s.references("u", at(8, "Contact")),
      'annotations.test.ts:657: expected s.references("u", at(8, "Contact"))',
    );
    expect(refs.symbol.key).toBe("record:Contact");
    expect(refs.references.map((r) => `${String(r.line)}:${String(r.col)}`)).toEqual([
      "1:8",
      "8:34",
    ]);
    const plan = s.rename("u", at(1, "Contact"), "Person");
    expect(plan.ok).toBe(true);
    if (plan.ok)
      expect(
        plan.units.flatMap((u) => u.edits.map((e) => `${String(e.line)}:${String(e.col)}`)),
      ).toEqual(["1:8", "8:34"]);
  });

  test("a type parameter: hover, definition and its uses in its class", () => {
    const s = svc();
    expect(s.hover("u", "T", at(4, "T"))?.text).toBe("(type parameter) T");
    expect(s.definition("u", "T", at(5, "T"))).toEqual({
      kind: "source",
      unit: "u",
      line: 2,
      col: 16,
    });
    const refs = requireFixture(
      s.references("u", at(2, "T")),
      'annotations.test.ts:678: expected s.references("u", at(2, "T"))',
    );
    expect(refs.references.map((r) => `${String(r.line)}:${String(r.col)}`)).toEqual([
      "2:16",
      "4:16",
      "5:12",
    ]);
    expect(s.rename("u", at(2, "T"), "item")).toMatchObject({ ok: false });
  });

  test("the notation's own names hover with their meaning", () => {
    const s = svc();
    expect(s.hover("u", "Int", at(9, "Int"))?.text).toBe("(type) Int");
    expect(s.hover("u", "Any", at(10, "Any"))?.detail).toMatch(/Any value/);
  });

  test("an unknown type name is reported, with did-you-mean and its fix", () => {
    const source = "class F {\n  f(c as Contct) {}\n}\nrecord Contact { name as String }\n";
    const s = createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
    const found = s.diagnostics("u").filter((d) => d.code === "unknown-type");
    expect(found.map((d) => d.message)).toEqual([
      "No class, record or type parameter is named Contct. Did you mean Contact?",
    ]);
    const fixes = s.codeActions("u", { from: { line: 2, col: 10 }, to: { line: 2, col: 10 } });
    expect(fixes.map((a) => a.title)).toContain("Change to Contact");
  });

  test("an import used only in an annotation is a use of the class", () => {
    const source = 'import "gui/toolkit" for Button\nclass F {\n  f(b as Button) {}\n}\n';
    const s = createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
    expect(s.diagnostics("u").map((d) => d.code)).toEqual([]);
  });

  test("records, type parameters and built-in names colour as types", () => {
    const tokens = svc().semanticTokens("u");
    const typed = tokens
      .filter((t) => t.type === "type")
      .map((t) => SOURCE_T.slice(t.start, t.end));
    expect(typed).toEqual(["Contact", "T", "T", "T", "Contact", "Int", "Any"]);
  });
});

// T5d part 2: writing types — completion of type names, Add annotation, and
// a type hint written into the text.
describe("writing types (T5d)", () => {
  const svcOf = (source: string) =>
    createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
  const caret = (source: string) => {
    const before = source.slice(0, source.indexOf("|")).split("\n");
    return {
      source: source.replace("|", ""),
      at: {
        line: before.length,
        col:
          requireFixture(before.at(-1), "annotations.test.ts:733: expected before.at(-1)").length +
          1,
      },
    };
  };
  const typeLabels = (text: string) => {
    const { source, at } = caret(text);
    return (
      svcOf(source)
        .argumentCompletions("u", at)
        ?.options.map((o) => o.label) ?? null
    );
  };

  test("after `as`, `(of` and a type's `or`: type names, the nearest first", () => {
    const text = `record Contact { name as String }
class Stack(of T) {
  push(item as |) {}
}
`;
    const names = requireFixture(
      typeLabels(text),
      "annotations.test.ts:751: expected typeLabels(text)",
    );
    expect(names[0]).toBe("T");
    expect(names).toEqual<unknown>(
      expect.arrayContaining(["Contact", "Any", "Int", "Stack", "List"]),
    );
    expect(typeLabels("class F {\n  f(a as List(of |)) {}\n}\n")).toContain("String");
    expect(typeLabels("class F {\n  f(a as Num or N|) {}\n}\n")).toContain("Null");
  });

  test("never after an import's as, nor an `or` outside a type", () => {
    expect(typeLabels('import "std/json" for JSON as |')).toBeNull();
    expect(typeLabels("var a = true\nvar b = a or |")).toBeNull();
  });

  test("Add annotation writes a var's certain type", () => {
    const source = "class Item {\n  construct new() {}\n}\nvar item = Item.new()\n";
    const actions = svcOf(source).codeActions("u", {
      from: { line: 4, col: 6 },
      to: { line: 4, col: 6 },
    });
    const add = actions.find((a) => a.title.startsWith("Add annotation"));
    expect(add?.title).toBe("Add annotation: as Item");
    expect(add?.edit?.units[0]?.after).toContain("var item as Item = Item.new()");
    // A name with nothing certain to write offers nothing.
    const plain = svcOf("var x = null\nx = 3\n").codeActions("u", {
      from: { line: 1, col: 6 },
      to: { line: 1, col: 6 },
    });
    expect(plain.some((a) => a.title.startsWith("Add annotation"))).toBe(false);
  });

  test("a type hint carries the annotation to write", () => {
    const source =
      "class Item {\n  construct new() {}\n  static make() as Item or Null { null }\n}\nvar item = Item.make()\n";
    const hint = svcOf(source)
      .inlayHints("u", { parameters: false, types: true })
      .find((h) => h.kind === "type");
    expect(hint).toMatchObject({ label: ": Item", insert: " as Item or Null" });
  });
});

// T6: the library's sources are typed — the core by core.wren, std/signal by
// its own annotations — and a generic's arguments come from what a call is
// given (design § 3.4).
describe("library sources (T6)", () => {
  const typeAt = (source: string, marker: string, expression: string) => {
    const before = source.slice(0, source.indexOf(marker)).split("\n");
    return createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    }).resolve("u", expression, {
      line: before.length,
      col:
        requireFixture(before.at(-1), "annotations.test.ts:799: expected before.at(-1)").length + 1,
    })?.type;
  };
  const T = (text: string) => parseType(text);

  test("the core's results come from core.wren", () => {
    const source = `var s = "a,b"
var n = 3.7
/*here*/
`;
    expect(typeAt(source, "/*here*/", "s.split")).toEqual(T("List(of String)"));
    expect(typeAt(source, "/*here*/", "s.bytes")).toEqual(T("Sequence(of Num)"));
    expect(typeAt(source, "/*here*/", "n.round")).toEqual(T("Num"));
    expect(typeAt(source, "/*here*/", "Num.fromString")).toEqual(T("Num or Null"));
  });

  test("a constructor's class arguments come from what it is given", () => {
    const source = `import "std/signal" for Signal
var count = Signal.new(0)
var entry = MapEntry.new("a", 1)
var names = List.filled(3, "x")
class Stack(of T) {
  construct new() {}
}
var stack = Stack.new()
/*here*/
`;
    expect(typeAt(source, "/*here*/", "count")).toEqual(T("Signal(of Num)"));
    expect(typeAt(source, "/*here*/", "count.value")).toEqual(T("Num"));
    expect(typeAt(source, "/*here*/", "entry")).toEqual(T("MapEntry(of String, Num)"));
    expect(typeAt(source, "/*here*/", "names")).toEqual(T("List(of String)"));
    // Given nothing, a generic stays bare (§ 3.4).
    expect(typeAt(source, "/*here*/", "stack")).toEqual(T("Stack"));
  });

  test("a block's parameters from its declared Fn, its result from its body", () => {
    const source = `import "std/signal" for Signal
var names as Signal(of List(of String)) = Signal.new([])
var count = Signal.computed { names.value.count }
var lengths = names.value.map {|n| n.count }
var total = [1, 2].reduce(0) {|sum, x| sum + x }
names.value.each {|name| /*each*/ }
[1, 2].reduce(0) {|sum, x| /*reduce*/ }
Signal.root {|dispose| /*root*/ }
/*here*/
`;
    expect(typeAt(source, "/*here*/", "count")).toEqual(T("Computed(of Num)"));
    expect(typeAt(source, "/*here*/", "count.value")).toEqual(T("Num"));
    expect(typeAt(source, "/*here*/", "lengths")).toEqual(T("Sequence(of Num)"));
    expect(typeAt(source, "/*here*/", "total")).toEqual(T("Num"));
    expect(typeAt(source, "/*each*/", "name")).toEqual(T("String"));
    expect(typeAt(source, "/*reduce*/", "sum")).toEqual(T("Num"));
    expect(typeAt(source, "/*reduce*/", "x")).toEqual(T("Num"));
    expect(typeAt(source, "/*root*/", "dispose")).toEqual(T("Fn"));
  });

  test("only what is certain: a disagreement or an unknown binds nothing", () => {
    const source = `import "std/signal" for Signal
import "std/json" for JSON
var told = Signal.new(JSON.parse("1"))
var many = [1, 2].map {|x|
  return x
}
/*here*/
`;
    // Any says nothing; a block on several lines gives what its return
    // says, which is not read.
    expect(typeAt(source, "/*here*/", "JSON.parse")).toEqual(T("Any"));
    expect(typeAt(source, "/*here*/", "told")).toEqual(T("Signal"));
    expect(typeAt(source, "/*here*/", "many")).toEqual(T("Sequence"));
  });
});

// T6b: the generated VM rules say what they take — `each` is generic in its
// item, `bind<X>` follows a Signal of what the setter takes.
describe("generated VM rules (T6b)", () => {
  const svcOf = (source: string) =>
    createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
  const typeAt = (source: string, marker: string, expression: string) => {
    const before = source.slice(0, source.indexOf(marker)).split("\n");
    return svcOf(source).resolve("u", expression, {
      line: before.length,
      col:
        requireFixture(before.at(-1), "annotations.test.ts:883: expected before.at(-1)").length + 1,
    })?.type;
  };

  test("each's block gets what the followed list holds", () => {
    const source = `import "gui/toolkit" for Box, Text
import "std/signal" for Signal
var names = Signal.new(["Ada", "Grace"])
var shown = Signal.computed { names.value.map {|n| n.count }.toList }
Box.new().flow("column").each(names) {|name| /*signal*/ }
Box.new().flow("column").each(shown) {|length| /*computed*/ }
Box.new().flow("column").each(Signal.new([])) {|item| /*unknown*/ }
`;
    expect(typeAt(source, "/*signal*/", "name")).toEqual(parseType("String"));
    expect(typeAt(source, "/*computed*/", "length")).toEqual(parseType("Num"));
    // An empty list says nothing about its items (§ 8.2).
    expect(typeAt(source, "/*unknown*/", "item")).toBeUndefined();
  });

  test("bind<X> takes a Signal, a Computed or a block of what the setter takes", () => {
    const member = requireFixture(
      requireFixture(
        library.classes.get("Widget"),
        'annotations.test.ts:903: expected library.classes.get("Widget")',
      ).members.find((m) => m.name === "bindTooltip"),
      'annotations.test.ts:903: expected library.classes.get("Widget")!.members.find((m) => m.name === "bindTooltip")',
    );
    expect(member.params?.[0]?.type).toEqual(
      parseType("Signal(of String) or Computed(of String) or Fn() as String"),
    );
  });
});

// T8: checking. Narrowing (§ 5.2) makes the guarded code the samples
// already write quiet; what is left is a real gap.
describe("checking (T8)", () => {
  const svcOf = (source: string) =>
    createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
  const codes = (source: string, code: string) =>
    svcOf(source)
      .diagnostics("u")
      .filter((d) => d.code === code)
      .map((d) => `${String(d.line)}:${String(d.col)} ${d.message}`);
  const CONTACT = `class Contact {
  construct new() {}
  name as String { "Ada" }
  static find(n as String) as Contact or Null { null }
}
`;

  test("possibly-null: a local that may be null, with no guard before the send", () => {
    const source = `${CONTACT}class Book {
  construct new() {}
  show(n as String) {
    var c = Contact.find(n)
    System.print(c.name)
    if (c == null) return
    System.print(c.name)
    System.print(c.toString)
  }
  other(c as Contact or Null) {
    if (c != null) System.print(c.name)
    var ok = c != null && c.name == "Ada"
  }
}
var top = Contact.find("x")
System.print(top.name)
`;
    // Only the first send: after the guard it is a Contact; toString is
    // Null's too; a module variable is never reported.
    expect(codes(source, "possibly-null")).toEqual([
      "10:20 c may be null here: its type is Contact or Null.",
    ]);
    const actions = svcOf(source).codeActions("u", {
      from: { line: 10, col: 20 },
      to: { line: 10, col: 20 },
    });
    const guard = actions.find((a) => a.title === "Add if (c == null) return");
    expect(guard?.edit?.units[0]?.after.split("\n").slice(9, 11)).toEqual([
      "    if (c == null) return",
      "    System.print(c.name)",
    ]);
  });

  test("type-mismatch: arguments, annotated variables and fields, and results", () => {
    const source = `${CONTACT}import "system/files" for Files
class Book {
  construct new() {}
  count as Num { 1 }
  label() as String {
    return count
  }
  each() as Num {
    [1].each {|x| return "fine: a block's own" }
    return 2
  }
  field() {
    _n = "one"
  }
  _n as Num
}
var n = 3
Files.readText(n)
Files.readText("a" + "b")
var total as Num = "zero"
total = 4
var maybe = Contact.find("x")
var who as Contact = maybe
`;
    expect(codes(source, "type-mismatch")).toEqual([
      "11:12 A Num does not fit label's result, which is a String.",
      "18:10 A String does not fit _n, which is a Num.",
      "23:16 A Num does not fit readText's path, which is a String.",
      "25:20 A String does not fit total, which is a Num.",
    ]);
    // The Num given where a String goes converts; an annotation can change.
    const at = (line: number, col: number) =>
      svcOf(source)
        .codeActions("u", { from: { line, col }, to: { line, col } })
        .map((a) => a.title);
    expect(at(23, 16)).toContain("Convert with .toString");
    expect(at(25, 20)).toContain("Change the annotation to String");
  });

  test("type-mismatch leaves alone what it cannot settle", () => {
    const source = `import "gui/toolkit" for Text
var side = "left"
Text.new("x").textAlign(side)
Text.new("x").textAlign("center")
`;
    // A String variable may be one of the literals; a literal that is one fits.
    expect(codes(source, "type-mismatch")).toEqual([]);
    expect(
      codes(`import "gui/toolkit" for Text\nText.new("x").textAlign("middel")\n`, "type-mismatch"),
    ).toHaveLength(1);
  });

  test("not-callable: a block that takes more than it is given", () => {
    const source = `var list = [1, 2]
list.each {|a, b| System.print(a) }
list.map {|x| x }
var m = {"a": 1}
m.each {|e as MapEntry(of String, Num)| System.print(e.key) }
`;
    expect(codes(source, "not-callable")).toEqual([
      "2:12 each calls its block with 1 value; this block takes 2.",
    ]);
    const fix = svcOf(source)
      .codeActions("u", { from: { line: 2, col: 12 }, to: { line: 2, col: 12 } })
      .find((a) => a.title === "Keep |a|");
    expect(fix?.edit?.units[0]?.after.split("\n")[1]).toBe("list.each {|a| System.print(a) }");
  });

  test("levels (§ 5.3): Off drops the type rules, Strict raises them and adds untyped", () => {
    const source = `${CONTACT}class Book {
  construct new() {}
  show(n) {
    var c = Contact.find("x")
    System.print(c.name)
    var total as Num = "zero"
  }
  private_(n) {}
}
`;
    const at = (typing: "standard" | "strict" | "off") =>
      createWrenLanguageService({
        typing: () => typing,
        library: () => library,
        provider: { units: () => [{ id: "u", source }] },
      })
        .diagnostics("u")
        .filter((d) =>
          ["type-mismatch", "possibly-null", "untyped", "not-callable"].includes(d.code),
        )
        .map((d) => `${d.code}:${d.severity}${d.code === "untyped" ? ` ${d.message}` : ""}`);
    expect(at("standard")).toEqual(["possibly-null:info", "type-mismatch:warning"]);
    expect(at("off")).toEqual([]);
    expect(at("strict")).toEqual([
      "untyped:info Parameter n has no type.",
      "possibly-null:warning",
      "type-mismatch:error",
    ]);
  });

  test("a body that can only give back null needs no result annotation, and its result is Null", () => {
    const source = `class Book {
  construct new() {}
  reset() {
    var n = 1
    if (n > 0) {
      return
    }
    Fn.new { return 2 }
    [1].each {|x| System.print(x) }
  }
  empty() {}
  page() { 3 }
  count() {
    if (true) {
      return 4
    }
  }
  close() {
    return null
  }
}
var b = Book.new()
var r = b.reset()
var e = b.empty()
`;
    const s = createWrenLanguageService({
      typing: () => "strict",
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
    expect(
      s
        .diagnostics("u")
        .filter((d) => d.code === "untyped")
        .map((d) => d.message),
    ).toEqual(["count's result has no type."]);
    const lines = source.split("\n");
    const at = (line: number, word: string) => ({
      line,
      col: requireFixture(lines[line - 1], "expected lines[line - 1]").indexOf(word) + 1,
    });
    expect(s.hover("u", "r", at(23, "r"))?.text).toContain("as Null");
    expect(s.hover("u", "e", at(24, "e"))?.text).toContain("as Null");
  });

  test("a one-line body's result is its expression's type when that is certain", () => {
    const source = `class Store {
  __display as List(of String) or Null
  static display { __display }
  static size { 3 }
  static label { display }
  static guess(x) { x.foo }
  static ping { pong }
  static pong { ping }
}
var d = Store.display
var n = Store.size
var l = Store.label
`;
    const s = createWrenLanguageService({
      typing: () => "strict",
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
    expect(
      s
        .diagnostics("u")
        .filter((d) => d.code === "untyped")
        .map((d) => d.message),
    ).toEqual([
      "guess's result has no type.",
      "Parameter x has no type.",
      "ping's result has no type.",
      "pong's result has no type.",
    ]);
    const lines = source.split("\n");
    const at = (line: number, word: string) => ({
      line,
      col: requireFixture(lines[line - 1], "expected lines[line - 1]").indexOf(word) + 1,
    });
    expect(s.hover("u", "d", at(10, "d"))?.text).toContain("as List(of String) or Null");
    expect(s.hover("u", "n", at(11, "n"))?.text).toContain("as Num");
    expect(s.hover("u", "l", at(12, "l"))?.text).toContain("as List(of String) or Null");
  });
});

// T9: records — a Map with known string keys, erased (§ 3.5).
describe("records (T9)", () => {
  const svcOf = (source: string) =>
    createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
  const found = (source: string, ...codes: string[]) =>
    svcOf(source)
      .diagnostics("u")
      .filter((d) => codes.includes(d.code))
      .map((d) => `${String(d.line)}:${String(d.col)} ${d.code} ${d.message}`);
  const typeAt = (source: string, expression: string) => {
    const lines = source.split("\n");
    return svcOf(source).resolve("u", expression, { line: lines.length, col: 1 })?.type;
  };
  const RECORD = `record Contact { name as String, phone as String or Null }
`;

  test("a record type: its fields by a string key; any other key is no type", () => {
    const source = `${RECORD}var c as Contact = {"name": "Ada"}
var text = c["name"]
`;
    expect(typeAt(source, 'c["name"]')).toEqual(parseType("String"));
    expect(typeAt(source, 'c["phone"]')).toEqual(parseType("String or Null"));
    expect(typeAt(source, 'c["nmae"]')).toBeUndefined();
    expect(typeAt(source, "text")).toEqual(parseType("String"));
  });

  test("a record returned where its result says the record (or Null) fits", () => {
    const source = `${RECORD}class Book {
  _contacts as List(of Contact)
  find(name as String) as Contact or Null {
    for (c in _contacts) if (c["name"] == name) return c
    return null
  }
}
`;
    expect(found(source, "type-mismatch")).toEqual([]);
  });

  test("unknown-key and missing-key, with did you mean and Add", () => {
    const source = `${RECORD}var a as Contact = {"name": "Ada", "phnoe": "1"}
var b as Contact = {"phone": null}
System.print(a["nmae"])
var ok as Contact = {"name": "Grace"}
`;
    expect(found(source, "unknown-key", "missing-key")).toEqual([
      '2:36 unknown-key Contact has no key "phnoe". Did you mean "phone"?',
      '3:20 missing-key Contact needs "name".',
      '4:16 unknown-key Contact has no key "nmae". Did you mean "name"?',
    ]);
    const add = svcOf(source)
      .codeActions("u", { from: { line: 3, col: 20 }, to: { line: 3, col: 20 } })
      .find((a) => a.title === 'Add "name"');
    expect(add?.edit?.units[0]?.after.split("\n")[2]).toBe(
      'var b as Contact = {"phone": null, "name": ""}',
    );
  });

  test("a binding's record parameter checks its keys too", () => {
    const source = `import "system/dialog" for Dialog
Dialog.show("Saved", {"titel": "Book"})
`;
    const keys = found(source, "unknown-key");
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain('Did you mean "title"?');
  });

  test("a binding's record is written by its name, with no import", () => {
    const source = `import "system/dialog" for Dialog
var opts as MessageBoxOptions = {"titel": "Book"}
Dialog.show("Saved", opts)
`;
    expect(library.records.get("MessageBoxOptions")?.kind).toBe("record");
    const keys = found(source, "unknown-key", "type-mismatch", "unknown-name");
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain('MessageBoxOptions has no key "titel". Did you mean "title"?');
    expect(typeAt(source, 'opts["title"]')).toEqual(parseType("String or Null"));
    // Hover says its keys; Go to Definition opens its generated declaration.
    const s = svcOf(source);
    const at = { line: 2, col: 13 };
    expect(s.hover("u", "MessageBoxOptions", at)?.text).toBe(
      'record MessageBoxOptions { title as String or Null, buttons as List(of String) or Null, destructive as List(of String) or Null, icon as "info" or "warning" or "error" or "question" or Null, over as Bool or Null, modal as Bool or Null, agree as List(of String) or Null }',
    );
    expect(s.definition("u", "MessageBoxOptions", at)).toEqual({
      kind: "declaration",
      className: "MessageBoxOptions",
    });
    // From inside the name too (an editor's caret mid-word).
    expect(s.definition("u", "MessageBoxOptions", { line: 2, col: 21 })?.kind).toBe("declaration");
    expect(s.declaration("MessageBoxOptions")?.source).toContain(
      "record MessageBoxOptions {\n  title as String or Null\n",
    );
  });

  test("a value passes where its twin record is taken, and a Map literal still does", () => {
    const source = `import "gui/values" for ColorPicker
import "gui/content" for CodeEditor
var editor = CodeEditor.new()
var picker = ColorPicker.new()
var bounds = editor.caretBounds()
if (bounds != null) picker.open(bounds)
picker.open({"left": 0, "top": 0, "right": 10, "bottom": 10})
picker.open({"left": 0, "top": 0, "rigth": 10, "bottom": 10})
`;
    expect(found(source, "type-mismatch", "possibly-null", "unknown-key")).toEqual([
      '8:35 unknown-key ScreenBounds has no key "rigth". Did you mean "right"?',
    ]);
    const help = svcOf(source).signatureHelp("u", { line: 6, col: 33 });
    expect(help?.signatures.map((s) => s.label)).toContain(
      "ColorPicker.open(anchor as ScreenBounds)",
    );
  });

  test("a Map literal fits a value class whose twin record it matches, checked by its keys", () => {
    const source = `import "gui/lists" for Sidebar, SidebarGroup, SidebarItemSpec
class V {
  static groups(n as Num) as List(of SidebarGroup) {
    return [{"header": "Feeds", "items": [V.row("a", "A", n)]}]
  }
  static row(id as String, label as String, n as Num) as SidebarItemSpec {
    if (n > 0) return {"id": id, "label": label, "badgeCount": n}
    return {"id": id, "lable": label}
  }
}
var g as SidebarGroup = {"items": []}
var wrong as SidebarItemSpec = {"label": "No id"}
Sidebar.new().groups(V.groups(1))
`;
    expect(found(source, "type-mismatch", "unknown-key", "missing-key")).toEqual([
      '8:12 missing-key SidebarItemSpec needs "label".',
      '8:23 unknown-key SidebarItemSpec has no key "lable". Did you mean "label"?',
      '12:32 missing-key SidebarItemSpec needs "id".',
    ]);
  });

  test("every record the bindings name is one shape, and never a class", () => {
    for (const [name, rec] of library.records) {
      expect(library.classes.has(name)).toBe(false);
      expect(rec.kind === "record" && rec.name).toBe(name);
    }
    expect(library.records.size).toBeGreaterThan(50);
  });

  test('a record\'s keys complete inside c["…"] and in an expected map literal', () => {
    const source = `${RECORD}class Book {
  static add(c as Contact) {}
}
var c as Contact = {"name": "Ada"}
`;
    const keys = (text: string, line: number, col: number) =>
      svcOf(source + text)
        .argumentCompletions("u", { line, col })
        ?.options.map((o) => o.label);
    expect(keys('System.print(c["\n', 6, 17)).toEqual(["name", "phone"]);
    expect(keys('Book.add({"\n', 6, 12)).toEqual(["name", "phone"]);
  });

  test("Convert map to record: a record from the literal, the var annotated", () => {
    const source = `var contact = {"name": "Ada", "age": 36}
`;
    const convert = svcOf(source)
      .codeActions("u", { from: { line: 1, col: 6 }, to: { line: 1, col: 6 } })
      .find((a) => a.title === "Convert map to record Contact");
    expect(convert?.edit?.units[0]?.after).toBe(`record Contact { name as String, age as Num }
var contact as Contact = {"name": "Ada", "age": 36}
`);
  });
});
