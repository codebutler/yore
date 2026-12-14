// Diagnostics (./diagnostics.ts) through the real language service and the
// real library. First the gate that keeps the rules honest — every shipped
// Wren text is clean: the Wrench samples, the Help examples that run, Buzz's
// seed scripts. Then one broken snippet per rule, and what each rule must
// leave alone (a receiver whose class is not certain). Wrench's own seeds
// (controls, handlers) are apps/wrench/problems.test.ts.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { TEST_APP_TABLE } from "../../../test-fixtures/test-app-table.ts";
import { formRunMembers, wrenchLanguageProvider } from "../../../apps/wrench/language-provider.ts";
import type { AppsRegistry } from "../../system/scripting/internal/dictionary-model.ts";
import {
  buzzSeeds,
  helpExamples,
  ROOT,
  wrenchSampleLibraries,
  wrenchSamples,
} from "../corpus.test.ts";
import { compileErrorSpan } from "../diagnostics.ts";
import { closestNames, editDistance } from "./diagnostics.ts";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import { createWrenLanguageService } from "./service.ts";
import type { LangDiagnostic, LanguageProvider } from "./types.ts";

let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    TEST_APP_TABLE as AppsRegistry,
  );
});

function script(
  source: string,
  lib: readonly { id: string; source: string }[] = [],
  wrench = false,
): readonly LangDiagnostic[] {
  return createWrenLanguageService({
    library: () => library,
    provider: {
      units: () => [{ id: "s", source }, ...lib],
      // Wrench's Help snippets are form code: a form class has what every
      // form's run class adds.
      ...(wrench
        ? {
            classMembers: (name: string) =>
              new RegExp(`class ${name} is Window\\b`).test(source) ? formRunMembers() : [],
          }
        : {}),
    },
  }).diagnostics("s");
}
const brief = (list: readonly LangDiagnostic[]) =>
  list.map((d) => `${String(d.line)}:${String(d.col)}-${String(d.endCol)} ${d.code} ${d.message}`);

// ── The gate: every shipped text is clean ─────────────────────────────────

const examples = helpExamples;

/** Examples that show a mistake on purpose, and what is reported there. */
const MEANT: Readonly<Record<string, readonly string[]>> = {
  "docs/wren/guide/errors.md:66": ["2:7-16 unknown-member Num has no member named badMethod."],
  "docs/wren/core/fiber.md:184": ["2:7-16 unknown-member Num has no member named badMethod."],
  "docs/wren/core/fiber.md:287": ["2:7-16 unknown-member Num has no member named badMethod."],
  "docs/wren/guide/values.md:102": ["2:7-13 unused-variable unused is never used."],
  // Ensure's argument check, shown failing: the checker sees it first (T8).
  "docs/wren/guide/errors.md:103": [
    "3:40-42 type-mismatch A Num does not fit readText's path, which is a String.",
  ],
};

describe("the shipped texts are clean", () => {
  test("every Wrench sample, every unit", async () => {
    const files = wrenchSamples();
    expect(files.length).toBeGreaterThan(10);
    const found: string[] = [];
    let units = 0;
    for (const { file, project } of files) {
      // With the libraries it imports, as Wrench resolves them.
      const libraries = await wrenchSampleLibraries(file, project);
      const svc = createWrenLanguageService({
        library: () => library,
        provider: wrenchLanguageProvider(
          () => project,
          () => libraries,
        ),
      });
      for (const [unit, list] of svc.problems()) {
        units++;
        for (const d of list) found.push(`${file} ${unit} ${String(brief([d])[0])}`);
      }
    }
    expect(units).toBeGreaterThanOrEqual(files.length);
    expect(found).toEqual([]);
  });

  test("every Help example that runs; the ones that fail on purpose are caught", () => {
    const all = examples();
    expect(all.length).toBeGreaterThan(400);
    const found: Record<string, string[]> = {};
    for (const ex of all.filter((e) => !e.error)) {
      // A Wrench snippet is form code: Wrench's classes are in scope, and the
      // controls it names are on a form the snippet does not show.
      const wrench = ex.name.startsWith("apps/wrench/");
      const list = brief(
        script(ex.source, [], wrench).filter((d) => !(wrench && d.code === "unknown-name")),
      );
      if (list.length) found[ex.name] = list;
    }
    expect(found).toEqual(MEANT as Record<string, string[]>);
  }, 15_000);

  test("Help's failing examples: the ones a rule can see, it reports", () => {
    const caught = examples()
      .filter((e) => e.error)
      .flatMap((e) => script(e.source).map((d) => `${e.name} ${d.code}`))
      .sort();
    expect(caught).toEqual([
      "docs/wren/guide/errors.md:36 unknown-member",
      "docs/wren/guide/method-calls.md:42 wrong-arity",
      "docs/wren/guide/method-calls.md:61 wrong-arity",
      "docs/wren/guide/modules.md:20 missing-import",
      "docs/wren/guide/modules.md:54 missing-import",
      "docs/wren/guide/variables.md:23 unused-variable",
      "docs/wren/guide/variables.md:33 unused-variable",
    ]);
  });

  test("Buzz's seed scripts", () => {
    // A seed imports Buzz's module (its Chat, not net/chat's).
    for (const { name, source } of buzzSeeds())
      expect([name, brief(script(source))]).toEqual([name, []]);
  });
});

// ── One snippet per rule ──────────────────────────────────────────────────

describe("unknown member", () => {
  test("on a class, a constructed value and a descriptor's return, with did you mean", () => {
    const src = `import "system/dialog" for Dialog
import "std/time" for Date
class Bill {
  construct new() {}
  total { 0 }
}
var b = Bill.new()
System.print(b.totl)
Dialog.aler("Open")
var d = Date.now()
System.print(d.yeer)
System.print("abc".lenght)
`;
    expect(brief(script(src))).toEqual([
      "8:16-20 unknown-member Bill has no member named totl. Did you mean total?",
      "9:8-12 unknown-member class Dialog has no member named aler. Did you mean alert?",
      "11:16-20 unknown-member Date has no member named yeer. Did you mean year?",
      "12:20-26 unknown-member String has no member named lenght.",
    ]);
    expect(script(src)[0].suggestions).toEqual([{ text: "total" }]);
  });

  test("a class object has no instance members, and a class without a constructor no new", () => {
    expect(brief(script("class A {\n  foo() {}\n}\nA.foo()\nA.new()\n"))).toEqual([
      "4:3-6 unknown-member class A has no member named foo.",
      "5:3-6 unknown-member class A has no member named new.",
    ]);
  });

  test("never on a receiver whose class is not certain", () => {
    const src = `class Shape {
  construct new() {}
  describe() { area }
}
class Square is Shape {
  construct new() {}
  area { 4 }
}
var x = Square.new()
x = 3
x.nothing
var list = [Square.new(), 2]
list[0].nothing
class Box {
  construct new() {
    _v = Square.new()
  }
  swap() { _v = 1 }
  peek() { _v.nothing }
}
var f = Fn.new {|a| a.nothing }
var s = Shape.new()
s.area
(1 + 2).nothing
[1, 2].map {|n| n.nothing }
`;
    expect(brief(script(src))).toEqual([]);
  });

  test("the iterator protocol, attributes and interpolation are not members", () => {
    const src = `#!doc(summary = "one", since = 2)
class A {
  #test(skip = true)
  construct new() {}
}
var r = 1..3
var i = r.iterate(null)
System.print(r.iteratorValue(i))
System.print("%(A.new())")
`;
    expect(brief(script(src))).toEqual([]);
  });
});

describe("wrong number of arguments", () => {
  test("a library method, a user method, a property called, a method read", () => {
    const src = `import "std/timers" for Timers
class Counter {
  construct new() {}
  add(n) { n }
  count { 0 }
}
var c = Counter.new()
c.add(1, 2)
c.count()
Timers.every(1000)
var list = [1]
list.clear
"abc".count()
`;
    expect(brief(script(src))).toEqual([
      "8:3-6 wrong-arity Counter.add takes 1 argument, not 2.",
      "9:3-8 wrong-arity Counter.count is a property: read it without parentheses.",
      "10:8-13 wrong-arity Timers.every takes 2 arguments, not 1.",
      "12:6-11 wrong-arity List.clear is a method: call it with clear().",
      "13:7-12 wrong-arity String.count is a property: read it without parentheses.",
    ]);
  });

  test("a trailing block is an argument; variadic and app verbs are not counted", () => {
    const src = `var f = Fn.new {|a, b, c| a }
f.call(1, 2, 3)
[1, 2].each {|n| System.print(n) }
import "apps" for Calc
Calc.press({"key": "7"})
`;
    expect(brief(script(src))).toEqual([]);
  });

  test("a bare call of a member of this, and a read-only property", () => {
    const src = `class P {
  construct new() {}
  x { 1 }
  go(a) { go(1, 2) }
}
P.new().x = 2
`;
    expect(brief(script(src))).toEqual([
      "4:11-13 wrong-arity P.go takes 1 argument, not 2.",
      "6:9-10 wrong-arity P.x is read-only.",
    ]);
  });
});

describe("unknown name inside a class", () => {
  test("a bare send nothing answers, with a local or member as did you mean", () => {
    const src = `class Tally {
  construct new() {}
  total { 0 }
  show() {
    var count = 1
    System.print(totl + coutn)
  }
}
`;
    expect(brief(script(src))).toEqual([
      "5:9-14 unused-variable count is never used.",
      "6:18-22 unknown-name Tally has no member named totl; this line fails when it runs. Did you mean total?",
      "6:25-30 unknown-name Tally has no member named coutn; this line fails when it runs. Did you mean count?",
    ]);
  });

  test("never a name a subclass declares, or one the member declares anywhere", () => {
    const src = `class Base {
  construct new() {}
  describe() { name }
  run() {
    System.print(later)
    var later = 2
    later = 3
  }
}
class Named is Base {
  construct new() {}
  name { "x" }
}
`;
    expect(brief(script(src)).filter((d) => d.includes("unknown-name"))).toEqual([]);
  });
});

describe("unused variables", () => {
  test("a block's var; not a module variable, a parameter or a loop variable", () => {
    const src = `var top = 1
class A {
  construct new() {}
  go(unusedParam) {
    var spare = 2
    var used = 3
    for (i in 1..2) System.print(used)
    [1].each {|n| }
  }
}
`;
    expect(brief(script(src))).toEqual(["5:9-14 unused-variable spare is never used."]);
  });
});

describe("imports", () => {
  test("a module that does not exist, a name it lacks; did you mean", () => {
    const src = `import "randon" for Random
import "random" for Random, Shufle as S
import "meta" for Meta
`;
    expect(brief(script(src))).toEqual([
      '1:8-16 missing-import There is no module "randon"; code in the same program needs no import. Did you mean "random"?',
      '2:29-35 missing-import Module "random" has no Shufle; it defines Random.',
    ]);
  });
  test("another project (a .wrench library) is not a module the VM links", () => {
    const src = `import "/Home/Lib/Contacts.wrench" for Contacts
import "Util.wrench" for Names
`;
    expect(brief(script(src))).toEqual([]);
  });
});

describe("a runtime-added member hides the class's own", () => {
  test("a provider's classMembers named like a user member", () => {
    const provider: LanguageProvider = {
      units: () => [
        {
          id: "f",
          source: `class Window1 {\n  construct new() {}\n  button1 { 1 }\n  other { button1 }\n}\n`,
        },
      ],
      classMembers: (name) =>
        name === "Window1"
          ? [
              {
                name: "button1",
                kind: "getter",
                isStatic: false,
                display: "button1",
                returns: { kind: "class", name: "Button" },
                definition: { kind: "provider", ref: "control:f:c1" },
              },
            ]
          : [],
    };
    const svc = createWrenLanguageService({ library: () => library, provider });
    expect(brief(svc.diagnostics("f"))).toEqual([
      "3:3-10 hidden-member button1 is a Button on Window1; this member is hidden by it and never runs.",
    ]);
  });
});

describe("helpers", () => {
  test("did you mean: case first, then edit distance with transpositions", () => {
    expect(editDistance("txet", "text")).toBe(1);
    expect(closestNames("txet", ["text", "next", "tag"])).toEqual(["text"]);
    expect(closestNames("Text", ["text", "tex"])).toEqual(["text"]);
    expect(closestNames("tex", ["text", "hex", "is"])).toEqual(["hex", "text"]);
    expect(closestNames("zzzzzz", ["text"])).toEqual([]);
  });

  test("a compile error's span, from Wren's message", () => {
    const src = "var a = 1\nvar b = a +* 2\nif (x) {\n";
    expect(compileErrorSpan(src, 2, "Error at '*': Expected expression.")).toEqual({
      col: 12,
      endCol: 13,
    });
    expect(compileErrorSpan("var x = foo\n", 1, "Error at 'x': Oops.")).toEqual({
      col: 5,
      endCol: 6,
    });
    expect(compileErrorSpan(src, 3, "Error at end of file: Expect '}'.")).toBeNull();
  });
});

// ── Cheap per keystroke ───────────────────────────────────────────────────

describe("performance", () => {
  test("one unit per keystroke; every unit when typing pauses", () => {
    // The re-index counts hold at any size; 240 methods a unit is for the
    // timings, which are asserted only off CI. On CI the program is smaller
    // so the checks cost what they test (the full size took 5.6 s on a
    // contended runner, #1098).
    const methods = process.env.CI ? 40 : 240;
    const body = (n: number) =>
      Array.from(
        { length: methods },
        (_, i) =>
          `  m${String(i)}_${String(n)}() {\n    var x = ${String(i)}\n    return x + m${String((i + 1) % methods)}_${String(n)}() + C${String((n + 1) % 20)}.make().m0_${String((n + 1) % 20)}()\n  }`,
      ).join("\n");
    let units = Array.from({ length: 20 }, (_, n) => ({
      id: `u${String(n)}`,
      source: `class C${String(n)} {\n  construct new() {}\n  static make() { C${String(n)}.new() }\n${body(n)}\n}\n`,
    }));
    const svc = createWrenLanguageService({
      library: () => library,
      provider: { units: () => units },
    });
    let started = performance.now();
    expect(svc.diagnostics("u3")).toEqual([]);
    const coldMs = performance.now() - started;
    expect(svc.indexStats.reindexed).toBe(1);
    // A keystroke in a method body: that unit alone is read again.
    units = units.map((u) =>
      u.id === "u3" ? { ...u, source: u.source.replace("x = 0", "x = 10") } : u,
    );
    started = performance.now();
    expect(svc.diagnostics("u3")).toEqual([]);
    const editMs = performance.now() - started;
    expect(svc.indexStats.reindexed).toBe(2);
    started = performance.now();
    const all = svc.problems();
    const projectMs = performance.now() - started;
    expect([...all.values()].every((l) => l.length === 0)).toBe(true);
    console.log(
      `[perf] diagnostics 20×${String(methods)}: first unit ${coldMs.toFixed(1)} ms, after a keystroke ${editMs.toFixed(1)} ms, whole program ${projectMs.toFixed(0)} ms`,
    );
    // Timing is asserted only off CI (a shared runner's clock is not ours).
    if (!process.env.CI) {
      expect(editMs).toBeLessThan(120);
      expect(projectMs).toBeLessThan(3000);
    }
  });
});

test("a block on the next line is a statement, not a call's block argument", () => {
  const source = `for (i in 0...2) System.print(i)
{
  System.print("block")
}
`;
  const svc = createWrenLanguageService({
    library: () => library,
    provider: { units: () => [{ id: "u", source }] },
  });
  expect(svc.diagnostics("u")).toEqual([]);
});

test("a list's items(source) {…} takes a bare List as well as a Signal, Computed or Fn", () => {
  const source = `import "gui/lists" for Repeater, ListView, Select, DataTable
import "gui/toolkit" for Text
import "std/signal" for Signal
var names = ["Ada", "Grace"]
var held = Signal.new(names)
Repeater.new().items(["x", "y"]) {|n| Text.new(n) }
Repeater.new().items(held) {|n| Text.new(n) }
ListView.new().items(names) {|n| Text.new(n) }
ListView.new().items(names)
Select.new().items(["a", "b"]) {|n| Text.new(n) }
DataTable.new().items(names) {|n, i| {"cells": [n]} }
`;
  const svc = createWrenLanguageService({
    typing: () => "strict",
    library: () => library,
    provider: { units: () => [{ id: "u", source }] },
  });
  expect(brief(svc.diagnostics("u"))).toEqual([]);
  // The item type still comes from the bare List: the block's n is a String.
  const line = source.split("\n")[5] ?? "";
  expect(svc.hover("u", "n", { line: 6, col: line.indexOf("|n|") + 2 })?.text).toContain("String");
});
