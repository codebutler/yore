import { expect, test } from "bun:test";
import {
  tokenize,
  codeOutline,
  foldRegions,
  memberHead,
  outline,
  separatorLines,
} from "./outline.ts";

const SOURCE = `class Greeter {
  construct new(name) {
    _name = name
  }
  // Says hello.
  greet() {
    System.print("Hello, %(_name)!")
  }
  static helper { 1 }
  name=(value) { _name = value }
}

class Solo {}
`;

test("the outline folds every multi-line class and member", () => {
  expect(foldRegions(outline(SOURCE))).toEqual([
    { from: 1, to: 11 },
    { from: 2, to: 4 },
    { from: 6, to: 8 },
  ]);
});

test("separators sit above each later member, over its comment", () => {
  expect(separatorLines(outline(SOURCE), SOURCE)).toEqual([5, 9, 10]);
});

test("members read as written", () => {
  const members = outline(SOURCE).classes[0]!.members;
  expect(members.map((m) => memberHead(SOURCE, m))).toEqual([
    "new(name)",
    "greet()",
    "static helper",
    "name=(value)",
  ]);
});

test("the code outline lists classes over their members and finds the caret's row", () => {
  const o = codeOutline(SOURCE);
  expect(o.nodes.map((n) => [n.label, n.children?.map((c) => c.label)])).toEqual([
    ["Greeter", ["new(name)", "greet()", "static helper", "name=(value)"]],
    ["Solo", []],
  ]);
  const greet = o.nodes[0]!.children![1]!.id;
  expect(o.lines.get(greet)).toBe(6);
  expect(o.rowAt(7)).toBe(greet);
  // Between members: the class itself.
  expect(o.rowAt(5)).toBe(o.nodes[0]!.id);
  expect(o.rowAt(12)).toBe(null);
  expect(o.rowAt(13)).toBe(o.nodes[1]!.id);
});

test("attributes belong to what follows them, never a member of their own", () => {
  const source = `#deprecated = "Use Card"
class Old {
  #deprecated
  static make() { 1 }
  #!doc = "x"
  #deprecated = "use b"
  a { 1 }
  #group(key = "v")
  b { 2 }
}
var x = 1
#tag
class Tagged {}
`;
  const [old, tagged] = outline(source).classes;
  expect(old!.attributes).toEqual([{ name: "deprecated", value: "Use Card", runtime: false }]);
  expect(old!.members.map((m) => [m.name, m.attributes])).toEqual([
    ["make", [{ name: "deprecated", value: null, runtime: false }]],
    [
      "a",
      [
        { name: "doc", value: "x", runtime: true },
        { name: "deprecated", value: "use b", runtime: false },
      ],
    ],
    ["b", [{ name: "group", value: null, runtime: false }]],
  ]);
  expect(tagged!.attributes.map((a) => a.name)).toEqual(["tag"]);
});

test("outline rows keep their ids when lines are added above them", () => {
  const before = codeOutline(SOURCE).nodes;
  const after = codeOutline(`\n\n${SOURCE}`).nodes;
  expect(JSON.stringify(after)).toBe(JSON.stringify(before));
});

test("outlining reuses an immutable token stream without changing source offsets", () => {
  const tokens = Object.freeze(tokenize(SOURCE).map((token) => Object.freeze(token)));
  expect(outline(SOURCE, tokens)).toEqual(outline(SOURCE));
  const operators = "... .. . == = != ! <= << < >= >> > && & || | { } + ? # @";
  expect(tokenize(operators).map((token) => token.text)).toEqual(operators.split(" "));
  for (const token of tokenize(operators))
    expect(operators.slice(token.start, token.end)).toBe(token.text);
});
