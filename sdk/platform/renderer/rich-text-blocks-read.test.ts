import { expect, test } from "bun:test";
import { richHtmlNodes } from "./rich-html-nodes.ts";
import { parseColor, readRichDocument } from "./rich-text-blocks-read.ts";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";

const nodes = (html: string) =>
  richHtmlNodes(
    parseRichHtml(
      html,
      wordProcessorPolicy(() => false),
    ).root,
  );

test("the content's nodes carry what Node reports", () => {
  const [p] = nodes('<p>A <b>bold</b> <a href="https://example.com/">link</a></p>');
  expect(p.tagName).toBe("P");
  expect(p.nodeValue).toBeNull();
  expect(p.textContent).toBe("A bold link");
  expect(p.children.map((child) => child.tagName)).toEqual(["B", "A"]);
  expect(p.childNodes[0]).toMatchObject({ nodeType: 3, nodeValue: "A ", tagName: "" });
  expect(p.children[1].attrs).toEqual({ href: "https://example.com/" });
  expect(p.outerHTML).toBe('<p>A <b>bold</b> <a href="https://example.com/">link</a></p>');
});

test("blocks read from nodes: headings, lists, quotes, code, rules, tables", () => {
  const blocks = readRichDocument(
    nodes(
      "<h2>Title</h2><p>Some <b>bold</b>, <i>it</i>, " +
        '<span style="color: #336699; font-size: 1.5em">big</span> ' +
        '<span style="background-color: yellow">mark</span></p>' +
        "<ul><li>one</li><li>two</li></ul><blockquote><p>q</p></blockquote>" +
        "<pre>code  kept</pre><hr>" +
        "<table><thead><tr><th>H</th></tr></thead><tbody><tr><td>c</td></tr></tbody></table>",
    ),
  );
  expect(blocks.map((block) => block.kind)).toEqual([
    "heading",
    "paragraph",
    "list",
    "quote",
    "code",
    "rule",
    "table",
  ]);
  const paragraph = blocks[1];
  if (paragraph.kind !== "paragraph") throw new Error("expected a paragraph");
  expect(paragraph.text.text).toBe("Some bold, it, big mark");
  expect(paragraph.text.ranges).toEqual([
    { start: 5, end: 9, format: { weight: "bold" } },
    { start: 11, end: 13, format: { italic: true, fontStyle: undefined } },
    { start: 15, end: 18, format: { foreground: { rgb: [51, 102, 153], opacity: 1 }, scale: 1.5 } },
    { start: 19, end: 23, format: { background: { rgb: [255, 255, 0], opacity: 1 } } },
  ]);
  expect(blocks[4]).toEqual({ kind: "code", text: "code  kept" });
  const table = blocks[6];
  if (table.kind !== "table") throw new Error("expected a table");
  expect(table.header.map((cell) => cell.text)).toEqual(["H"]);
  expect(table.rows.map((row) => row.map((cell) => cell.text))).toEqual([["c"]]);
});

test("embedded art is a picture, not the document's text", () => {
  const blocks = readRichDocument(
    nodes(
      '<p>Text <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" class="fancytext">' +
        "<text>Hi</text></svg> after</p>",
    ),
  );
  // White space collapses per text node, as the browser renderer's reader does.
  expect(blocks).toEqual([
    { kind: "paragraph", text: { text: "Text  after", ranges: [], links: [] } },
  ]);
});

test("colours: theme tokens the editor writes, and any concrete CSS colour", () => {
  expect(parseColor("rgb(var(--c-accent) / 0.5)")).toEqual({ token: "accent", opacity: 0.5 });
  expect(parseColor("var(--bg-window)")).toEqual({ token: "window" });
  expect(parseColor("rgb(1 2 3 / 0.5)")).toEqual({ rgb: [1, 2, 3], opacity: 0.5 });
  expect(parseColor("red")).toEqual({ rgb: [255, 0, 0], opacity: 1 });
  expect(parseColor("inherit")).toBeNull();
});
