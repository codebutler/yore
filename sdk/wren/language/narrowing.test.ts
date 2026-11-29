import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { tokenize } from "../outline.ts";
import { parseType } from "../typing/parse.ts";
import type { Type } from "../typing/model.ts";
import { guardTable, narrowAt } from "./narrowing.ts";

const MAYBE = requireFixture(
  parseType("Contact or Null"),
  'narrowing.test.ts:7: expected parseType("Contact or Null")',
);
const CONTACT = requireFixture(
  parseType("Contact"),
  'narrowing.test.ts:8: expected parseType("Contact")',
);

// x's type at each n-marker comment, declared at the first x.
function at(source: string, type: Type | null = MAYBE): (Type | undefined)[] {
  const table = guardTable(tokenize(source), source.length);
  const declared = source.indexOf("x");
  const out: (Type | undefined)[] = [];
  for (const m of source.matchAll(/\/\*n\*\//g))
    out.push(narrowAt(table, "x", declared, m.index, type ?? undefined));
  return out;
}

describe("narrowing (§ 5.2)", () => {
  test("an exiting null test narrows the rest of the block", () => {
    expect(
      at(`f(x) {
  /*n*/
  if (x == null) return
  /*n*/
  if (x == null) { return 0 }
  /*n*/
}
/*n*/`),
    ).toEqual([MAYBE, CONTACT, CONTACT, MAYBE]);
    expect(at(`f(x) {\n  if (x == null) Fiber.abort("none")\n  /*n*/\n}`)).toEqual([CONTACT]);
    expect(
      at(`f(x) {
  if (x == null || x.count < 1) {
    System.print("none")
    return
  }
  /*n*/
}`),
    ).toEqual([CONTACT]);
    // A leave inside a nested block is not the body's own.
    expect(
      at(`f(x) {
  if (x == null) {
    if (y) return
  }
  /*n*/
}`),
    ).toEqual([MAYBE]);
    // A test whose body does not leave narrows nothing after it.
    expect(at(`f(x) {\n  if (x == null) System.print("none")\n  /*n*/\n}`)).toEqual([MAYBE]);
  });

  test("a positive test narrows its body, and else the negative one's", () => {
    expect(
      at(`f(x) {
  if (x != null) { /*n*/ }
  /*n*/
  if (x != null) /*n*/ x.name
  if (x == null) { } else { /*n*/ }
  if (x != null && /*n*/ x.ok) { /*n*/ }
}`),
    ).toEqual([CONTACT, MAYBE, CONTACT, CONTACT, CONTACT, CONTACT]);
  });

  test("an is test gives the class, even to an untyped variable", () => {
    expect(at(`f(x) {\n  if (x is Button) { /*n*/ }\n  /*n*/\n}`, null)).toEqual([
      requireFixture(parseType("Button"), "Expected Button type"),
      undefined,
    ]);
  });

  test("expressions: &&, || and the conditional", () => {
    expect(
      at(`f(x) {
  var a = x != null && /*n*/ x.name
  var b = x == null || /*n*/ x.name
  var c = x == null ? /*n*/ "" : /*n*/ x.name
  var d = x != null ? /*n*/ x.name : /*n*/ ""
  /*n*/
}`),
    ).toEqual([CONTACT, CONTACT, MAYBE, CONTACT, CONTACT, MAYBE, MAYBE]);
  });

  test("an assignment ends it; a guard before the declaration is another variable's", () => {
    expect(
      at(`f(x) {
  if (x == null) return
  /*n*/
  x = find()
  /*n*/
}`),
    ).toEqual([CONTACT, MAYBE]);
    // The guard is before `x`'s declaration: a different x.
    const source = `if (y == null) return\nvar x = 1\n/*n*/`;
    const table = guardTable(tokenize(source), source.length);
    expect(narrowAt(table, "y", source.indexOf("var"), source.length, MAYBE)).toEqual(MAYBE);
  });
});
