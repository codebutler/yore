import { test, expect } from "bun:test";
import {
  escapeHtml,
  markdownContainsHtml,
  mdToHtml,
  wrapMarkdownHtml,
  ARTICLE_CSS,
  MARKDOWN_CSS,
} from "./markdown.ts";

test("escapeHtml neutralizes markup characters", () => {
  expect(escapeHtml("<script>alert(\"x\" & 'y')</script>")).toBe(
    "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;",
  );
});

test("headings render at the right level", () => {
  expect(mdToHtml("# Title").trim()).toBe("<h1>Title</h1>");
  expect(mdToHtml("### Sub").trim()).toBe("<h3>Sub</h3>");
});

test("paragraphs join wrapped lines and split on blank line", () => {
  expect(mdToHtml("one\ntwo\n\nthree").trim()).toBe("<p>one\ntwo</p>\n<p>three</p>");
});

test("unordered and ordered lists", () => {
  const ul = mdToHtml("- a\n- b");
  expect(ul).toContain("<ul>");
  expect(ul).toContain("<li>a</li>");
  const ol = mdToHtml("1. a\n2. b");
  expect(ol).toContain("<ol>");
  expect(ol).toContain("<li>a</li>");
});

test("inline emphasis, bold, code, links and images", () => {
  const html = mdToHtml("**bold** and *italic* and `code`");
  expect(html).toContain("<strong>bold</strong>");
  expect(html).toContain("<em>italic</em>");
  expect(html).toContain("<code>code</code>");
  expect(mdToHtml("[text](https://example.com)")).toContain(
    '<a href="https://example.com">text</a>',
  );
  expect(mdToHtml("![alt](img.png)")).toContain('<img src="img.png" alt="alt">');
});

// GFM features the old hand-rolled renderer couldn't do — the reason we
// vendored marked.
test("GFM tables", () => {
  const html = mdToHtml("| A | B |\n|---|---|\n| 1 | 2 |");
  expect(html).toContain("<table>");
  expect(html).toContain("<th>A</th>");
  expect(html).toContain("<td>1</td>");
});

test("fenced code blocks escape their contents", () => {
  const html = mdToHtml('```js\nconst x = "<b>";\n```');
  expect(html).toContain("<pre><code");
  expect(html).toContain("const x = &quot;&lt;b&gt;&quot;;");
});

test("blockquotes", () => {
  expect(mdToHtml("> quoted")).toContain("<blockquote>");
});

test("GFM task lists render checkboxes", () => {
  const html = mdToHtml("- [x] done\n- [ ] todo");
  expect(html).toContain('type="checkbox"');
  expect(html).toContain("checked");
});

test("wrapMarkdownHtml produces a full document embedding the body", () => {
  const doc = wrapMarkdownHtml("<p>hi</p>");
  expect(doc).toContain("<!doctype html>");
  expect(doc).toContain("<p>hi</p>");
  expect(doc).toContain("sdk/platform/renderer/dom/styles/theme-colors.css");
  expect(doc).not.toContain("sdk/platform/renderer/dom/styles/tokens.css");
});

// The one copy of the markdown content rules serves both render targets:
// the iframe document (body carries .md-doc) and an in-process WebView (a
// wrapper div carries it — Help, issue #510).
test("MARKDOWN_CSS is container-rooted and composed into the iframe wrapper", () => {
  expect(MARKDOWN_CSS).toContain(".md-doc {");
  expect(MARKDOWN_CSS).not.toContain("body {");
  const doc = wrapMarkdownHtml("<p>hi</p>");
  expect(doc).toContain('<body class="md-doc">');
  expect(doc).toContain(MARKDOWN_CSS);
});

test("a picture that names only its height keeps it", () => {
  // Nothing takes the height from every picture, in a page or an article.
  for (const css of [MARKDOWN_CSS, ARTICLE_CSS])
    expect(css).not.toMatch(/(^|\s)img \{[^}]*height: auto/);
  expect(MARKDOWN_CSS).toContain("img[width], img:not([height]) { height: auto; }");
});

test("HTML reader detection uses tokens, including nested and inline HTML", () => {
  for (const md of [
    '<table><tr><td><img src="shot.png"></td></tr></table>',
    "> <div>quoted HTML</div>",
    "- <div>nested HTML</div>",
    "Text <em>with HTML</em>.",
    '| media |\n|---|\n| <img src="shot.png"> |',
  ])
    expect(markdownContainsHtml(md)).toBe(true);
  for (const md of [
    "![Image](shot.png)",
    "<https://example.com>",
    "<!-- hidden -->",
    '`<img src="shot.png">`',
    "```html\n<table>\n```",
    "\u0026lt;div\u0026gt;",
  ])
    expect(markdownContainsHtml(md)).toBe(false);
});
