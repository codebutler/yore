// memberHead's one spelling, where a constructor differs: the declaration
// view must stay Wren a program could write, and the fork's grammar refuses
// `as` on a `construct` ("A constructor cannot have a return type"), so the
// result is printed only when a caller asks for it — hover, signature help
// and the completion list do.

import { expect, test } from "bun:test";
import { memberHead } from "./heads.ts";
import { cls } from "../typing/model.ts";
import type { LangMember } from "./types.ts";

const ctor: LangMember = {
  name: "new",
  kind: "constructor",
  isStatic: true,
  display: "new(text)",
  params: [{ name: "text", type: cls("String") }],
  returns: cls("Button"),
};

test("a constructor's result is printed only when asked for", () => {
  // The declaration view's spelling: `construct new(text as String)`.
  expect(memberHead(ctor)).toBe("new(text as String)");
  expect(memberHead(ctor, { constructorResult: true })).toBe("new(text as String) as Button");
  // The class the CALL names wins over the one that declared it.
  expect(memberHead(ctor, { constructorResult: true, returns: cls("MyButton") })).toBe(
    "new(text as String) as MyButton",
  );
});

test("every other kind is unchanged by the option", () => {
  const method: LangMember = {
    name: "trim",
    kind: "method",
    isStatic: false,
    display: "trim()",
    params: [],
    returns: cls("String"),
  };
  expect(memberHead(method)).toBe("trim() as String");
  expect(memberHead(method, { constructorResult: true })).toBe("trim() as String");
  const setter: LangMember = {
    name: "text=",
    kind: "setter",
    isStatic: false,
    display: "text=(value)",
    params: [{ name: "value", type: cls("String") }],
    returns: cls("String"),
  };
  expect(memberHead(setter, { constructorResult: true })).toBe("text=(value as String)");
});

test("a subscript uses the index type and declared result", () => {
  const member: LangMember = {
    name: "[]",
    kind: "method",
    isStatic: false,
    display: "[name]",
    params: [{ name: "name", type: cls("String") }],
    returns: cls("Widget"),
  };
  expect(memberHead(member)).toBe("[name as String] as Widget");
});
