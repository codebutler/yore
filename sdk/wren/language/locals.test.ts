import { expect, test } from "bun:test";
import { analyzeUnit, visibleLocal } from "./scopes.ts";

const sources = [
  `var value = 1
{
  System.print(value)
  var value = "inner"
  {
    var value = []
    value.add(1)
  }
  System.print(value)
}
System.print(value)
`,
  `class First {
  method(value) {
    for (value in [1, 2]) {
      [3].each {|value| System.print(value) }
    }
    System.print(value)
  }
}
class Second {
  method(value) { value.count }
}
`,
  `System.print(value)
var value = 1
var value = 2
{ var value = 3
  var value = 4
  System.print(value)
}
`,
  `class Partial {
  method(value) {
    { var value = 2
      System.print(value)
`,
];

test("indexed local lookup preserves declaration order, shadowing and incomplete-scope boundaries", () => {
  for (const source of sources) {
    const scopes = analyzeUnit(source);
    for (const name of ["value", "missing"])
      for (let offset = -1; offset <= source.length + 1; offset++) {
        const expected = scopes.locals
          .filter((local) => local.name === name && offset >= local.from && offset <= local.to)
          .filter((local) => local.kind === "module" || local.at.start <= offset)
          .sort((a, b) => b.from - a.from)[0];
        expect(visibleLocal(scopes, name, offset)).toBe(expected);
      }
  }
});

test("local visibility indexes belong to one analysis and retire with its source", () => {
  const before = analyzeUnit("{ var value = 1\nSystem.print(value) }");
  const after = analyzeUnit("{ var other = 1\nSystem.print(value) }");
  expect(visibleLocal(before, "value", 30)?.name).toBe("value");
  expect(visibleLocal(after, "value", 30)).toBeUndefined();
  expect(visibleLocal(after, "other", 30)?.name).toBe("other");
  expect(visibleLocal(before, "value", 30)?.name).toBe("value");
});
