import { expect, test } from "bun:test";
import { expressionAt } from "./code-editor-expression.ts";

const expr = (text: string, index: number) => {
  const found = expressionAt(text, index);
  return found ? text.slice(found.start, found.end) : null;
};

test("a data tip's expression is the dotted chain up to the hovered word", () => {
  const line = "  Label1.caption = Text1.text + _count";
  expect(expr(line, line.indexOf("caption") + 2)).toBe("Label1.caption");
  expect(expr(line, line.indexOf("Label1") + 1)).toBe("Label1");
  expect(expr(line, line.indexOf("text") + 4)).toBe("Text1.text");
  expect(expr(line, line.indexOf("_count"))).toBe("_count");
  expect(expr(line, line.indexOf("="))).toBeNull();
  expect(expr("this.total", 7)).toBe("this.total");
  expect(expr("var x = 1", 1)).toBeNull();
  expect(expr("x = 12", 5)).toBeNull();
  expect(expr('System.print("Text1")', 16)).toBeNull();
  expect(expr("x // Text1", 7)).toBeNull();
});
