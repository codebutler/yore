import { expect, test } from "bun:test";
import { parseRichHtml } from "../platform/renderer/rich-text-html.ts";
import { wordProcessorPolicy } from "../platform/renderer/rich-text-policy.ts";
import { richTextToMarkdown } from "./rich-text-export.ts";

test("Markdown export walks the admitted shared tree, including links and images", () => {
  const { root } = parseRichHtml(
    '<h1>Title</h1><p>A <strong>bold</strong> <a href="https://example.com">link</a></p>' +
      "<ul><li>First</li><li>Second</li></ul>" +
      '<p><img src="img/clipart/star.svg" alt="Star"></p>',
    wordProcessorPolicy(() => false),
  );
  const markdown = richTextToMarkdown(root);
  expect(markdown).toContain("# Title");
  expect(markdown).toContain("A **bold** [link](https://example.com)");
  expect(markdown).toContain("- First\n- Second");
  expect(markdown).toContain("![Star](img/clipart/star.svg)");
});

test("Markdown export keeps a FancyText from the shared tree", () => {
  const { root } = parseRichHtml(
    '<p><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4" class="fancytext"><circle cx="2" cy="2" r="1"></circle></svg></p>',
    wordProcessorPolicy(() => false),
  );
  expect(richTextToMarkdown(root)).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
  expect(richTextToMarkdown(root)).toContain('<circle cx="2" cy="2" r="1"');
});
