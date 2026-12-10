import { test, expect } from "bun:test";
import {
  needsMore,
  looksLikeExpression,
  buildEvalSource,
  buildInterpretSource,
  buildPrintResultSource,
  formatReplTiming,
  interpretRepl,
} from "./repl.ts";
import { createTestVM } from "./test-vm.ts";

test("needsMore: balanced single line", () => {
  expect(needsMore("System.print(1 + 1)")).toBe(false);
});

test("needsMore: open brace continues", () => {
  expect(needsMore("if (true) {")).toBe(true);
});

test("needsMore: closed multi-line balanced", () => {
  expect(needsMore("if (true) {\n  1\n}")).toBe(false);
});

test("needsMore: trailing comma continues", () => {
  expect(needsMore("[1, 2,")).toBe(true);
});

test("needsMore: brace inside string does not count", () => {
  expect(needsMore('System.print("{")')).toBe(false);
});

test("needsMore: brace inside line comment does not count", () => {
  expect(needsMore("// {\n1")).toBe(false);
});

test("looksLikeExpression: number literal is expression", () => {
  expect(looksLikeExpression("2 + 2")).toBe(true);
});

test("looksLikeExpression: assignment is not expression", () => {
  expect(looksLikeExpression("x = 1")).toBe(false);
});

test("looksLikeExpression: equality compare is expression", () => {
  expect(looksLikeExpression("x == 1")).toBe(true);
});

test("looksLikeExpression: var decl is not expression", () => {
  expect(looksLikeExpression("var x = 1")).toBe(false);
});

test("looksLikeExpression: System.print is not expression", () => {
  expect(looksLikeExpression("System.print(1)")).toBe(false);
});

test("buildInterpretSource: wraps expression with unique result var", () => {
  const out = buildInterpretSource("1 + 1", 3);
  expect(out).toContain("var replR3 = (1 + 1)");
  expect(out).toContain("System.print(replR3)");
});

test("buildInterpretSource: result var has no leading underscores", () => {
  // A leading `__` would make Wren parse the name as a static field,
  // which is only legal inside a class definition — would blow up at
  // the top level. Guard against future renames regressing that.
  const out = buildInterpretSource("1", 0);
  expect(out).not.toMatch(/__\w/);
});

test("buildInterpretSource: passes statements through unchanged", () => {
  expect(buildInterpretSource("var x = 1", 0)).toBe("var x = 1");
});

test("buildEvalSource and buildPrintResultSource split binding from auto-print", () => {
  expect(buildEvalSource("2 + 2", 4)).toEqual({
    source: "var replR4 = (2 + 2)\n",
    resultVar: "replR4",
  });
  expect(buildEvalSource("var a = 1", 4)).toEqual({
    source: "var a = 1",
    resultVar: null,
  });
  expect(buildPrintResultSource("replR4")).toBe("if (replR4 != null) System.print(replR4)\n");
});

test("formatReplTiming formats rounded millisecond annotations", () => {
  expect(formatReplTiming(12.4)).toBe("[12ms]");
  expect(formatReplTiming(0.2)).toBe("[0ms]");
  expect(formatReplTiming(-5)).toBe("[0ms]");
  expect(formatReplTiming(Number.NaN)).toBe("[0ms]");
});

test("interpretRepl suppresses double-print on side-effect-then-return expressions and reports timing", async () => {
  const vm = await createTestVM({ stdlib: true });
  try {
    expect(
      await vm.interpret(`
class Greeter {
  static hello(x) { System.print("Hello, %(x)!") }
  static answer() { 40 + 2 }
  static nothing() { null }
}
`),
    ).toBe(0);

    let tick = 100;
    const now = () => {
      tick += 12;
      return tick;
    };
    const stdoutCount = () => vm.output().length;

    // Pure expression: prints return value once, reports [12ms].
    const pure = await interpretRepl((s) => vm.interpret(s), "Greeter.answer()", 0, {
      getStdoutCount: stdoutCount,
      now,
    });
    expect(pure.rc).toBe(0);
    expect(pure.suppressedAutoPrint).toBe(false);
    expect(pure.timing).toBe("[12ms]");
    expect(vm.output()).toBe("42\n");

    // Side-effect-then-return printer: prints once, NOT twice!
    vm.reset();
    const sideEffect = await interpretRepl((s) => vm.interpret(s), 'Greeter.hello("world")', 1, {
      getStdoutCount: stdoutCount,
      now,
    });
    expect(sideEffect.rc).toBe(0);
    expect(sideEffect.suppressedAutoPrint).toBe(true);
    expect(sideEffect.timing).toBe("[12ms]");
    expect(vm.output()).toBe("Hello, world!\n");

    // Null return: prints nothing.
    vm.reset();
    const nil = await interpretRepl((s) => vm.interpret(s), "Greeter.nothing()", 2, {
      getStdoutCount: stdoutCount,
      now,
    });
    expect(nil.rc).toBe(0);
    expect(nil.suppressedAutoPrint).toBe(false);
    expect(vm.output()).toBe("");

    // Statement: passes through unchanged and still reports timing.
    vm.reset();
    const stmt = await interpretRepl((s) => vm.interpret(s), "var k = 7", 3, {
      getStdoutCount: stdoutCount,
      now,
    });
    expect(stmt.rc).toBe(0);
    expect(stmt.suppressedAutoPrint).toBe(false);
    expect(stmt.timing).toBe("[12ms]");
    expect(vm.output()).toBe("");
  } finally {
    await vm.dispose();
  }
});
