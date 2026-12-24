import { expect, test } from "bun:test";
import {
  admitRichHtmlTree,
  editRichTree,
  richInnerHtml,
  richTextDocumentPolicy,
  type RichTextTreeNode,
} from "../../sdk/gui/rich-text-codec.ts";
import { editsBetween } from "./share-edits.ts";
import { countedLetters, edited, pageOf, randomFrom } from "./testing/people.ts";

const policy = richTextDocumentPolicy(() => true);

/** The text nodes of a page, as they are cut. */
const wordsIn = (node: RichTextTreeNode): string[] =>
  node.nodeType === 3 ? [node.data ?? ""] : node.childNodes.flatMap(wordsIn);

/** The edits that make `after` of `before`, once they were seen to do so. */
function edits(before: RichTextTreeNode, after: RichTextTreeNode) {
  const made = editsBetween(before, after);
  const now = made.reduce(editRichTree, before);
  expect(richInnerHtml(now)).toBe(richInnerHtml(after));
  expect(wordsIn(now)).toEqual(wordsIn(after));
  return made;
}
const between = (before: string, after: string) => edits(pageOf(before), pageOf(after));

test("letters are changed where they are, and no other paragraph is touched", () => {
  expect(between("<p>a</p><p>one two three</p>", "<p>a</p><p>one TWO three!</p>")).toEqual([
    { type: "text", path: [1, 0], from: 13, to: 13, text: "!" },
    { type: "text", path: [1, 0], from: 4, to: 7, text: "TWO" },
  ]);
  expect(between("<p>a</p>", "<p>a</p>")).toEqual([]);
});

test("a paragraph that comes in, goes or moves leaves the ones beside it", () => {
  const paths = (before: string, after: string) =>
    between(before, after).map(({ type, path }) => [type, ...path]);
  expect(paths("<p>a a</p><p>b b</p>", "<p>new</p><p>a a!</p><p>b b</p>")).toEqual([
    ["text", 0, 0],
    ["children"],
  ]);
  expect(paths("<p>a</p><p>b</p><p>c</p>", "<p>a</p><p>c</p>")).toEqual([["children"]]);
  expect(paths("<p>a</p><p>b</p><p>c</p>", "<p>c</p><p>a</p><p>b</p>")).toEqual([
    ["children"],
    ["children"],
  ]);
});

test("a cell, a list item and an attribute are edited by themselves", () => {
  const table = (cell: string) =>
    `<table><tbody><tr><td>a</td><td>${cell}</td></tr></tbody></table>`;
  expect(between(table("b"), table("bc"))).toEqual([
    { type: "text", path: [0, 0, 0, 1, 0], from: 1, to: 1, text: "c" },
  ]);
  expect(between("<ul><li>a</li></ul>", "<ul><li>a</li><li>b</li></ul>")).toMatchObject([
    { type: "children", path: [0], from: 1, to: 1 },
  ]);
  const line = (align: string) => `<p style="text-align:${align}">a</p>`;
  expect(between(line("left"), line("center"))).toEqual([
    { type: "attributes", path: [0], attributes: { style: "text-align:center" } },
  ]);
});

test("words that get another look are put there together", () => {
  expect(between("<p>one two three</p>", "<p>one <b>two</b> three</p>")).toMatchObject([
    { type: "children", path: [0], from: 0, to: 1 },
  ]);
});

test("text that only is cut otherwise is cut so", () => {
  const [paragraph] = pageOf("<p>one two</p>").childNodes;
  const [words] = paragraph?.childNodes ?? [];
  if (!paragraph || !words) throw new Error("The page has no words");
  const childNodes = ["one ", "two"].map((data) => ({ ...words, data }));
  const cut = { ...pageOf(""), childNodes: [{ ...paragraph, childNodes }] };
  expect(edits(cut, pageOf("<p>one two</p>"))).toHaveLength(1);
});

test("whatever changed, the edits make exactly the page", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const random = randomFrom(seed);
    const { next } = countedLetters();
    let page = pageOf(
      "<h1>Title</h1><p>one <b>two</b> three</p><ul><li>a</li><li>b</li></ul><p>four<br>five</p>",
    );
    for (let step = 0; step < 12; step++) {
      let after = page;
      for (let count = random() * 4; count > 0; count--)
        after = admitRichHtmlTree(edited(after, random, next), policy).root;
      edits(page, after);
      page = after;
    }
  }
});
