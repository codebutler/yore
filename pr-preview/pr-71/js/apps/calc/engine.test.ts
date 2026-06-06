import { test, expect } from "bun:test";
import { createCalc } from "./engine.ts";

test("digit entry builds the display (replaces leading 0)", () => {
  const c = createCalc();
  c.input("1");
  c.input("2");
  expect(c.display()).toBe("12");
});

test("addition: 12 + 3 = 15", () => {
  const c = createCalc();
  c.input("1");
  c.input("2");
  c.op("+");
  c.input("3");
  c.equals();
  expect(c.display()).toBe("15");
});

test("operator chaining applies the pending op (2 + 3 → 5, + 15 = 20)", () => {
  const c = createCalc();
  c.input("2");
  c.op("+");
  c.input("3");
  c.op("+"); // applies 2+3 → display 5
  expect(c.display()).toBe("5");
  c.input("1");
  c.input("5");
  c.equals(); // 5 + 15 = 20
  expect(c.display()).toBe("20");
});

test("decimal: clear → 0, then 1.5", () => {
  const c = createCalc();
  c.clear();
  expect(c.display()).toBe("0");
  c.input("1");
  c.dot();
  c.input("5");
  expect(c.display()).toBe("1.5");
});

test("divide by zero → Error; clear recovers to 0", () => {
  const c = createCalc();
  c.input("5");
  c.op("/");
  c.input("0");
  c.equals();
  expect(c.display()).toBe("Error");
  c.clear();
  expect(c.display()).toBe("0");
});

test("a digit after = starts a fresh number", () => {
  const c = createCalc();
  c.input("2");
  c.op("+");
  c.input("3");
  c.equals(); // 5
  c.input("7"); // fresh, not "57"
  expect(c.display()).toBe("7");
});

test("dot only adds one decimal point", () => {
  const c = createCalc();
  c.input("1");
  c.dot();
  c.dot();
  c.input("2");
  expect(c.display()).toBe("1.2");
});

test("negate toggles sign; not on 0", () => {
  const c = createCalc();
  c.negate();
  expect(c.display()).toBe("0");
  c.input("4");
  c.negate();
  expect(c.display()).toBe("-4");
  c.negate();
  expect(c.display()).toBe("4");
});

test("backspace deletes the last typed digit", () => {
  const c = createCalc();
  c.input("1");
  c.input("2");
  c.input("3");
  c.backspace();
  expect(c.display()).toBe("12");
  c.backspace();
  expect(c.display()).toBe("1");
  c.backspace(); // last digit → 0
  expect(c.display()).toBe("0");
});

test("backspace on a single-digit operand resets to 0 (then a digit starts fresh)", () => {
  const c = createCalc();
  c.input("7");
  c.backspace();
  expect(c.display()).toBe("0");
  c.input("4");
  expect(c.display()).toBe("4"); // fresh, not "04"
});

test("backspace of a negative operand falls back through '-' to 0", () => {
  const c = createCalc();
  c.input("5");
  c.negate();
  expect(c.display()).toBe("-5");
  c.backspace(); // "-5" → "-" → "0"
  expect(c.display()).toBe("0");
});

test("backspace after = clears the result to 0 (does not edit it)", () => {
  const c = createCalc();
  c.input("2");
  c.op("+");
  c.input("3");
  c.equals(); // 5 (fresh result)
  c.backspace();
  expect(c.display()).toBe("0");
});

test("backspace mid-operand leaves the pending op intact (12 + 3<bs> = 12)", () => {
  const c = createCalc();
  c.input("1");
  c.input("2");
  c.op("+");
  c.input("3");
  c.backspace(); // RHS 3 → 0 (single digit resets)
  c.equals(); // 12 + 0 = 12
  expect(c.display()).toBe("12");
});

test("activeOp tracks the pending operator until the next operand", () => {
  const c = createCalc();
  c.input("2");
  c.op("+");
  expect(c.activeOp()).toBe("+"); // pending, awaiting RHS
  c.input("3");
  expect(c.activeOp()).toBe(null); // typing the RHS
});
