import { describe, expect, test } from "bun:test";
import {
  LIBRARY_MODULE,
  USER_MODULE,
  attributeLine,
  lineCount,
  userLine,
  withoutShebang,
} from "./source-lines.ts";

describe("source-lines", () => {
  test("lineCount counts the line a trailing newline opens", () => {
    expect(lineCount("a")).toBe(1);
    expect(lineCount("a\nb")).toBe(2);
    expect(lineCount("a\n")).toBe(2);
  });

  test("userLine subtracts the prefix and rejects lines inside it", () => {
    expect(userLine(11, 10)).toBe(1);
    expect(userLine(10, 10)).toBeNull();
    expect(userLine(1, 0)).toBe(1);
  });

  test("attributeLine splits main into user and library ranges", () => {
    expect(attributeLine(USER_MODULE, 12, 10)).toEqual({ module: USER_MODULE, line: 2 });
    expect(attributeLine(USER_MODULE, 10, 10)).toEqual({ module: LIBRARY_MODULE, line: 10 });
    expect(attributeLine("", -1, 10)).toEqual({ module: "", line: -1 });
    // Before the bootstrap finishes, everything is library.
    expect(attributeLine(USER_MODULE, 5, Infinity)).toEqual({ module: LIBRARY_MODULE, line: 5 });
  });

  test("withoutShebang comments out only a leading shebang", () => {
    expect(withoutShebang("#!/usr/bin/wren\nx")).toBe("///usr/bin/wren\nx");
    expect(withoutShebang("x\n#!/no")).toBe("x\n#!/no");
    // A line-1 `#!name` is a runtime attribute, as in the VM, not a shebang.
    expect(withoutShebang('#!tags(color = "red")\nclass A {}')).toBe(
      '#!tags(color = "red")\nclass A {}',
    );
  });
});
