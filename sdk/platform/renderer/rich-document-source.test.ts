import { expect, test } from "bun:test";
import { parseRichHtml } from "../../gui/internal/rich-text/html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { richBlockFlow } from "./rich-block-flow.ts";
import { RichDocumentSource } from "./rich-document-source.ts";

const embed = (node: { tagName?: string }) => node.tagName === "IMG" || node.tagName === "svg";
function source(html: string) {
  const root = parseRichHtml(
    html,
    wordProcessorPolicy(() => false),
  ).root;
  return { root, index: new RichDocumentSource(richBlockFlow(root, embed), embed) };
}

test("document source round trips nested and empty paragraph identities", () => {
  const { root, index } = source("<p>A<b>β</b></p><blockquote><p></p><p>B</p></blockquote><p></p>");
  const before = JSON.stringify(root);
  expect(index.paragraphs.map((value) => value.source.text)).toEqual(["Aβ", "", "B", ""]);
  for (let block = 0; block < index.paragraphs.length; block++)
    for (let offset = 0; offset <= index.paragraphs[block].source.text.length; offset++)
      for (const affinity of [-1, 1] as const)
        expect(index.position(index.point({ block, offset }, affinity), affinity)).toEqual({
          block,
          offset,
        });
  expect(index.point({ block: 1, offset: 0 })).toEqual({ path: [1, 0], offset: 0 });
  expect(index.point({ block: 3, offset: 0 })).toEqual({ path: [2], offset: 0 });
  expect(JSON.stringify(root)).toBe(before);
});

test("structural boundaries choose adjacent blocks by affinity without flattening empties", () => {
  const { index } = source("<p>A</p><blockquote><p></p><p>B</p></blockquote><p></p>");
  expect(index.position({ path: [], offset: 0 })).toEqual({ block: 0, offset: 0 });
  expect(index.position({ path: [], offset: 1 }, 1)).toEqual({ block: 1, offset: 0 });
  expect(index.position({ path: [], offset: 1 }, -1)).toEqual({ block: 0, offset: 1 });
  expect(index.position({ path: [], offset: 2 }, 1)).toEqual({ block: 3, offset: 0 });
  expect(index.position({ path: [], offset: 2 }, -1)).toEqual({ block: 2, offset: 1 });
  expect(index.position({ path: [], offset: 3 })).toEqual({ block: 3, offset: 0 });
  expect(index.compare({ path: [1, 0], offset: 0 }, { path: [2], offset: 0 })).toBe(-1);
});

test("anonymous inline slices retain their original parent boundaries", () => {
  const { index } = source("before<p>middle</p>after");
  expect(index.position({ path: [], offset: 1 })).toEqual({ block: 0, offset: 6 });
  expect(index.position({ path: [1, 0], offset: 2 })).toEqual({ block: 1, offset: 2 });
  expect(index.position({ path: [], offset: 2 })).toEqual({ block: 2, offset: 0 });
  expect(index.position({ path: [2], offset: 5 })).toEqual({ block: 2, offset: 5 });
});

test("invalid and atomic interior boundaries cannot silently become nearby carets", () => {
  const { index } = source('<p>a<img src="/img/clipart/a.svg"><!--c--><br>b</p>');
  for (const child of [1, 2, 3])
    expect(() => index.position({ path: [0, child], offset: 0 })).toThrow();
  expect(() => index.position({ path: [10], offset: 0 })).toThrow("path is invalid");
  expect(() => index.position({ path: [], offset: -1 })).toThrow("boundary is invalid");
  expect(() => index.point({ block: 10, offset: 0 })).toThrow("outside the document");
  expect(() => index.point({ block: 0, offset: 100 })).toThrow("outside this paragraph");
});
