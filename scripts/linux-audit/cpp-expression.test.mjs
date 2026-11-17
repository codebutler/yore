import { expect, test } from "bun:test";
import { evaluateCppExpression } from "./cpp-expression.mjs";

test("evaluates preprocessor conditions with precedence and nested parentheses", () => {
  for (const expression of [
    "4 == 4",
    "!(4 == 8) && 1",
    "2 + 3 * 4 == 14",
    "(2 + 3) * 4 == 20",
    "(8 >> 1) == 4",
    "1 | 2 == 2",
    "(1 < 2) == 1",
    "((1 < 2) === 1) == 0",
  ])
    expect(evaluateCppExpression(expression)).toBe(true);
  for (const expression of ["0", "4 == 8", "1 && 0", "0 || 0", "1 != 1", "(1 < 2) === 1"])
    expect(evaluateCppExpression(expression)).toBe(false);
});

test("rejects invalid or unsupported source even in unreachable operands", () => {
  for (const expression of [
    "",
    "()",
    "1 +",
    "(1 + 2",
    "1 + 2)",
    "1 = 2",
    "1 || (1 = 2)",
    "0 && (1 = 2)",
    "1; 2",
    "globalThis.x",
    "process.exit()",
    "2 / 1",
  ])
    expect(() => evaluateCppExpression(expression)).toThrow();
});
