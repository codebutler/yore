import { test, expect } from "bun:test";
import { tokenize, boundOf, splitTopLevel } from "./wikitext-tokenizer.js";

/** @param {string} src */
const types = (src) => tokenize(src).map((n) => n.type);

test("boundOf finds the matching close honoring nesting", () => {
  // template containing a nested template — close is the OUTER }}
  const s = "{{a|{{b}}|c}}tail";
  expect(boundOf(s, 0)).toBe(s.indexOf("tail"));
  // table containing a File link — close is |}
  const t = "{|\n|[[File:X.jpg]]\n|}rest";
  expect(boundOf(t, 0)).toBe(t.indexOf("rest"));
  // link with a nested link in the caption
  const l = "[[File:X.png|see [[Aorta|it]] here]]!";
  expect(boundOf(l, 0)).toBe(l.indexOf("!"));
  // unbalanced → -1
  expect(boundOf("{{oops", 0)).toBe(-1);
});

test("splitTopLevel ignores pipes nested inside constructs", () => {
  expect(splitTopLevel("a|b|c")).toEqual(["a", "b", "c"]);
  expect(splitTopLevel("File:X.png|cap with [[A|b]] link")).toEqual([
    "File:X.png",
    "cap with [[A|b]] link",
  ]);
  expect(splitTopLevel("name|k={{t|x|y}}|z")).toEqual(["name", "k={{t|x|y}}", "z"]);
});

test("plain text is one text node", () => {
  const nodes = tokenize("just some prose here");
  expect(nodes).toEqual([{ type: "text", value: "just some prose here" }]);
});

test("a File link is a link node carrying target + args", () => {
  const [n] = tokenize("[[File:Human heart.jpg|thumb|Fig. 1.—Heart]]");
  expect(n.type).toBe("link");
  expect(n.target).toBe("File:Human heart.jpg");
  expect(n.args).toEqual(["thumb", "Fig. 1.—Heart"]);
});

test("templates keep name + positional args and raw body", () => {
  const [n] = tokenize("{{EB1911 Fig|Foo.jpg|A caption}}");
  expect(n.type).toBe("template");
  expect(n.name).toBe("EB1911 Fig");
  expect(n.args).toEqual(["Foo.jpg", "A caption"]);
  expect(n.raw).toBe("EB1911 Fig|Foo.jpg|A caption");
});

test("a table is one node whose raw inner is preserved (NOT deleted)", () => {
  const src = "before\n{|\n|-\n| [[File:Plate.png|a plate]] || text\n|}\nafter";
  const nodes = tokenize(src);
  expect(nodes.map((n) => n.type)).toEqual(["text", "table", "text"]);
  const table = nodes.find((n) => n.type === "table");
  // the File ref lives INSIDE the preserved raw — re-tokenizing finds it
  expect(table.raw).toContain("[[File:Plate.png|a plate]]");
  const inner = tokenize(table.raw).filter((n) => n.type === "link");
  expect(inner[0].target).toBe("File:Plate.png");
});

test("a gallery is parsed into file/caption entries", () => {
  const src =
    "<gallery>\nEB1911 Iron - Fig32.jpg|Fig. 32\nFile:EB1911 Iron - Fig33.jpg|Fig. 33\n\n</gallery>";
  const [n] = tokenize(src);
  expect(n.type).toBe("gallery");
  expect(n.entries).toEqual([
    { file: "EB1911 Iron - Fig32.jpg", caption: "Fig. 32" },
    { file: "File:EB1911 Iron - Fig33.jpg", caption: "Fig. 33" },
  ]);
});

test("comments and refs become droppable nodes, not text", () => {
  expect(types("a<!-- x -->b")).toEqual(["text", "comment", "text"]);
  expect(types("a<ref>note</ref>b")).toEqual(["text", "ref", "text"]);
  expect(types("a<ref name=y />b")).toEqual(["text", "ref", "text"]);
  // <references> must NOT be mistaken for <ref>
  const nodes = tokenize("<references/>");
  expect(nodes.every((n) => n.type !== "ref")).toBe(true);
});

test("nowiki inner is kept as literal text", () => {
  const [n] = tokenize("<nowiki>[[not a link]]</nowiki>");
  expect(n).toEqual({ type: "nowiki", value: "[[not a link]]" });
});

test("mixed run keeps everything in order", () => {
  expect(types("intro [[File:A.jpg|x]] mid {{tmpl|y}} end")).toEqual([
    "text",
    "link",
    "text",
    "template",
    "text",
  ]);
});
