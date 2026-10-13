import { expect, test } from "bun:test";
import {
  parseRichHtml,
  serializeRichHtml,
  type RichHtmlPolicy,
} from "../../../platform/renderer/rich-text-html.ts";
import { replaceRichRange, richTextLeaf, richPasteNodes } from "./range.ts";
import { createRichDocument, transactRichDocument, undoRichDocument } from "./document.ts";
const policy: RichHtmlPolicy = {
  dropTags: ["script"],
  dropAttrPrefixes: ["on"],
  urlAttrs: [],
  allowUrl: () => true,
};
const replace = (source: string, from: number, to: number, text: string) => {
  const parsed = parseRichHtml(source, policy);
  const result = replaceRichRange(parsed.root, { from, to }, text ? [richTextLeaf(text)] : []);
  expect(serializeRichHtml(parsed.root, policy).html).toBe(parsed.html);
  return { html: serializeRichHtml(result.root, policy).html, caret: result.caret };
};

test("range replacement preserves partial inline ancestors rather than flattening marks", () => {
  expect(replace("<p><b>ab</b><i>cd</i></p>", 1, 3, "X")).toEqual({
    html: "<p><b>a</b>X<i>d</i></p>",
    caret: 2,
  });
  expect(replace("<p><b>ab</b><i>cd</i></p>", 3, 1, "X")).toEqual({
    html: "<p><b>a</b>X<i>d</i></p>",
    caret: 2,
  });
});
test("programmatic replacement preserves partial paragraphs without inventing a keyboard join", () => {
  expect(replace("<p>ab</p><p>cd</p>", 1, 4, "X")).toEqual({ html: "<p>a</p>X<p>d</p>", caret: 3 });
  expect(replace("<p>ab</p><p>cd</p>", 0, 6, "")).toEqual({ html: "<p></p>", caret: 0 });
});
test("comments and empty elements have structural boundaries despite zero text length", () => {
  expect(replace("<p>a<!--inside--><span></span>b</p>", 0, 2, "X")).toEqual({
    html: "<p>X</p>",
    caret: 1,
  });
  expect(replace("<p>a<span></span>b</p>", 1, 1, "X")).toEqual({
    html: "<p>aX<span></span>b</p>",
    caret: 2,
  });
});
test("plain paste normalizes CRLF/CR to explicit breaks while replace keeps literal text", () => {
  const parsed = parseRichHtml("<p>ab</p>", policy);
  const pasted = replaceRichRange(parsed.root, { from: 1, to: 1 }, richPasteNodes("X\r\nY\rZ"));
  expect(serializeRichHtml(pasted.root, policy).html).toBe("<p>aX<br>Y<br>Zb</p>");
  expect(pasted.caret).toBe(6);
  expect(replace("<p>ab</p>", 1, 1, "<b>\n&").html).toBe("<p>a&lt;b&gt;\n&amp;b</p>");
  expect(richPasteNodes("")).toEqual([]);
});
test("replacement removes embeds atomically while retaining neighboring Unicode text", () => {
  const parsed = parseRichHtml(
    '<p>א<svg class="fancytext"><text>payload</text></svg>👩🏽‍💻</p>',
    policy,
  );
  const result = replaceRichRange(parsed.root, { from: 1, to: 2 }, [richTextLeaf("e\u0301")], {
    isEmbed: (node) => node.tagName === "svg",
  });
  expect(serializeRichHtml(result.root, policy).html).toBe("<p>אé👩🏽‍💻</p>");
  expect(result.caret).toBe(3);
});
test("a range edit publishes as one structural history step and undo restores the original", () => {
  const state = createRichDocument("<P><b>abc</b></P>", { policy });
  const result = replaceRichRange(state.current.root, { from: 1, to: 2 }, [richTextLeaf("X")]);
  const next = transactRichDocument(
    state,
    {
      baseRevision: 0,
      label: "Replace",
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: state.current.root.childNodes.length,
          children: result.root.childNodes,
        },
      ],
      selection: { anchor: result.caret, focus: result.caret },
    },
    { policy },
  );
  expect(next.current.html).toBe("<p><b>aXc</b></p>");
  expect(next.undo).toHaveLength(1);
  expect(undoRichDocument(next, next.revision).current).toBe(state.current);
});
test("invalid offsets fail before changing document state", () => {
  const parsed = parseRichHtml("abc", policy);
  for (const from of [-1, 4, 0.5, NaN, Infinity])
    expect(() => replaceRichRange(parsed.root, { from, to: 0 }, [])).toThrow(
      "outside document offsets",
    );
  expect(parsed.html).toBe("abc");
});

test("an explicit collapsed boundary stays in its empty container and rejects invalid offsets", () => {
  const parsed = parseRichHtml("<p></p>", policy);
  const paragraph = parsed.root.childNodes[0];
  const inserted = replaceRichRange(
    parsed.root,
    { from: 0, to: 0 },
    [richTextLeaf("x")],
    {},
    "end",
    { node: paragraph, offset: 0 },
  );
  expect(serializeRichHtml(inserted.root, policy).html).toBe("<p>x</p>");
  for (const offset of [-1, 0.5, 1])
    expect(() =>
      replaceRichRange(parsed.root, { from: 0, to: 0 }, [], {}, "end", { node: paragraph, offset }),
    ).toThrow("collapse point does not match");
});
