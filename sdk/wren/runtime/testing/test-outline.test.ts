import { expect, test } from "bun:test";
import { testOutline } from "./test-outline.ts";

const SRC = `import "wren-testie/testie" for Testie, Expect
Testie.test("Score") {|it, skip|
  it.beforeEach { }
  it.describe("line clears") {
    it.should("score 100 for one line") {
      Expect.value(1).toEqual(1)
    }
    skip.should("tetris bonus") { }
    it.context("nested") {
      it.test("deep") { }
    }
  }
  it.must("top level") { }
}
var other = Testie.new("Other", {"timeout": 100}) {|do| do.test("x") { } }
other.run()
`;

test("every Testie.test / new, describe/context and test/should/must line, with its path", () => {
  expect(testOutline(SRC)).toEqual([
    { line: 2, kind: "suite", name: "Score", path: ["Score"] },
    { line: 4, kind: "section", name: "line clears", path: ["Score", "line clears"] },
    {
      line: 5,
      kind: "test",
      name: "score 100 for one line",
      path: ["Score", "line clears", "score 100 for one line"],
    },
    { line: 8, kind: "skip", name: "tetris bonus", path: ["Score", "line clears", "tetris bonus"] },
    { line: 9, kind: "section", name: "nested", path: ["Score", "line clears", "nested"] },
    { line: 10, kind: "test", name: "deep", path: ["Score", "line clears", "nested", "deep"] },
    { line: 13, kind: "test", name: "top level", path: ["Score", "top level"] },
    { line: 15, kind: "suite", name: "Other", path: ["Other"] },
    { line: 15, kind: "test", name: "x", path: ["Other", "x"] },
  ]);
});

test("a call whose name is not a string literal is skipped; unbalanced braces never throw", () => {
  expect(testOutline(`Testie.test(name) {|it| it.test("a") { }`)).toEqual([]);
  expect(testOutline(`Testie.test("S") {|it| it.test(label) { } }`)).toEqual([
    { line: 1, kind: "suite", name: "S", path: ["S"] },
  ]);
});
