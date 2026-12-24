import { expect, test } from "bun:test";
import { parseRichHtml } from "../../../platform/renderer/rich-text-html.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
import type {
  RichTextEdit,
  RichTextTreeNode,
  RichTextTreeSelection,
} from "../../../platform/renderer/rich-text-contract.ts";
import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import { carryRichSelection, editRichTree, reachesSelection } from "./change.ts";
import { richSelectionOffsets, richSelectionPoints } from "./selection.ts";

const policy = wordProcessorPolicy(() => false);
const tree = (html: string): RichTextTreeNode => parseRichHtml(html, policy).root;
const nodes = (html: string) => (html ? tree(html).childNodes : []);

/** A selection as marks in the text: `|` a caret, `[` the anchor, `]` the focus. */
function marked(root: RichTextTreeNode, selection: RichTextTreeSelection): string {
  const { text } = buildOffsetMap(root);
  const { anchor, focus } = richSelectionOffsets(root, selection);
  if (anchor === focus) return `${text.slice(0, anchor)}|${text.slice(anchor)}`;
  const start = Math.min(anchor, focus),
    end = Math.max(anchor, focus);
  const [first, last] = anchor < focus ? ["[", "]"] : ["]", "["];
  return text.slice(0, start) + first + text.slice(start, end) + last + text.slice(end);
}
function selectionOf(root: RichTextTreeNode, marks: string): RichTextTreeSelection {
  const place = (mark: string) => {
    const other = mark === "[" ? "]" : "[";
    return marks.replace(other, "").indexOf(mark);
  };
  const caret = marks.indexOf("|");
  return richSelectionPoints(
    root,
    caret >= 0 ? { anchor: caret, focus: caret } : { anchor: place("["), focus: place("]") },
  );
}
function carried(html: string, marks: string, ...edits: readonly RichTextEdit[]): string {
  let root = tree(html);
  let selection = selectionOf(root, marks);
  for (const edit of edits) {
    selection = carryRichSelection(root, selection, edit);
    root = editRichTree(root, edit);
  }
  return marked(root, selection);
}

test("an edit is made at its place, and what it does not reach stays the same", () => {
  const root = tree("<p>ab</p><p>cd</p>");
  const edited = editRichTree(root, { type: "text", path: [1, 0], from: 1, to: 2, text: "xy" });
  expect(edited).toEqual(tree("<p>ab</p><p>cxy</p>"));
  expect(edited.childNodes[0]).toBe(root.childNodes[0]);
  expect(
    editRichTree(root, { type: "attributes", path: [0], attributes: { align: "center" } }),
  ).toEqual(tree('<p align="center">ab</p><p>cd</p>'));
  expect(
    editRichTree(root, {
      type: "children",
      path: [],
      from: 1,
      to: 2,
      children: nodes("<h1>e</h1>"),
    }),
  ).toEqual(tree("<p>ab</p><h1>e</h1>"));
});

test("an edit that has no place in the tree is refused", () => {
  const root = tree("<p>ab</p>");
  for (const edit of [
    { type: "text", path: [0, 0], from: 1, to: 3, text: "" },
    { type: "text", path: [0, 0], from: 2, to: 1, text: "" },
    { type: "text", path: [0], from: 0, to: 0, text: "" },
    { type: "text", path: [1, 0], from: 0, to: 0, text: "" },
    { type: "attributes", path: [0, 0], attributes: {} },
    { type: "children", path: [0, 0], from: 0, to: 0, children: [] },
    { type: "children", path: [], from: 0, to: 2, children: [] },
  ] as const)
    expect(() => editRichTree(root, edit)).toThrow("Rich");
});

test("a caret stays at its letters when text comes and goes around it", () => {
  const text = (from: number, to: number, added: string) =>
    ({ type: "text", path: [0, 0], from, to, text: added }) as const;
  expect(carried("<p>abcd</p>", "ab|cd\n", text(0, 0, "X"))).toBe("Xab|cd\n");
  expect(carried("<p>abcd</p>", "ab|cd\n", text(3, 3, "X"))).toBe("ab|cXd\n");
  expect(carried("<p>abcd</p>", "ab|cd\n", text(2, 2, "X"))).toBe("ab|Xcd\n");
  expect(carried("<p>abcd</p>", "ab|cd\n", text(1, 3, ""))).toBe("a|d\n");
  expect(carried("<p>abcd</p>", "ab|cd\n", text(0, 0, "X"), text(1, 2, ""))).toBe("Xb|cd\n");
});

test("what comes in at the ends of a selection stays outside it", () => {
  const text = (at: number) =>
    ({ type: "text", path: [0, 0], from: at, to: at, text: "X" }) as const;
  expect(carried("<p>abcd</p>", "a[bc]d\n", text(1))).toBe("aX[bc]d\n");
  expect(carried("<p>abcd</p>", "a[bc]d\n", text(3))).toBe("a[bc]Xd\n");
  expect(carried("<p>abcd</p>", "a]bc[d\n", text(1))).toBe("aX]bc[d\n");
  expect(carried("<p>abcd</p>", "a[bc]d\n", text(2))).toBe("a[bXc]d\n");
});

test("a caret stays at its letters when its paragraph is made anew", () => {
  const children = (path: readonly number[], from: number, to: number, html: string) =>
    ({ type: "children", path, from, to, children: nodes(html) }) as const;
  // Split, joined, made a heading, and part of it made bold.
  expect(carried("<p>abcd</p>", "abc|d\n", children([], 0, 1, "<p>ab</p><p>cd</p>"))).toBe(
    "ab\nc|d\n",
  );
  expect(carried("<p>ab</p><p>cd</p>", "ab\nc|d\n", children([], 0, 2, "<p>abcd</p>"))).toBe(
    "abc|d\n",
  );
  expect(carried("<p>x</p><p>abcd</p>", "x\nab|cd\n", children([], 1, 2, "<h1>abcd</h1>"))).toBe(
    "x\nab|cd\n",
  );
  const [bold] = nodes("<p>a<b>bc</b>d</p>");
  expect(
    carried("<p>x</p><p>abcd</p>", "x\nab|cd\n", {
      type: "children",
      path: [1],
      from: 0,
      to: 1,
      children: bold?.childNodes ?? [],
    }),
  ).toBe("x\nab|cd\n");
  // Another paragraph comes or goes.
  expect(carried("<p>a</p><p>bc</p>", "a\nb|c\n", children([], 0, 0, "<p>x</p>"))).toBe(
    "x\na\nb|c\n",
  );
  expect(carried("<p>a</p><p>bc</p>", "a\nb|c\n", children([], 0, 1, ""))).toBe("b|c\n");
  expect(carried("<p>a</p><p>bc</p><p>d</p>", "a\nb|c\nd\n", children([], 1, 2, ""))).toBe(
    "a\n|d\n",
  );
});

test("only an edit in the paragraphs of the selection reaches it", () => {
  const reaches = (html: string, marks: string, ...edits: readonly RichTextEdit[]) => {
    const root = tree(html);
    const selection = richSelectionOffsets(root, selectionOf(root, marks));
    return reachesSelection({ html, root, source: html, selection }, edits);
  };
  const text = (path: readonly number[]) =>
    ({ type: "text", path, from: 0, to: 0, text: "X" }) as const;
  const children = (from: number, to: number, html = "") =>
    ({ type: "children", path: [], from, to, children: nodes(html) }) as const;
  const two = ["<p>ab</p><p>cd</p>", "ab\nc|d\n"] as const;
  expect(reaches(...two, text([0, 0]))).toBe(false);
  expect(reaches(...two, text([1, 0]))).toBe(true);
  expect(reaches(...two, { type: "attributes", path: [1], attributes: {} })).toBe(true);
  expect(reaches(...two, children(0, 1))).toBe(false);
  expect(reaches(...two, children(1, 2))).toBe(true);
  expect(reaches(...two, children(1, 1, "<p>x</p>"))).toBe(false);
  expect(reaches(...two, children(2, 2, "<p>x</p>"))).toBe(false);
  // Each edit is for the tree the ones before it made.
  expect(reaches(...two, children(0, 0, "<p>x</p>"), text([1, 0]))).toBe(false);
  expect(reaches(...two, children(0, 0, "<p>x</p>"), text([2, 0]))).toBe(true);
  const list = ["<ul><li>a</li><li>b</li></ul>", "a\nb|\n"] as const;
  expect(reaches(...list, text([0, 0, 0]))).toBe(false);
  expect(reaches(...list, text([0, 1, 0]))).toBe(true);
  // From the first paragraph of a selection to its last.
  const over = ["<p>a</p><p>b</p><p>c</p><p>d</p>", "a[\nb\nc]\nd\n"] as const;
  expect(reaches(...over, text([1, 0]))).toBe(true);
  expect(reaches(...over, text([3, 0]))).toBe(false);
});
