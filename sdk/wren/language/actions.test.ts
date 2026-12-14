import { required as requireFixture } from "../../std/testing/required.ts";
// Code actions (./actions.ts) through the real language service and the
// real library: one fix per rule, applied, and the problem gone afterwards;
// what a fix must not do (drop a call's effect); and the refactorings —
// Extract Method (with its refusals), Generate Event Handler, Add Import.
// Wrench's own (unreachable handlers) are apps/wrench/problems.test.ts.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { APP_TABLE } from "../../../shell/app-table.ts";
import type { AppsRegistry } from "../../system/scripting/internal/dictionary-model.ts";
import { checkWren } from "../compile-check.ts";
import { ROOT } from "../corpus.test.ts";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import { createWrenLanguageService, type WrenLanguageService } from "./service.ts";
import type { CodeAction, LanguageProvider, Position } from "./types.ts";

let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    APP_TABLE as AppsRegistry,
  );
});

function service(source: string, extra: Partial<LanguageProvider> = {}): WrenLanguageService {
  return createWrenLanguageService({
    library: () => library,
    provider: { units: () => [{ id: "s", source }], ...extra },
  });
}

/** The position of the first `needle` in `source` (1-based), plus `shift`. */
function at(source: string, needle: string, shift = 0): Position {
  const i = source.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = source.slice(0, i + shift);
  const lines = before.split("\n");
  return { line: lines.length, col: lines[lines.length - 1].length + 1 };
}

function actionsAt(source: string, from: Position, to: Position = from, extra = {}) {
  return service(source, extra).codeActions("s", { from, to });
}

function applied(action: CodeAction | undefined): string {
  if (!action?.edit) throw new Error(`no edit: ${String(action?.title)} ${action?.disabled ?? ""}`);
  return action.edit.units[0].after;
}

/** The codes still reported after a fix. */
const codes = (source: string) =>
  service(source)
    .diagnostics("s")
    .map((d) => d.code);

describe("quick fixes, one per rule", () => {
  test("unknown member: change to the suggestion", () => {
    const src = 'System.print("abc".cuont)\n';
    const list = actionsAt(src, at(src, "cuont"));
    expect(list[0].title).toBe("Change to count");
    expect(list[0].preferred).toBe(true);
    expect(applied(list[0])).toBe('System.print("abc".count)\n');
    expect(codes(applied(list[0]))).toEqual([]);
  });

  test("unknown name: change to the member it probably is", () => {
    const src = "class A {\n  construct new() {}\n  total { 1 }\n  show() { totl }\n}\n";
    const fix = actionsAt(src, at(src, "totl"))[0];
    expect(fix.title).toBe("Change to total");
    expect(codes(applied(fix))).toEqual([]);
  });

  test("a property called with (): remove them; a method read without: add them", () => {
    const src = 'var n = "abc".count()\n';
    const strip = actionsAt(src, at(src, "count"))[0];
    expect(strip.title).toBe("Remove the parentheses");
    expect(applied(strip)).toBe('var n = "abc".count\n');
    const src2 = "var l = [3, 1]\nl.clear\n";
    const add = actionsAt(src2, at(src2, "clear"))[0];
    expect(add.title).toBe("Call it: clear()");
    expect(applied(add)).toBe("var l = [3, 1]\nl.clear()\n");
    expect(codes(applied(add))).toEqual([]);
  });

  test("wrong arity: add the missing arguments, named after the parameters", () => {
    const src =
      "class A {\n  construct new() {}\n  area(w, h) { w * h }\n  show() { area(2) }\n}\n";
    const fix = actionsAt(src, at(src, "area(2)"))[0];
    expect(fix.title).toBe("Add missing argument h");
    expect(applied(fix)).toContain("show() { area(2, h) }");
    const src2 = 'var s = "abc".replace()\n';
    const fix2 = actionsAt(src2, at(src2, "replace"))[0];
    expect(fix2.title).toBe("Add missing arguments from, to");
    expect(applied(fix2)).toBe('var s = "abc".replace(from, to)\n');
  });

  test("missing import: change the module, or the name", () => {
    const src = 'import "randm" for Random\n';
    expect(applied(actionsAt(src, at(src, "randm"))[0])).toBe('import "random" for Random\n');
    const src2 = 'import "random" for Randm\n';
    expect(applied(actionsAt(src2, at(src2, "Randm"))[0])).toBe('import "random" for Random\n');
  });

  test("unused variable: a pure one goes with its line; a call stays", () => {
    const src = "class A {\n  construct new() {\n    var n = [1, 2]\n    System.print(1)\n  }\n}\n";
    const fix = actionsAt(src, at(src, "n ="))[0];
    expect(fix.title).toBe("Remove unused variable n");
    expect(applied(fix)).toBe("class A {\n  construct new() {\n    System.print(1)\n  }\n}\n");
    const src2 =
      'import "system/dialog" for Dialog\nclass A {\n  construct new() {\n    var n = Dialog.prompt("x")\n  }\n}\n';
    const list = actionsAt(src2, at(src2, "n ="));
    // Its certain type can be written too (Dialog.prompt gives String or Null).
    expect(list.map((a) => a.title)).toEqual([
      "Remove n, keep its value",
      "Add annotation: as String or Null",
    ]);
    expect(applied(list[0])).toContain('    Dialog.prompt("x")\n');
  });

  test("unused variable: an annotation goes with it, value and all", () => {
    const src =
      "class A {\n  construct new() {\n    var n as List(of Num) = [1, 2]\n    var m as Num or Null\n    System.print(1)\n  }\n}\n";
    expect(applied(actionsAt(src, at(src, "n as"))[0])).toBe(
      "class A {\n  construct new() {\n    var m as Num or Null\n    System.print(1)\n  }\n}\n",
    );
    expect(applied(actionsAt(src, at(src, "m as"))[0])).toBe(
      "class A {\n  construct new() {\n    var n as List(of Num) = [1, 2]\n    System.print(1)\n  }\n}\n",
    );
  });

  test("hidden member: the Rename prompt, at the member", () => {
    const src = "class Book {\n  construct new() {}\n  names() { 1 }\n}\n";
    const list = actionsAt(src, at(src, "names"), at(src, "names"), {
      classMembers: (c: string) =>
        c === "Book"
          ? [
              {
                name: "names",
                kind: "getter" as const,
                isStatic: false,
                display: "names",
                returns: { kind: "class", name: "List" },
                definition: { kind: "provider" as const, ref: "control:f:1" },
              },
            ]
          : [],
    });
    expect(list[0].title).toBe("Rename names…");
    expect(list[0].rename).toEqual({ unit: "s", at: { line: 3, col: 3 } });
  });

  test("the fixable lines are the ones with a fix", () => {
    const src = 'var a = 1\nSystem.print("x".cuont)\nvar b = Dialog.opnFile("t")\n';
    const svc = service(src);
    expect(svc.fixableLines("s", svc.diagnostics("s"))).toEqual([2, 3]);
  });
});

describe("refactorings", () => {
  test("Add Import for a class an optional module defines", () => {
    const src = "// dice\nvar r = Random.new()\n";
    const list = actionsAt(src, at(src, "Random"));
    expect(list.map((a) => a.title)).toEqual(['Add import "random" for Random']);
    expect(applied(list[0])).toBe('import "random" for Random\n// dice\nvar r = Random.new()\n');
    const src2 = 'import "random" for Random\nvar r = Random.new()\n';
    expect(actionsAt(src2, at(src2, "Random.new"))).toEqual([]);
  });

  test("Generate Event Handler: an unwired event is the app's to wire; a wired one gets its method", () => {
    const src =
      "class Book {\n  construct new() {}\n  picked(e) {}\n  show() { names.clear() }\n}\n";
    const extra = {
      handlers: () => [
        { object: "names", event: "Click", method: "picked", sample: "PressSample(of ListView)" },
        { object: "names", event: "DblClick", method: null, sample: null },
        {
          object: "names",
          event: "KeyDown",
          method: "namesKey",
          sample: "KeySample(of ListView)",
        },
        { object: "Form", own: true, event: "Load", method: null, sample: "WindowLoadEvent" },
      ],
      handlerClass: () => "Book",
    };
    const list = actionsAt(src, at(src, "names.clear"), undefined, extra);
    expect(list.map((a) => [a.group, a.title])).toEqual([
      ["Generate Event Handler", "DblClick…"],
      ["Generate Event Handler", "KeyDown: namesKey(e as KeySample(of ListView))"],
    ]);
    // Unwired: a command the app runs (it writes the wiring and the method).
    expect(list[0].command).toEqual({
      id: "language.newHandler",
      args: { unit: "s", object: "names", event: "DblClick" },
    });
    // Wired but not written: the method, taking the event, and its imports.
    expect(applied(list[1])).toBe(
      'import "gui/toolkit" for KeySample\nimport "gui/lists" for ListView\nclass Book {\n  construct new() {}\n  picked(e) {}\n  show() { names.clear() }\n\n  namesKey(e as KeySample(of ListView)) {\n    \n  }\n}\n',
    );
    // On the class's name: the form's own events — after the quick fix for
    // the wired method nobody wrote (reported there).
    const form = actionsAt(src, at(src, "Book"), undefined, extra);
    expect(form.map((a) => a.title)).toEqual([
      "Write namesKey(e as KeySample(of ListView))",
      "Load…",
    ]);
  });

  test("missing-handler: write the wired method; handler-mismatch: retype its parameter", () => {
    const extra = {
      handlers: () => [
        { object: "go", event: "Click", method: "go_", sample: "PressSample(of Button)" },
        { object: "box", event: "KeyDown", method: "typed", sample: "KeySample(of Input)" },
        { object: "two", event: "Click", method: "both", sample: "PressSample(of Button)" },
      ],
      handlerClass: () => "Book",
    };
    const src =
      'import "gui/toolkit" for PressSample\nclass Book {\n  typed(e as PressSample) {}\n  both(a, b) {}\n}\n';
    const found = service(src, extra)
      .diagnostics("s")
      .map((d) => `${String(d.line)}:${String(d.col)} ${d.code} ${d.message}`);
    expect(found).toEqual([
      "2:7 missing-handler go's Click is wired to go_, which Book does not declare.",
      "3:14 handler-mismatch box's KeyDown passes a KeySample, which is not a PressSample.",
      "4:3 handler-mismatch both handles two's Click, which passes one value: a handler takes one parameter.",
    ]);
    const write = requireFixture(
      actionsAt(src, at(src, "Book"), undefined, extra).find((a) =>
        a.title.startsWith("Write go_"),
      ),
      'actions.test.ts:228: expected actionsAt(src, at(src, "Book"), undefined, extra).find((a) => a.title.startsWith("Write go_"), )',
    );
    expect(write.title).toBe("Write go_(e as PressSample(of Button))");
    expect(applied(write)).toContain('import "gui/toolkit" for PressSample, Button\n');
    expect(applied(write)).toContain("  go_(e as PressSample(of Button)) {\n    \n  }\n}\n");
    const retype = actionsAt(src, at(src, "PressSample)"), undefined, extra)[0];
    expect(retype.title).toBe("Change to KeySample(of Input)");
    expect(applied(retype)).toContain("  typed(e as KeySample(of Input)) {}");
  });

  test("Extract Method: statements, what they read becomes parameters, one result returns", async () => {
    const src = `class Bill {
  construct new() {}
  total(items, tax) {
    var sum = 0
    for (i in items) sum = sum + i
    var withTax = sum * (1 + tax)
    return withTax
  }
}
`;
    const list = actionsAt(src, at(src, "var withTax"), at(src, "(1 + tax)", 9));
    const extract = requireFixture(
      list.find((a) => a.title === "Extract Method"),
      'actions.test.ts:251: expected list.find((a) => a.title === "Extract Method")',
    );
    expect(extract.disabled).toBeUndefined();
    expect(applied(extract)).toBe(`class Bill {
  construct new() {}
  total(items, tax) {
    var sum = 0
    for (i in items) sum = sum + i
    var withTax = extracted(sum, tax)
    return withTax
  }

  extracted(sum, tax) {
    var withTax = sum * (1 + tax)
    return withTax
  }
}
`);
    expect(extract.rename).toEqual({ unit: "s", at: { line: 10, col: 3 } });
    expect(await checkWren(applied(extract))).toEqual([]);
  });

  test("Extract Method: one expression", () => {
    const src = "class A {\n  construct new() {}\n  f(x) { System.print(x * x + 1) }\n}\n";
    const e = requireFixture(
      actionsAt(src, at(src, "x * x"), at(src, "+ 1", 3)).find((a) => a.title === "Extract Method"),
      'actions.test.ts:274: expected actionsAt(src, at(src, "x * x"), at(src, "+ 1", 3)).find( (a) => a.title === "Extract Method", )',
    );
    expect(applied(e)).toBe(
      "class A {\n  construct new() {}\n  f(x) { System.print(extracted(x)) }\n\n  extracted(x) {\n    return x * x + 1\n  }\n}\n",
    );
  });

  test("Extract Method refuses what it cannot move", () => {
    const refusal = (src: string, from: string, to: string, shift = 0) =>
      actionsAt(src, at(src, from), at(src, to, shift)).find((a) => a.title.startsWith("Extract"))
        ?.disabled;
    const m = (body: string) => `class A {\n  construct new() {}\n  f(x) {\n${body}\n  }\n}\n`;
    expect(refusal(m("    if (x) return 1\n    x = 2"), "if", "x = 2", 5)).toBe(
      "It holds a return.",
    );
    expect(refusal(m("    var y = 1\n    x = 2\n    y = 3"), "x = 2", "x = 2", 5)).toBe(
      "It assigns x, which is declared outside it.",
    );
    expect(
      refusal(m("    var a = 1\n    var b = 2\n    System.print(a + b)"), "var a", "= 2", 3),
    ).toBe("a and b are used after it.");
    expect(refusal(m("    while (true) {\n      break\n    }"), "break", "break", 5)).toBe(
      "Its break leaves a loop outside it.",
    );
    expect(refusal(m("    super.f(x)\n    super(x)"), "super(x)", "super(x)", 8)).toBe(
      'It holds "super".',
    );
  });

  test("Extract Function at the top level: the code's variables stay visible", async () => {
    const src = 'var name = "Ada"\nvar greeting = "Hello, %(name)"\nSystem.print(greeting)\n';
    const e = requireFixture(
      actionsAt(src, at(src, "var greeting"), at(src, '(name)"', 7)).find(
        (a) => a.title === "Extract Function",
      ),
      'actions.test.ts:306: expected actionsAt(src, at(src, "var greeting"), at(src, \'(name)"\', 7)).find( (a) => a.title === "Extract Function", )',
    );
    expect(applied(e)).toBe(
      'var name = "Ada"\nvar extracted = Fn.new {\n  var greeting = "Hello, %(name)"\n  return greeting\n}\nvar greeting = extracted.call()\nSystem.print(greeting)\n',
    );
    expect(await checkWren(applied(e))).toEqual([]);
  });
});

describe("symbols", () => {
  test("every declaration, with its kind and place", () => {
    const src =
      "var Count = 0\nclass Book {\n  construct new() { _pages = 1 }\n  pages { _pages }\n  pages=(v) { _pages = v }\n  read(n) {}\n}\n";
    const svc = service(src);
    expect(svc.documentSymbols("s").map((s) => `${s.kind} ${s.container ?? ""}.${s.name}`)).toEqual(
      [
        "class .Book",
        "constructor Book.new",
        "property Book.pages",
        "method Book.read",
        "field Book._pages",
        "variable .Count",
      ],
    );
    expect(
      requireFixture(
        svc.workspaceSymbols().find((s) => s.name === "read"),
        'actions.test.ts:331: expected svc.workspaceSymbols().find((s) => s.name === "read")',
      ).definition,
    ).toEqual({
      kind: "source",
      unit: "s",
      line: 6,
      col: 3,
    });
  });
});
