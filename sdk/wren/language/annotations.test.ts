// Type annotations in the language service (T2 of
// docs/superpowers/plans/2026-09-29-wren-type-hints.md): annotated Wren is
// read correctly, and nothing is inferred from it yet. The words of the
// notation are not names, a type in a head is not a parameter, and a value
// after an annotation is still the value. The fixture is real Wren: the
// vendored VM compiles it.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { APP_TABLE } from "../../../shell/app-table.ts";
import type { AppsRegistry } from "../../system/scripting/internal/dictionary-model.ts";
import { completionMembersAt } from "../../platform/renderer/code-editor-completion.ts";
import { checkWren } from "../compile-check.ts";
import { ROOT } from "../corpus.test.ts";
import { parseWrenClasses } from "../reference.ts";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import { analyzeUnit } from "./scopes.ts";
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
var doubled = [1, 2].map {|n as Num or Null, i| n * 2 }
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
      .map((start) => scopes.tokens.find((t) => t.start === start)!.text);
    // record Contact { name … phone … or }, Store(of K), Stack(of T) is
    // Store(of T), List(of T), T or Null, map(of U)… List(of U),
    // Contact or Null, Stack(of Num), Num or Null, Stack(of Num).
    expect(words.join(" ")).toBe("record name phone or of of of of or of of or of or of");
    // `name` above is the record's field; the parameter `name` is a name.
    const param = local("name", "param")!;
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
      .map((t) => lines[t.line - 1]!.slice(t.col - 1, t.endCol - 1));
    for (const word of ["of", "or", "as", "record"]) expect(words).not.toContain(word);
  });

  test("draws no type hint where an annotation already says it", () => {
    const hints = service().inlayHints("s", { parameters: false, types: true });
    const annotated = ["var total", "var stack", "var named", "var again", "for (n"].map(lineOf);
    expect(hints.filter((h) => annotated.includes(h.line))).toEqual([]);
    // Without an annotation the same value is hinted.
    expect(hints.filter((h) => h.line === lineOf("var plain")).map((h) => h.label)).toEqual([
      ": Stack",
    ]);
  });

  test("renames a parameter in its body, never in a type", () => {
    const line = lineOf("find(name");
    const col = SOURCE.split("\n")[line - 1]!.indexOf("name") + 1;
    const plan = service().rename("s", { line, col }, "who");
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.units[0]?.edits.map((e) => [e.line, e.text])).toEqual([[line, "who"]]);
  });
});

test("Help's reference parser reads annotated heads by their names", () => {
  const [store, stack] = parseWrenClasses(SOURCE, { includePrivate: true });
  expect(store?.name).toBe("Store");
  expect(stack?.superclass).toBe("Store");
  expect(stack?.members.map((m) => `${m.kind} ${m.display}`)).toEqual([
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
  expect(ops?.members.map((m) => `${m.kind} ${m.signature}`)).toEqual([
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

  test("a class, with or without type arguments", () => {
    expect(typed("f(e as PressSample)")?.type).toEqual({ className: "PressSample" });
    expect(typed("f(e as PressSample(of Button))")?.type).toEqual({ className: "PressSample" });
    expect(typed("f(x, e as Button)")?.type).toEqual({ className: "Button" });
  });

  test("a type the resolver has one class for (annotated.ts's table)", () => {
    expect(typed("f(e as PressSample or Null)")?.type).toEqual({ className: "PressSample" });
    expect(typed("f(e as Fn(Num))")?.type).toEqual({ className: "Fn" });
    expect(typed('f(e as "left" or "right")')?.type).toEqual({ className: "String" });
    expect(typed("f(e as List(of Button))")?.type).toEqual({
      className: "List",
      element: { className: "Button" },
    });
    expect(typed("f(e as Int)")?.type).toEqual({ className: "Num" });
  });

  test("and none for the rest", () => {
    for (const head of ["f(e)", "f(e as Any)", "f(e as Button or Num)", "f(e as Text)"])
      expect(typed(head)?.type).toBeUndefined();
  });

  test("the member lists its annotated parameters", () => {
    const source = "class F {\n  f(e as PressSample(of Button), n) { e }\n}\n";
    const svc = createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "u", source }] },
    });
    expect(svc.classNamed("F")?.members.find((m) => m.name === "f")?.params).toEqual([
      { name: "e", type: { className: "PressSample" } },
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
      col: before.at(-1)!.length + 1,
    })?.type;
  };
  const IMPORT = 'import "gui/toolkit" for Button, Label\n';

  test("a method's and a getter's declared result", () => {
    const source = `${IMPORT}class C {
  construct new() {}
  find(name as String) as Button or Null { null }
  first as Label { null }
}
var c = C.new()
/*here*/
`;
    expect(typeAt(source, "/*here*/", "c.find")).toEqual({ className: "Button" });
    expect(typeAt(source, "/*here*/", "c.first")).toEqual({ className: "Label" });
  });

  test("a var, a loop variable and a block parameter", () => {
    const source = `${IMPORT}var b as Button = null
for (x as Label in []) {
  /*loop*/
}
[1].each {|y as Button| /*block*/ }
/*top*/
`;
    expect(typeAt(source, "/*top*/", "b")).toEqual({ className: "Button" });
    expect(typeAt(source, "/*loop*/", "x")).toEqual({ className: "Label" });
    expect(typeAt(source, "/*block*/", "y")).toEqual({ className: "Button" });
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
  _label as Label
  construct new() {
    _items = []
    /*here*/
  }
}
`;
    expect(typeAt(source, "/*here*/", "_items")).toEqual({
      className: "List",
      element: { className: "Button" },
    });
    expect(typeAt(source, "/*here*/", "_items[0]")).toEqual({ className: "Button" });
    expect(typeAt(source, "/*here*/", "_label")).toEqual({ className: "Label" });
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
    expect(typeAt(source, "/*here*/", "_v")).toBeUndefined();
    expect(typeAt(source, "/*here*/", "v")).toBeUndefined();
    const map = svcOf(source)
      .classNamed("Box")
      ?.members.find((m) => m.name === "map");
    expect(map?.returns).toBeUndefined();
    expect(map?.params).toEqual([{ name: "fn", type: { className: "Fn" } }]);
  });

  test("an override takes its parameters' and result's types from what it overrides", () => {
    const source = `${IMPORT}class Base {
  construct new() {}
  handle(e as Button, n as Num) {}
  made as Label { null }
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
    expect(typeAt(source, "/*here*/", "e")).toEqual({ className: "Button" });
    expect(typeAt(source, "/*here*/", "n")).toEqual({ className: "Num" });
    expect(typeAt(source, "/*top*/", "d.made")).toEqual({ className: "Label" });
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
    a = a.replace("as Button", "as Label");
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
      col: before.at(-1)!.length + 1,
    })?.type;
  };

  test("a list literal's element only when every item is certain and one class", () => {
    const source = `var a = ["x", "y"]
var b = ["x", 1]
var c = []
var d = ["x", Fn.new {}]
/*here*/
`;
    expect(typeAt(source, "/*here*/", "a")).toEqual({
      className: "List",
      element: { className: "String" },
    });
    expect(typeAt(source, "/*here*/", "b")).toEqual({ className: "List" });
    expect(typeAt(source, "/*here*/", "c")).toEqual({ className: "List" });
  });

  test("what is added to an empty list says nothing", () => {
    const source = `class Item {
  construct new() {}
}
var all = []
all.add(Item.new())
/*here*/
`;
    expect(typeAt(source, "/*here*/", "all")).toEqual({ className: "List" });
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
    expect(typeAt(source, "/*here*/", "_declared")).toEqual({ className: "Item" });
    expect(typeAt(source, "/*here*/", "_assigned")).toBeUndefined();
  });

  test("a method's or getter's body says nothing about its result", () => {
    const source = `class Item {
  construct new() {}
  static make() { Item.new() }
  static made { Item.new() }
}
/*here*/
`;
    expect(typeAt(source, "/*here*/", "Item.make")).toBeUndefined();
    expect(typeAt(source, "/*here*/", "Item.made")).toBeUndefined();
  });

  test("iterating a Map gives MapEntries; its subscript gives the value", () => {
    const source = `var m = {"paul": "mccartney"}
for (entry in m) {
  /*loop*/
}
m.each {|e| /*block*/ }
`;
    expect(typeAt(source, "/*loop*/", "entry")).toEqual({ className: "MapEntry" });
    expect(typeAt(source, "/*block*/", "e")).toEqual({ className: "MapEntry" });
    expect(typeAt(source, "/*loop*/", 'm["paul"]')).toEqual({ className: "String" });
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
      col: before.at(-1)!.length + 1,
    });
    expect(found?.definition).toMatchObject({ kind: "source", line: 2, col: 3 });
  });
});
