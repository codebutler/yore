import { itemAt } from "../../std/array.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// LSP slice 2 (+3), app-agnostic: signature help, document highlight and the
// type inference that makes chains like `contacts.all[0].name` resolve —
// over a plain multi-file program (Scribe's shape) and the real library. The
// Wrench cells (controls, forms, samples) are apps/wrench/language-provider.test.ts.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { completionMembersAt } from "../../platform/renderer/code-editor-completion.ts";
import { completionChain } from "../../platform/renderer/code-editor-completion.ts";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import { chainParts, createWrenLanguageService, type WrenLanguageService } from "./service.ts";
import type { LanguageProvider, SignatureHelp, SourceUnit } from "./types.ts";

const ROOT = join(import.meta.dir, "../../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary((path) => Bun.file(join(ROOT, path)).text(), {});
});

const CONTACTS = `class Contact {
  construct new(name, phone) {
    _name = name
    _phone = phone
  }
  name as String { _name }
  phone as String { _phone }
  call() { System.print("Calling %(_phone)") }
  call(times) { System.print("Calling %(times) times") }
}

class Contacts {
  __all as List(of Contact)

  static all as List(of Contact) {
    if (__all == null) __all = []
    return __all
  }
  static add(name, phone) { __all.add(Contact.new(name, phone)) }
  static make(name) as Contact { Contact.new(name, "") }
  static named(name) as Contact {
    var found = Contact.new(name, "?")
    return found
  }
}
`;

const MAIN = `var first = Contacts.all[0]
System.print(first.name)
System.print(Contacts.all[0].name)
var made = Contacts.make("Ada")
for (c in Contacts.all) System.print(c.phone)
var names = ["Ada", "Grace"]
var counts = {"a": Contact.new("x", "y")}
for (i in 0...3) System.print(i)
Contacts.all.each {|c| c.call() }
(0...4).map {|n| n.sqrt }
var timer = Timers.every(1000) { System.print("tick") }
var text = Files.readText("/Home/a.txt")
first.call(2)
var count = 1
count = count + 1
System.print(count)
`;

function provider(units: () => SourceUnit[]): LanguageProvider {
  return { units };
}

/** The 1-based place of `name` (the nth time `lineText` appears), plus an
 *  offset into the name. */
function pos(source: string, lineText: string, name: string, extra = 0, nth = 0) {
  const lines = source.split("\n");
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    const at = lines[i].indexOf(lineText);
    if (at < 0) continue;
    if (seen++ < nth) continue;
    const inLine = lineText.indexOf(name);
    if (inLine < 0) throw new Error(`no "${name}" in "${lineText}"`);
    return { line: i + 1, col: at + inLine + 1 + extra };
  }
  throw new Error(`no line "${lineText}"`);
}

/** The label of the active signature with its active parameter bracketed. */
function shown(help: SignatureHelp | null): string | null {
  if (!help) return null;
  const sig = help.signatures[help.active];
  const p = itemAt(sig.parameters, help.activeParameter);
  return p
    ? `${sig.label.slice(0, p.start)}[${sig.label.slice(p.start, p.end)}]${sig.label.slice(p.end)}`
    : sig.label;
}

describe("chains through subscripts, loops, blocks and declared results", () => {
  let svc: WrenLanguageService;
  beforeAll(() => {
    const units = [
      { id: "contacts", source: CONTACTS, label: "contacts.wren" },
      { id: "main", source: MAIN, label: "main.wren" },
    ];
    svc = createWrenLanguageService({ library: () => library, provider: provider(() => units) });
  });
  const hoverOf = (
    lineText: string,
    expr: string,
    name = requireFixture(
      expr.split(".").pop(),
      'signature-highlight.test.ts:104: expected expr.split(".").pop()',
    ),
  ) => svc.hover("main", expr, pos(MAIN, lineText, name))?.text ?? null;

  test("a chain's parts keep subscripts as steps", () => {
    expect(chainParts("Contacts.all[0].name")).toEqual(["Contacts", "all", "[]", "name"]);
    // A string-literal key is kept, for a record's field (T9).
    expect(chainParts('m["a.b"].x')).toEqual(["m", '[]"a.b"', "x"]);
    expect(chainParts("m[key].x")).toEqual(["m", "[]", "x"]);
    expect(chainParts("a..b")).toBeNull();
    expect(completionChain("Contacts.all[0]")).toEqual(["Contacts", "all", "[]"]);
    expect(completionChain('m["a.b"][1]')).toEqual(["m", "[]", "[]"]);
  });

  test("a declared result types a chain, through a subscript", () => {
    expect(hoverOf("Contacts.all[0].name", "Contacts.all")).toBe(
      "static Contacts.all as List(of Contact)",
    );
    // `name` declares its result.
    expect(hoverOf("System.print(Contacts.all[0].name)", "Contacts.all[0].name")).toBe(
      "Contact.name as String",
    );
    expect(hoverOf("var first = Contacts.all[0]", "first")).toBe("(variable) first as Contact");
  });

  test("a method's declared result types it", () => {
    expect(hoverOf("var made = Contacts.make", "made")).toBe("(variable) made as Contact");
    const named = svc.resolve("contacts", "Contacts.named", pos(CONTACTS, "static named", "named"));
    expect(named?.type).toEqual({ kind: "class", name: "Contact" });
  });

  test("loop variables and block parameters take their sequence's element", () => {
    expect(hoverOf("for (c in Contacts.all)", "c")).toBe("(variable) c as Contact");
    expect(hoverOf("for (i in 0...3)", "i")).toBe("(variable) i as Num");
    expect(hoverOf("{|c| c.call()", "c")).toBe("(parameter) c as Contact");
    expect(hoverOf("(0...4).map {|n|", "n")).toBe("(parameter) n as Num");
    expect(hoverOf('var names = ["Ada"', "names")).toBe("(variable) names as List(of String)");
    expect(hoverOf("var counts = {", "counts")).toBe(
      "(variable) counts as Map(of String, Contact)",
    );
  });

  test("descriptor returns type a chain: Timers.every → Timer", () => {
    expect(hoverOf("var timer = Timers.every", "timer")).toBe("(variable) timer as Timer");
    expect(hoverOf("var text = Files.readText", "text")).toBe("(variable) text as String");
  });

  test("completion walks a subscript to the element's members", () => {
    const line = pos(MAIN, "System.print(Contacts.all[0].name)", "name").line;
    const members = completionMembersAt(
      svc.completionScope("main"),
      ["Contacts", "all", "[]"],
      line,
    );
    expect(members?.map((m) => m.name)).toEqual<unknown>(
      expect.arrayContaining(["name", "phone", "call"]),
    );
  });
});

describe("signature help", () => {
  let svc: WrenLanguageService;
  let src: string;
  const units: SourceUnit[] = [];
  beforeAll(() => {
    src = `${CONTACTS}
var c = Contact.new("Ada", "555")
c.call(3)
Timers.every(1000) { System.print("tick") }
Dialog.openFile({"title": "Open"})
var list = [1, 2]
list.insert(0, [3, 4])
Contacts.add("x", )
if (c.name == "Ada") System.print("hi")
System.print(c.call())
`;
    units.push({ id: "main", source: src });
    svc = createWrenLanguageService({ library: () => library, provider: provider(() => units) });
  });
  const help = (lineText: string, after: string, extra = 0) =>
    svc.signatureHelp("main", pos(src, lineText, after, after.length + extra));

  test("a user constructor: its parameters from the source, the one being typed marked", () => {
    expect(shown(help('var c = Contact.new("Ada", "555")', "("))).toBe(
      "Contact.new([name], phone) as Contact",
    );
    expect(shown(help('var c = Contact.new("Ada", "555")', ", "))).toBe(
      "Contact.new(name, [phone]) as Contact",
    );
  });

  test("an overload by arity: every one listed, the one the arguments match active", () => {
    const h = help("c.call(3)", "(");
    expect(h?.signatures.map((s) => s.label)).toEqual([
      "Contact.call() as Null",
      "Contact.call(times) as Null",
    ]);
    expect(shown(h)).toBe("Contact.call([times]) as Null");
    // Nothing written yet in an empty call: the no-argument one.
    const empty = svc.signatureHelp("main", pos(src, "System.print(c.call())", "()", 1));
    expect(empty?.active).toBe(0);
  });

  test("a stdlib method: typed parameters and the descriptor's documentation", () => {
    const every = help('Timers.every(1000) { System.print("tick") }', "(");
    expect(shown(every)).toBe("Timers.every([ms as Num], fn as Fn()) as Timer");
    expect(every?.signatures[every.active]?.documentation).toContain("every ms milliseconds");
    const open = help('Dialog.openFile({"title": "Open"})', "(");
    expect(open?.signatures.length).toBeGreaterThan(0);
    expect(shown(open)).toMatch(/^Dialog\.openFile\(\[opts/);
  });

  test("a core method; an argument that is itself a list", () => {
    expect(shown(help("list.insert(0, [3, 4])", "[3, "))).toBe(
      "List.insert(index as Num, [item as Num]) as Num",
    );
  });

  test("an empty argument after a comma; not a call; after the call", () => {
    expect(shown(help('Contacts.add("x", )', ", "))).toBe("Contacts.add(name, [phone]) as Contact");
    expect(help('if (c.name == "Ada")', "(")).toBeNull();
    expect(help("c.call(3)", "c.call(3)")).toBeNull();
  });
});

describe("document highlight", () => {
  let svc: WrenLanguageService;
  beforeAll(() => {
    const units = [
      { id: "contacts", source: CONTACTS },
      { id: "main", source: MAIN },
    ];
    svc = createWrenLanguageService({ library: () => library, provider: provider(() => units) });
  });
  const marks = (unit: string, source: string, lineText: string, name: string, nth = 0) =>
    svc
      .documentHighlights(unit, pos(source, lineText, name, 0, nth))
      .map((h) => `${String(h.line)}:${String(h.col)}${h.kind === "read" ? "" : `:${h.kind}`}`);

  test("a local: its declaration, its writes and its reads", () => {
    expect(marks("main", MAIN, "var count = 1", "count")).toEqual([
      "14:5:declaration",
      "15:1:write",
      "15:9",
      "16:14",
    ]);
  });

  test("a field: every use in its class, the first assignment marked", () => {
    const got = marks("contacts", CONTACTS, "    _name = name", "_name");
    expect(got[0]).toBe("3:5:declaration");
    expect(got).toEqual(["3:5:declaration", "6:20"]);
  });

  test("a method: its declaration and its calls in this file only", () => {
    // `c` in the block is a Contact, so its call() is this one too.
    expect(marks("main", MAIN, "first.call(2)", "call")).toEqual(["9:26", "13:7"]);
    expect(marks("contacts", CONTACTS, "static add", "add")).toEqual(["19:10:declaration"]);
  });

  test("no symbol, no marks", () => {
    expect(svc.documentHighlights("main", { line: 9999, col: 1 })).toEqual([]);
  });

  test("cheap on every caret move: one unit indexed, no other", () => {
    const lines = (n: number) =>
      Array.from(
        { length: 240 },
        (_, i) =>
          `  m${String(i)}_${String(n)}() {\n    var x = ${String(i)}\n    return x + m${String((i + 1) % 240)}_${String(n)}()\n  }`,
      ).join("\n");
    let units = Array.from({ length: 20 }, (_, n) => ({
      id: `u${String(n)}`,
      source: `class C${String(n)} {\n${lines(n)}\n}\n`,
    }));
    const big = createWrenLanguageService({
      library: () => library,
      provider: provider(() => units),
    });
    const at = { line: 3, col: 9 };
    let started = performance.now();
    const cold = big.documentHighlights("u3", at);
    const coldMs = performance.now() - started;
    expect(cold.map((h) => h.kind)).toEqual(["declaration", "read"]);
    const before = big.indexStats.reindexed;
    expect(before).toBe(1);
    started = performance.now();
    for (let i = 0; i < 20; i++) big.documentHighlights("u3", { line: 3 + i * 4, col: 9 });
    const warmMs = (performance.now() - started) / 20;
    expect(big.indexStats.reindexed).toBe(before);
    // A keystroke in a body: that unit alone is indexed again.
    units = units.map((u) =>
      u.id === "u3" ? { ...u, source: u.source.replace("x = 0", "x = 10") } : u,
    );
    started = performance.now();
    big.documentHighlights("u3", at);
    const editMs = performance.now() - started;
    expect(big.indexStats.reindexed).toBe(before + 1);
    console.log(
      `[perf] highlight 20×240: cold ${coldMs.toFixed(1)} ms, warm ${warmMs.toFixed(2)} ms, after an edit ${editMs.toFixed(1)} ms`,
    );
    if (!process.env.CI) {
      expect(warmMs).toBeLessThan(10);
      expect(editMs).toBeLessThan(60);
    }
  });
});

describe("Find All References and Rename from a generated declaration", () => {
  test("a declaration's member line names the member; the class line the class", () => {
    const units = [
      { id: "contacts", source: CONTACTS },
      { id: "main", source: MAIN },
    ];
    const svc = createWrenLanguageService({
      library: () => library,
      provider: provider(() => units),
    });
    const decl = requireFixture(
      svc.declaration("Timers"),
      'signature-highlight.test.ts:316: expected svc.declaration("Timers")',
    );
    const every = {
      line: requireFixture(
        decl.lineOf("every", true),
        'signature-highlight.test.ts:317: expected decl.lineOf("every", true)',
      ),
      col: 3,
    };
    const refs = svc.references(decl.unit, every);
    expect(refs?.symbol.name).toBe("every");
    expect(refs?.references.map((r) => `${r.unit}:${String(r.line)}`)).toEqual(["main:11"]);
    const classLine = decl.source.split("\n").findIndex((l) => l.startsWith("class ")) + 1;
    expect(svc.symbolAt(decl.unit, { line: classLine, col: 7 })?.name).toBe("Timers");
    // The library's: F2 says why not.
    const rename = svc.prepareRename(decl.unit, every);
    expect("error" in rename && rename.error).toMatch(/can't be renamed/);
    expect(svc.prepareRename(decl.unit, { line: 1, col: 1 })).toHaveProperty("error");
  });
});

test("signature help inside an unclosed call at the end of the text", () => {
  const svc = createWrenLanguageService({
    library: () => library,
    provider: { units: () => [{ id: "u", source: "System.print(" }] },
  });
  expect(svc.signatureHelp("u", { line: 1, col: 14 })?.signatures.length).toBeGreaterThan(0);
});

test("signature help finds a subscript's index argument", () => {
  const source = `var items = ["milk"]
items[0]
`;
  const svc = createWrenLanguageService({
    library: () => library,
    provider: provider(() => [{ id: "main", source }]),
  });
  const help = svc.signatureHelp("main", pos(source, "items[0]", "[", 1));
  expect(help).not.toBeNull();
  expect(
    requireFixture(help, "signature-highlight.test.ts:348: expected help").activeParameter,
  ).toBe(0);
  expect(
    requireFixture(help, "signature-highlight.test.ts:349: expected help").signatures[
      requireFixture(help, "signature-highlight.test.ts:349: expected help").active
    ].label,
  ).toContain("[");
  expect(
    requireFixture(help, "signature-highlight.test.ts:350: expected help").signatures[
      requireFixture(help, "signature-highlight.test.ts:350: expected help").active
    ].parameters,
  ).toHaveLength(1);
});

describe("signature help on a subscript", () => {
  const source = `var items = ["milk", "eggs"]
var other = [1]
items[0]
System.print(items[other[0]])
System.print([1, 2])
if (items.count > 0) [3]
var note = items["a b"]
// items[0
items[`;
  const svc = () =>
    createWrenLanguageService({
      library: () => library,
      provider: provider(() => [{ id: "main", source }]),
    });
  const at = (lineText: string, after: string, extra = 0) =>
    svc().signatureHelp("main", pos(source, lineText, after, after.length + extra));

  test("after the bracket and after the index, the index is the active parameter", () => {
    expect(shown(at("items[0]", "items["))).toBe("List.[[index as Num]] as String");
    expect(shown(at("items[0]", "items[0"))).toBe("List.[[index as Num]] as String");
  });

  test("an unfinished subscript at the end of the text", () => {
    const help = svc().signatureHelp("main", { line: 9, col: 7 });
    expect(help?.signatures[help.active]?.label).toBe("List.[index as Num] as String");
  });

  test("nested: the innermost subscript, and the call around them", () => {
    expect(shown(at("System.print(items[other[0]])", "other["))).toBe(
      "List.[[index as Num]] as Num",
    );
    expect(shown(at("System.print(items[other[0]])", "items["))).toBe(
      "List.[[index as Num]] as String",
    );
    expect(shown(at("System.print(items[other[0]])", "System.print("))).toMatch(
      /^System\.print\(\[/,
    );
  });

  test("a list literal is not a subscript: in a call, or after a condition", () => {
    expect(shown(at("System.print([1, 2])", "[1, "))).toMatch(/^System\.print\(\[/);
    expect(at("if (items.count > 0) [3]", "[")).toBeNull();
  });

  test("none inside a string or a comment", () => {
    expect(at('var note = items["a b"]', '"a ')).toBeNull();
    expect(at("// items[0", "// items[0")).toBeNull();
  });
});

test("an untyped subscript inside a call is that call's argument", () => {
  const source = `class A {
  static f(x, y) { x }
}
var row = Fn.new { 1 }.call()
A.f(row[0], 2)
A.f(1, row[
`;
  const svc = createWrenLanguageService({
    library: () => library,
    provider: provider(() => [{ id: "main", source }]),
  });
  const at = (lineText: string, after: string) =>
    shown(svc.signatureHelp("main", pos(source, lineText, after, after.length)));
  expect(at("A.f(row[0], 2)", "A.f(row[")).toBe("A.f([x], y)");
  expect(at("A.f(row[0], 2)", "A.f(row[0")).toBe("A.f([x], y)");
  expect(at("A.f(1, row[", "A.f(1, row[")).toBe("A.f(x, [y])");
});

describe("a generated subscript: TestWindow's form[name]", () => {
  const source = `import "system/testing" for TestRun
var form = TestRun.start()
form["entry"].visible
`;
  const svc = () =>
    createWrenLanguageService({
      library: () => library,
      provider: provider(() => [{ id: "main", source }]),
    });

  test("completion through form[name] offers the widget's members", () => {
    const names = completionMembersAt(svc().completionScope("main"), ["form", "[]"], 3)?.map(
      (m) => m.name,
    );
    expect(names).toEqual<unknown>(expect.arrayContaining(["visible", "enabled"]));
  });

  test("the form's own members have no named lookup alias", () => {
    const names = completionMembersAt(svc().completionScope("main"), ["form"], 3)?.map(
      (m) => m.name,
    );
    expect(names).toBeDefined();
    expect(names).not.toContain("lookup");
    expect(names).not.toContain("control");
  });

  test("hover on form[name] shows the subscript's head", () => {
    const text = svc().hover("main", 'form["entry"]', { line: 3, col: 5 })?.text ?? "";
    expect(text).toContain("[name as String] as Widget");
  });

  test("signature help after the bracket names TestWindow's subscript", () => {
    const help = svc().signatureHelp("main", { line: 3, col: 6 });
    expect(help).not.toBeNull();
    const sig = requireFixture(help, "signature-highlight.test.ts:458: expected help").signatures[
      requireFixture(help, "signature-highlight.test.ts:458: expected help").active
    ];
    expect(sig.label).toBe("TestWindow.[name as String] as Widget");
    expect(
      requireFixture(help, "signature-highlight.test.ts:460: expected help").activeParameter,
    ).toBe(0);
    const p = sig.parameters[0];
    expect(sig.label.slice(p.start, p.end)).toBe("name as String");
  });
});
