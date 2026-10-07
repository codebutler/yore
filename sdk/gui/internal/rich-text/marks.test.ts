import { richFontRuns } from "./font-state.ts";
import { expect, test } from "bun:test";
import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import {
  parseRichHtml,
  serializeRichHtml,
  type RichHtmlPolicy,
} from "../../../platform/renderer/rich-text-html.ts";
import { setRichInlineMark, type RichInlineMark } from "./marks.ts";
import {
  createRichDocument,
  markRichDocument,
  transactRichDocument,
  undoRichDocument,
} from "./document.ts";
const policy: RichHtmlPolicy = {
  dropTags: ["script"],
  dropAttrPrefixes: ["on"],
  urlAttrs: [],
  allowUrl: () => true,
};
const format = (
  source: string,
  from: number,
  to: number,
  mark: RichInlineMark,
  enabled: boolean,
) => {
  const original = parseRichHtml(source, policy);
  const root = setRichInlineMark(original.root, { from, to }, mark, enabled);
  expect(buildOffsetMap(root).text).toBe(buildOffsetMap(original.root).text);
  expect(serializeRichHtml(original.root, policy).html).toBe(original.html);
  return serializeRichHtml(root, policy).html;
};
test("applying a semantic mark preserves link and nested formatting attributes", () => {
  expect(format('<p><a href="https://example.test/">abcd</a></p>', 1, 3, "bold", true)).toBe(
    '<p><a href="https://example.test/">a<b>bc</b>d</a></p>',
  );
  expect(format("<p><em>abcd</em></p>", 1, 3, "underline", true)).toBe(
    "<p><em>a<u>bc</u>d</em></p>",
  );
});
test("removing part of a mark splits its ancestors and retains other marks", () => {
  expect(format("<p><strong>a<em>bc</em>d</strong></p>", 1, 3, "bold", false)).toBe(
    "<p><strong>a</strong><em>bc</em><strong>d</strong></p>",
  );
  expect(format("<p><b><i>abcd</i></b></p>", 1, 3, "bold", false)).toBe(
    "<p><b><i>a</i></b><i>bc</i><b><i>d</i></b></p>",
  );
});
test("removal preserves authored attributes without duplicating IDs", () => {
  expect(format('<p><b id="bookmark" title="note">abcd</b></p>', 1, 3, "bold", false)).toBe(
    '<p><b id="bookmark" title="note">a</b><span title="note">bc</span><b title="note">d</b></p>',
  );
  expect(format('<p><b id="bookmark">abcd</b></p>', 0, 4, "bold", false)).toBe(
    '<p><span id="bookmark">abcd</span></p>',
  );
});
test("mark operations retain block boundaries and respect reversed ranges", () => {
  expect(format("<p>ab</p><p>cd</p>", 4, 1, "italic", true)).toBe(
    "<p>a<i>b</i></p><p><i>c</i>d</p>",
  );
  expect(format("<ul><li><u>ab</u></li><li><u>cd</u></li></ul>", 1, 4, "underline", false)).toBe(
    "<ul><li><u>a</u>b</li><li>c<u>d</u></li></ul>",
  );
});
test("semantic subscript and superscript exclude each other only in the selected text", () => {
  expect(format("<p><sup>abcd</sup></p>", 1, 3, "subscript", true)).toBe(
    "<p><sup>a</sup><sub>bc</sub><sup>d</sup></p>",
  );
  expect(format("<p><sub>abcd</sub></p>", 1, 3, "superscript", true)).toBe(
    "<p><sub>a</sub><sup>bc</sup><sub>d</sub></p>",
  );
});
test("atomic artwork is opaque and a no-op keeps the existing tree identity", () => {
  const parsed = parseRichHtml('<p>A<svg class="fancytext"><text>Art</text></svg>B</p>', policy);
  const options = { isEmbed: (node: { tagName?: string }) => node.tagName === "svg" };
  const result = setRichInlineMark(parsed.root, { from: 0, to: 3 }, "bold", true, options);
  expect(serializeRichHtml(result, policy).html).toBe(
    '<p><b>A</b><svg class="fancytext"><text>Art</text></svg><b>B</b></p>',
  );
  expect(buildOffsetMap(result, options).text).toBe("A\ufffcB\n");
  expect(setRichInlineMark(parsed.root, { from: 1, to: 2 }, "bold", true, options)).toBe(
    parsed.root,
  );
  expect(setRichInlineMark(parsed.root, { from: 0, to: 1 }, "bold", false, options)).toBe(
    parsed.root,
  );
  expect(setRichInlineMark(parsed.root, { from: 1, to: 1 }, "bold", true, options)).toBe(
    parsed.root,
  );
});
test("formatting publishes one undo step with the original directional selection", () => {
  const state = createRichDocument("<P>אé👩🏽‍💻</P>", { policy });
  const selection = { anchor: 3, focus: 1 };
  const root = setRichInlineMark(state.current.root, { from: 1, to: 3 }, "strikeThrough", true);
  const next = transactRichDocument(
    state,
    {
      baseRevision: 0,
      label: "Strikethrough",
      edits: [{ type: "children", path: [], from: 0, to: 1, children: root.childNodes }],
      selection,
    },
    { policy },
  );
  expect(next.current.html).toBe("<p>א<s>é</s>👩🏽‍💻</p>");
  expect(next.current.selection).toEqual(selection);
  expect(next.undo).toHaveLength(1);
  expect(undoRichDocument(next, next.revision).current.source).toBe("<P>אé👩🏽‍💻</P>");
});

test("opposite-mark removal over atomic-only content is a stable no-op", () => {
  const parsed = parseRichHtml('<sup><svg class="fancytext"><text>Art</text></svg></sup>', policy);
  const options = { isEmbed: (node: { tagName?: string }) => node.tagName === "svg" };
  expect(setRichInlineMark(parsed.root, { from: 0, to: 1 }, "subscript", true, options)).toBe(
    parsed.root,
  );
});
test("imported inline wrappers around blocks never split a block to remove a mark", () => {
  const parsed = parseRichHtml("<b><p>abcd</p></b>", policy);
  expect(
    serializeRichHtml(setRichInlineMark(parsed.root, { from: 0, to: 4 }, "bold", false), policy)
      .html,
  ).toBe("<p>abcd</p>");
  expect(() => setRichInlineMark(parsed.root, { from: 1, to: 3 }, "bold", false)).toThrow(
    "requires block normalization",
  );
  expect(parsed.html).toBe("<b><p>abcd</p></b>");
});

test("document font formatting overrides inherited CSS only inside the requested range", () => {
  const source =
    '<p style="font-weight:700"><a id="link" href="https://example.test/"><i>abcd</i></a></p>';
  const before = createRichDocument(source, { policy });
  const after = markRichDocument(
    before,
    { baseRevision: 0, label: "Bold", mark: "bold", enabled: false, range: { from: 1, to: 3 } },
    { policy },
  );
  expect(richFontRuns(after.current.root).map((run) => [run.weight, run.style])).toEqual([
    [700, "italic"],
    [400, "italic"],
    [700, "italic"],
  ]);
  expect(after.current.html.match(/id="link"/g)).toHaveLength(1);
  expect(after.current.html).toContain('href="https://example.test/"');
  expect(buildOffsetMap(after.current.root).text).toBe("abcd\n");
  expect(after.undo).toHaveLength(1);
  expect(undoRichDocument(after, after.revision).current.source).toBe(source);
});
test("document font commands handle CSS resets and unresolved inherited values", () => {
  for (const [source, mark, enabled, expected] of [
    ['<b><span style="font-weight:normal">ab</span></b>', "bold", true, 700],
    ['<span style="font-weight:var(--weight)">ab</span>', "bold", false, 400],
    ['<i style="font-style:italic!important">ab</i>', "italic", false, "normal"],
  ] as const) {
    const before = createRichDocument(source, { policy });
    const after = markRichDocument(
      before,
      { baseRevision: 0, label: mark, mark, enabled, range: { from: 0, to: 2 } },
      { policy },
    );
    const [run] = richFontRuns(after.current.root);
    expect(mark === "bold" ? run.weight : run.style).toBe(expected);
    expect(after.undo).toHaveLength(1);
    expect(undoRichDocument(after, after.revision).current.source).toBe(source);
  }
});

test("already satisfied font commands preserve exact source, weight and redo", () => {
  for (const [source, mark, enabled] of [
    ['<P style="font-weight:700">ab</P>', "bold", true],
    ['<B style="font-weight:normal">ab</B>', "bold", false],
    ['<P style="font-style:oblique">ab</P>', "italic", true],
  ] as const) {
    const before = createRichDocument(source, { policy });
    const command = {
      baseRevision: before.revision,
      label: mark,
      mark,
      enabled,
      range: { from: 0, to: 2 },
    };
    const after = markRichDocument(before, command, { policy });
    expect(after.current.source).toBe(source);
    expect(after.current.root).toBe(before.current.root);
    expect(after.undo).toBe(before.undo);
    const changed = markRichDocument(before, { ...command, enabled: !enabled }, { policy });
    const undone = undoRichDocument(changed, changed.revision);
    const repeated = markRichDocument(
      undone,
      { ...command, baseRevision: undone.revision },
      { policy },
    );
    expect(repeated.redo).toBe(undone.redo);
    expect(repeated.current.source).toBe(source);
  }
});
test("bold across a mixed range preserves already bold CSS weight", () => {
  const before = createRichDocument('<p><span style="font-weight:700">ab</span>cd</p>', { policy });
  const after = markRichDocument(
    before,
    { baseRevision: 0, label: "Bold", mark: "bold", enabled: true, range: { from: 0, to: 4 } },
    { policy },
  );
  expect(richFontRuns(after.current.root).map((run) => run.weight)).toEqual([700, 700]);
  expect(after.current.html).toBe('<p><span style="font-weight:700">ab</span><b>cd</b></p>');
});

test("CSS decoration priority preserves unselected runs and repeated removal is a no-op", () => {
  const source =
    '<span style="text-decoration:underline line-through !important;text-decoration-line:none">abcd</span>';
  const state = createRichDocument(source, { policy });
  const request = {
    baseRevision: state.revision,
    label: "Underline",
    mark: "underline" as const,
    enabled: false,
    range: { from: 1, to: 3 },
  };
  const changed = markRichDocument(state, request, { policy });
  expect(changed.current.html).toContain(
    'text-decoration-line: line-through !important">bc</span>',
  );
  expect(
    markRichDocument(changed, { ...request, baseRevision: changed.revision }, { policy }),
  ).toBe(changed);
  expect(undoRichDocument(changed, changed.revision).current.source).toBe(source);
});

test("partial paragraph decoration removal retains the block and redistributes only the removed line", () => {
  const source =
    '<p id="paragraph" style="text-decoration:underline line-through wavy red"><b id="strong">abcd</b></p>';
  const state = createRichDocument(source, { policy });
  const selected = transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: "Selection",
      edits: [],
      selection: { anchor: 3, focus: 1 },
    },
    { policy },
  );
  const changed = markRichDocument(
    selected,
    {
      baseRevision: selected.revision,
      label: "Underline",
      mark: "underline",
      enabled: false,
      range: { from: 1, to: 3 },
    },
    { policy },
  );
  expect(changed.current.root.childNodes).toHaveLength(1);
  const paragraph = changed.current.root.childNodes[0];
  expect(paragraph.tagName).toBe("P");
  expect(paragraph.attributes.id).toBe("paragraph");
  expect(paragraph.attributes.style).toContain("text-decoration-line: line-through");
  expect(paragraph.childNodes.map((node) => node.tagName)).toEqual(["SPAN", "B", "SPAN"]);
  expect(paragraph.childNodes[0].attributes.style).toContain(
    "text-decoration-line: underline !important",
  );
  expect(changed.current.html.match(/id="strong"/g)).toHaveLength(1);
  expect(changed.current.selection).toEqual({ anchor: 3, focus: 1 });
  expect(changed.undo).toHaveLength(1);
  expect(undoRichDocument(changed, changed.revision).current.source).toBe(source);
});

test("unsupported block paint resets fail before publication", () => {
  const source = '<p style="all:initial;text-decoration:underline">abcd</p>';
  const state = createRichDocument(source, { policy });
  expect(() =>
    markRichDocument(
      state,
      {
        baseRevision: state.revision,
        label: "Underline",
        mark: "underline",
        enabled: false,
        range: { from: 1, to: 3 },
      },
      { policy },
    ),
  ).toThrow("does not yet resolve all resets");
  expect(state.current.source).toBe(source);
  expect(state.undo).toHaveLength(0);
});
