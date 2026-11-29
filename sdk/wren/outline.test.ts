import { required as requireFixture } from "../std/testing/required.ts";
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
  const members = outline(SOURCE).classes[0].members;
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
  const greet = requireFixture(
    o.nodes[0].children,
    "outline.test.ts:54: expected o.nodes[0].children",
  )[1].id;
  expect(o.lines.get(greet)).toBe(6);
  expect(o.rowAt(7)).toBe(greet);
  // Between members: the class itself.
  expect(o.rowAt(5)).toBe(o.nodes[0].id);
  expect(o.rowAt(12)).toBe(null);
  expect(o.rowAt(13)).toBe(o.nodes[1].id);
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
  expect(old.attributes).toEqual([{ name: "deprecated", value: "Use Card", runtime: false }]);
  expect(old.members.map((m) => [m.name, m.attributes])).toEqual([
    ["make", [{ name: "deprecated", value: null, runtime: false }]],
    [
      "a",
      [
        { name: "doc", value: "x", runtime: true },
        { name: "deprecated", value: "use b", runtime: false },
      ],
    ],
    ["b", [{ name: "group", value: null, runtime: false, entries: [{ key: "key", value: "v" }] }]],
  ]);
  expect(tagged.attributes.map((a) => a.name)).toEqual(["tag"]);
});

test("a group's entries in order, its strings read as the VM reads them", () => {
  const source = `#trayRow(
  key = "value",
  bare,
  count = 3,
  description = "a \\"cell\\" {|t| t } (x)\\n50\\% done"
)
#trayRow(key = "type")
class Cell {}
`;
  const [cell] = outline(source).classes;
  expect(
    requireFixture(cell, "outline.test.ts:109: expected cell").attributes.map((a) => a.entries),
  ).toEqual([
    [
      { key: "key", value: "value" },
      { key: "bare", value: null },
      { key: "count", value: "3" },
      { key: "description", value: 'a "cell" {|t| t } (x)\n50% done' },
    ],
    [{ key: "key", value: "type" }],
  ]);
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

// ── Type annotations (docs/superpowers/plans/2026-09-29-wren-type-hints.md) ──

const TYPED = `record Contact { name as String, phone as String or Null }
record Page(of T) {
  items as List(of T)
  next as String or Null
}

class Stack(of T, V as Widget) is Store(of T) {
  _items as List(of T)
  __made as Num

  construct new(label as String) { _items = [] }
  pop() as T or Null { _items.removeAt(-1) }
  count as Num { _items.count }
  label=(value as String) { _label = value }
  [index as Num] as T { _items[index] }
  map(of U)(fn as Fn(T) as U) as List(of U) { _items.map(fn).toList }
  pick(of X)(a as Map(of String, X), b) { a }
  static empty(of X) as List(of X) { [] }
  +(other as Stack(of T, V)) as Stack(of T, V) { this }
  foreign static now() as Num
}
`;

test("a generic class is outlined, with its type parameters and superclass", () => {
  const cls = outline(TYPED).classes.at(0);
  expect(cls?.name).toBe("Stack");
  expect(cls?.superclass).toBe("Store");
  expect(cls?.superclassType?.text).toBe("Store(of T)");
  expect(cls?.typeParams.map((p) => [p.name, p.bound?.text ?? null])).toEqual([
    ["T", null],
    ["V", "Widget"],
  ]);
});

test("field declarations are fields, not members", () => {
  const cls = outline(TYPED).classes.at(0);
  expect(cls?.fields.map((f) => [f.name, f.isStatic, f.type?.text, f.line])).toEqual([
    ["_items", false, "List(of T)", 8],
    ["__made", true, "Num", 9],
  ]);
  expect(cls?.members.some((m) => m.name.startsWith("_") || m.name === "as")).toBe(false);
});

test("a member's head reads its parameters, their types and its return", () => {
  const cls = outline(TYPED).classes.at(0);
  const row = (m: NonNullable<typeof cls>["members"][number]) => [
    m.signature,
    m.kind,
    m.parameters.map((p) => `${p.name}${p.type ? `: ${p.type.text}` : ""}`).join(", "),
    m.typeParams.map((p) => p.name).join(","),
    m.returns?.text ?? null,
    m.bodyStart !== null,
  ];
  expect(cls?.members.map(row)).toEqual([
    ["new(_)", "constructor", "label: String", "", null, true],
    ["pop()", "method", "", "", "T or Null", true],
    ["count", "getter", "", "", "Num", true],
    ["label=(_)", "setter", "value: String", "", null, true],
    ["[_]", "method", "index: Num", "", "T", true],
    ["map(_)", "method", "fn: Fn(T) as U", "U", "List(of U)", true],
    ["pick(_,_)", "method", "a: Map(of String, X), b", "X", null, true],
    ["empty()", "static", "", "X", "List(of X)", true],
    ["+(_)", "method", "other: Stack(of T, V)", "", "Stack(of T, V)", true],
    ["now()", "static", "", "", "Num", false],
  ]);
  // Each parameter's offset is its name's, not a same-named type's.
  const pick = requireFixture(
    cls.members.find((m) => m.name === "pick"),
    'outline.test.ts:177: expected cls.members.find((m) => m.name === "pick")',
  );
  expect(TYPED.slice(pick.parameters[0].start, pick.parameters[0].start + 1)).toBe("a");
});

test("records are outlined with their fields", () => {
  expect(
    outline(TYPED).records.map((r) => ({
      name: r.name,
      typeParams: r.typeParams.map((p) => p.name),
      fields: r.fields.map((f) => `${f.name}: ${String(f.type?.text)}`),
      lines: [r.startLine, r.endLine],
    })),
  ).toEqual([
    {
      name: "Contact",
      typeParams: [],
      fields: ["name: String", "phone: String or Null"],
      lines: [1, 1],
    },
    {
      name: "Page",
      typeParams: ["T"],
      fields: ["items: List(of T)", "next: String or Null"],
      lines: [2, 5],
    },
  ]);
  // `record` is a record only where it begins a statement.
  expect(outline("var record = 1\nrecord = 2\nSystem.print(record)").records).toEqual([]);
});

test("the outline tree has a row per record and class, in order", () => {
  const tree = codeOutline(TYPED);
  expect(tree.nodes.map((n) => [n.label, n.icon])).toEqual([
    ["Contact", "card-text"],
    ["Page", "card-text"],
    ["Stack", "script"],
  ]);
  expect(tree.nodes[1]?.children?.map((n) => n.label)).toEqual(["items", "next"]);
  expect(tree.rowAt(3)).toBe(tree.nodes[1]?.id);
  expect(tree.rowAt(12)).toBe(tree.nodes[2]?.children?.[1]?.id);
});

test("the outline tree shows annotated members by their names", () => {
  expect(codeOutline(TYPED).nodes[2]?.children?.map((n) => n.label)).toEqual([
    "new(label)",
    "pop()",
    "count",
    "label=(value)",
    "[]",
    "map(fn)",
    "pick(a, b)",
    "static empty",
    "+(other)",
    "static now()",
  ]);
});

test("a parameter named `of` is still a parameter", () => {
  const cls = outline("class A {\n  one(of) { of }\n  two(of, or) { of }\n}").classes.at(0);
  expect(cls?.members.map((m) => [m.signature, m.params.join(","), m.typeParams.length])).toEqual([
    ["one(_)", "of", 0],
    ["two(_,_)", "of,or", 0],
  ]);
});
