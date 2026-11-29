import { required as requireFixture } from "../../std/testing/required.ts";
// The symbol index, app-agnostic: Find All References and Rename Symbol over
// a plain multi-file program (Scribe's shape) and a scripted object (Slide's).
// The Wrench matrix — controls, handlers, forms and modules — is
// apps/wrench/references.test.ts.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import { createWrenLanguageService } from "./service.ts";
import type { LanguageProvider, RenamePlan, SourceUnit } from "./types.ts";

const ROOT = join(import.meta.dir, "../../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary((path) => Bun.file(join(ROOT, path)).text(), {});
});

const MAIN = `class Greeter {
  construct new(name) { _name = name }
  greet() { System.print("Hello, %(_name)") }
  name { _name }
  name=(value) { _name = value }
  shout() { greet() }
}

class Loud is Greeter {
  construct new(name) { super(name) }
  greet() { System.print("HELLO, %(name)") }
}

var g = Greeter.new("Ada")
g.greet()
g.name = "Grace"
var count = 3
System.print("%(count) greetings, %(g.name)")
var people = [Loud.new("Linus")]
people[0].greet()
for (i in 0...count) {
  var count = i
  System.print(count)
}
`;

const OTHER = `class Helper {
  static wave(greeter) { greeter.greet() }
  static make() { Greeter.new("Helper") }
}
`;

function provider(units: () => SourceUnit[]): LanguageProvider {
  return { units };
}

function pos(source: string, lineText: string, name: string, nth = 0) {
  const lines = source.split("\n");
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    const at = lines[i].indexOf(lineText);
    if (at < 0) continue;
    if (seen++ < nth) continue;
    return { line: i + 1, col: at + lineText.indexOf(name) + 1 };
  }
  throw new Error(`no line "${lineText}"`);
}

function applied(plan: RenamePlan, unit: string): string {
  if (!plan.ok) throw new Error(plan.error);
  return plan.units.find((u) => u.unit === unit)?.after ?? "";
}

describe("a multi-file program (Scribe's shape)", () => {
  let units: SourceUnit[];
  const svc = () =>
    createWrenLanguageService({ library: () => library, provider: provider(() => units) });
  beforeAll(() => {
    units = [
      { id: "main", source: MAIN, label: "main.wren" },
      { id: "other", source: OTHER, label: "other.wren" },
    ];
  });

  test("a method: declaration, override, implicit this, typed and untyped sends", () => {
    const refs = requireFixture(
      svc().references("main", pos(MAIN, '  greet() { System.print("Hello', "greet")),
      'symbols.test.ts:83: expected svc().references("main", pos(MAIN, \' greet() { System.print("Hello\', "greet"))',
    );
    expect(refs.symbol).toMatchObject({ key: "member:Greeter:i:greet", kind: "method" });
    const where = refs.references.map(
      (r) => `${r.unit}:${String(r.line)}${r.declaration ? "*" : ""}`,
    );
    // Greeter's declaration, shout's bare call, Loud's override, g.greet(),
    // people[0].greet() (typed: `people` is a List of Loud) and Helper's
    // untyped parameter (no other class answers greet).
    expect(where).toEqual(["main:3*", "main:6", "main:11*", "main:15", "main:20", "other:2"]);
    expect(refs.references.filter((r) => r.possible).map((r) => r.line)).toEqual([2]);
    // The override finds the same symbol.
    expect(svc().symbolAt("main", pos(MAIN, '  greet() { System.print("HELLO', "greet"))?.key).toBe(
      "member:Greeter:i:greet",
    );
  });

  test("renaming a method follows the class across files", () => {
    const plan = svc().rename("main", pos(MAIN, "g.greet()", "greet"), "welcome");
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.label).toBe("Rename greet → welcome");
    expect(plan.units.map((u) => [u.unit, u.edits.length])).toEqual([
      ["main", 5],
      ["other", 1],
    ]);
    expect(applied(plan, "other")).toContain("greeter.welcome()");
    expect(applied(plan, "main")).toContain("shout() { welcome() }");
  });

  test("a getter/setter pair is one property", () => {
    const refs = requireFixture(
      svc().references("main", pos(MAIN, 'g.name = "Grace"', "name")),
      'symbols.test.ts:111: expected svc().references("main", pos(MAIN, \'g.name = "Grace"\', "name"))',
    );
    expect(refs.symbol.key).toBe("member:Greeter:i:name");
    expect(refs.references.map((r) => r.line)).toEqual([4, 5, 11, 16, 18]);
    const plan = svc().rename("main", pos(MAIN, "  name { _name }", "name"), "title");
    expect(applied(plan, "main")).toContain("title=(value) { _name = value }");
    expect(applied(plan, "main")).toContain('g.title = "Grace"');
    expect(applied(plan, "main")).toContain("%(g.title)");
  });

  test("a module variable, inside interpolation too, and a shadowing local", () => {
    const refs = requireFixture(
      svc().references("main", pos(MAIN, "var count = 3", "count")),
      'symbols.test.ts:121: expected svc().references("main", pos(MAIN, "var count = 3", "count"))',
    );
    expect(refs.symbol.kind).toBe("variable");
    // The loop's own `var count` is another variable.
    expect(refs.references.map((r) => r.line)).toEqual([17, 18, 21]);
    const inner = requireFixture(
      svc().references("main", pos(MAIN, "System.print(count)", "count")),
      'symbols.test.ts:125: expected svc().references("main", pos(MAIN, "System.print(count)", "count"))',
    );
    expect(inner.references.map((r) => r.line)).toEqual([22, 23]);
    const plan = svc().rename("main", pos(MAIN, "var count = 3", "count"), "times");
    expect(applied(plan, "main")).toContain('System.print("%(times) greetings');
    expect(applied(plan, "main")).toContain("for (i in 0...times)");
    expect(applied(plan, "main")).toContain("var count = i");
  });

  test("a field, and a class across files", () => {
    const field = svc().rename("main", pos(MAIN, "name { _name }", "_name"), "_who");
    expect(applied(field, "main").match(/_who/g)?.length).toBe(4);
    expect(svc().rename("main", pos(MAIN, "name { _name }", "_name"), "who")).toMatchObject({
      ok: false,
      error: expect.stringContaining("starts with _") as unknown,
    });
    const cls = svc().rename("main", pos(MAIN, "class Greeter {", "Greeter"), "Host");
    expect(applied(cls, "main")).toContain("class Loud is Host");
    expect(applied(cls, "other")).toContain('Host.new("Helper")');
  });

  test("refusals: the library, keywords, shapes and collisions", () => {
    const s = svc();
    expect(s.prepareRename("main", pos(MAIN, "System.print(count)", "print"))).toEqual<unknown>({
      error: expect.stringContaining("can't be renamed") as unknown,
    });
    expect(s.rename("main", pos(MAIN, "g.greet()", "greet"), "while")).toMatchObject({
      ok: false,
      error: "while is a Wren keyword.",
    });
    expect(s.rename("main", pos(MAIN, "g.greet()", "greet"), "Greet")).toMatchObject({
      ok: false,
    });
    expect(s.rename("main", pos(MAIN, "g.greet()", "greet"), "shout")).toMatchObject({
      ok: false,
      error: "Greeter already has a member named shout.",
    });
    expect(s.rename("main", pos(MAIN, "class Greeter {", "Greeter"), "Helper")).toMatchObject({
      ok: false,
      error: "There is already a class named Helper.",
    });
    expect(s.rename("main", pos(MAIN, "class Greeter {", "Greeter"), "List")).toMatchObject({
      ok: false,
    });
    // The loop's variable may not take a name already in its scope.
    expect(s.rename("main", pos(MAIN, "var count = i", "count"), "i")).toMatchObject({
      ok: false,
      error: expect.stringContaining("already in scope") as unknown,
    });
    expect(s.prepareRename("main", pos(MAIN, "var count = 3", "var"))).toEqual({
      error: "Put the caret on a name to rename it.",
    });
  });

  test("an untyped send stays alone when another class also answers it", () => {
    const shared = `class A {\n  construct new() {}\n  run() { 1 }\n}\nclass B {\n  run() { 2 }\n}\nvar a = A.new()\na.run()\n[a][0].run()\n`;
    const s = createWrenLanguageService({
      library: () => library,
      provider: provider(() => [{ id: "u", source: shared }]),
    });
    const plan = s.rename("u", pos(shared, "a.run()", "run"), "go");
    expect(plan).toMatchObject({ ok: true });
    if (!plan.ok) return;
    expect(plan.units[0].edits.map((e) => e.line)).toEqual([3, 9]);
    expect(plan.leftAlone.map((r) => r.line)).toEqual([10]);
    expect(
      requireFixture(
        s.references("u", pos(shared, "a.run()", "run")),
        'symbols.test.ts:189: expected s.references("u", pos(shared, "a.run()", "run"))',
      ).references.map((r) => r.line),
    ).toEqual([3, 9]);
  });
});

describe("a scripted object (Slide's shape)", () => {
  test("top-level code: locals rename; the receiver's members are the model's", () => {
    const source = 'var n = G["n"] || 0\nn = n + 1\nSlide.answer("%(n)")\n';
    const s = createWrenLanguageService({
      library: () => library,
      provider: {
        units: () => [{ id: "script", source }],
        globals: () => [{ name: "G", type: { kind: "class", name: "Map" }, kind: "variable" }],
      },
    });
    expect(
      requireFixture(
        s.references("script", { line: 2, col: 1 }),
        'symbols.test.ts:205: expected s.references("script", { line: 2, col: 1 })',
      ).references,
    ).toHaveLength(4);
    expect(applied(s.rename("script", { line: 1, col: 5 }, "clicks"), "script")).toBe(
      'var clicks = G["n"] || 0\nclicks = clicks + 1\nSlide.answer("%(clicks)")\n',
    );
    expect(s.prepareRename("script", { line: 1, col: 9 })).toEqual({
      error: "G is provided by the program's runtime, so it can't be renamed.",
    });
  });
});

describe("incremental and cheap", () => {
  test("an edit inside a body re-indexes only its unit", () => {
    const body = (n: number) =>
      `class Big${String(n)} {\n${Array.from({ length: 60 }, (_, i) => `  m${String(i)}(a) {\n    var x = a + ${String(i)}\n    return m${String((i + 1) % 60)}(x)\n  }`).join("\n")}\n}\n`;
    let units = Array.from({ length: 20 }, (_, n) => ({ id: `u${String(n)}`, source: body(n) }));
    const s = createWrenLanguageService({
      library: () => library,
      provider: provider(() => units),
    });
    const t0 = performance.now();
    expect(
      requireFixture(
        s.references("u0", { line: 2, col: 3 }),
        'symbols.test.ts:225: expected s.references("u0", { line: 2, col: 3 })',
      ).references.length,
    ).toBeGreaterThan(1);
    const cold = performance.now() - t0;
    const before = s.indexStats.reindexed;
    // Typing inside a method body of one unit.
    units = units.map((u, i) =>
      i === 7 ? { ...u, source: u.source.replace("var x = a + 3", "var x = a + 33") } : u,
    );
    const t1 = performance.now();
    s.references("u0", { line: 2, col: 3 });
    const warm = performance.now() - t1;
    expect(s.indexStats.reindexed - before).toBe(1);
    // A declaration change re-resolves everything.
    units = units.map((u, i) => (i === 7 ? { ...u, source: u.source + "class Extra {}\n" } : u));
    s.references("u0", { line: 2, col: 3 });
    expect(s.indexStats.reindexed - before).toBe(21);
    console.log(
      `symbol index: ${String(units.length)} units × 240 lines — cold ${cold.toFixed(1)} ms, one-body edit ${warm.toFixed(1)} ms`,
    );
    // Timing is asserted only off CI (a shared runner's clock is not ours).
    if (!process.env.CI) expect(warm).toBeLessThan(cold);
  });
});

describe("a scratch unit (a REPL prompt)", () => {
  const REPL = `class Scratch {}
g.greet()`;
  const svc = () =>
    createWrenLanguageService({
      library: () => library,
      provider: provider(() => [
        { id: "main", source: MAIN, label: "main.wren" },
        { id: "repl", source: REPL, scratch: true },
      ]),
    });

  test("sees the program: its classes complete and its sends resolve", () => {
    const s = svc();
    const scope = s.completionScope("repl");
    expect(scope.symbols.some((sym) => sym.name === "Greeter")).toBe(true);
    expect(s.hover("repl", "Greeter", { line: 2, col: 1 })).not.toBeNull();
  });

  test("the program does not see it", () => {
    const s = svc();
    // Its class is not the program's.
    expect(s.classNamed("Scratch")).toBeNull();
    // References and a rename stay in the program.
    const refs = requireFixture(
      s.references("main", pos(MAIN, "g.greet()", "greet")),
      'symbols.test.ts:272: expected s.references("main", pos(MAIN, "g.greet()", "greet"))',
    );
    expect(refs.references.some((r) => r.unit === "repl")).toBe(false);
    const plan = s.rename("main", pos(MAIN, "g.greet()", "greet"), "welcome");
    expect(plan.ok && plan.units.map((u) => u.unit)).toEqual(["main"]);
    // Problems are the program's files.
    expect([...s.problems().keys()]).toEqual(["main"]);
  });
});
