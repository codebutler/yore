// @ts-nocheck
import { test, expect } from "bun:test";
import {
  needsMore,
  looksLikeExpression,
  buildInterpretSource,
  createHistory,
} from "./repl.js";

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

test("createHistory: prev walks back, next walks forward", () => {
  const h = createHistory();
  h.push("a");
  h.push("b");
  expect(h.prev()).toBe("b");
  expect(h.prev()).toBe("a");
  expect(h.prev()).toBe("a");
  expect(h.next()).toBe("b");
  expect(h.next()).toBe("");
});

test("createHistory: duplicate consecutive push is ignored", () => {
  const h = createHistory();
  h.push("a");
  h.push("a");
  expect(h.prev()).toBe("a");
  expect(h.prev()).toBe("a");
});
