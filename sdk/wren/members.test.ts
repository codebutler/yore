// Adding a member to a Wren class (./members.ts); Wrench's form-flavoured
// uses are js/wrench-runtime/code-model.test.ts.

import { expect, test } from "bun:test";
import { ensureMember, memberHeader } from "./members.ts";

test("a member goes at the end of its class, a blank line after the last", () => {
  const src = "class A {\n  foo() {}\n}\n";
  const edit = ensureMember(src, "A", "method", "bar", ["e"]);
  expect(edit.source).toBe("class A {\n  foo() {}\n\n  bar(e) {\n    \n  }\n}\n");
  expect(edit.caret).toEqual({ line: 5, col: 5 });
});

test("found, not added twice; a missing class comes back with its superclass", () => {
  const src = "class A {\n  bar(e) {\n    x\n  }\n}\n";
  expect(ensureMember(src, "A", "method", "bar", ["e"]).source).toBe(src);
  expect(ensureMember("", "B", "method", "go", [], "Form").source).toBe(
    "class B is Form {\n  go() {\n    \n  }\n}\n",
  );
  expect(ensureMember("", "B", "method", "go").source).toBe("class B {\n  go() {\n    \n  }\n}\n");
});

test("headers", () => {
  expect(memberHeader("setter", "text", [])).toBe("text=(value)");
  expect(memberHeader("static", "make", ["a", "b"])).toBe("static make(a, b)");
});
