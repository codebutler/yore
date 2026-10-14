import { expect, test } from "bun:test";
import { richStandaloneHtml } from "./rich-standalone-html.ts";
import { richTextColorAttribute, richTextColorValue } from "./rich-text-color-value.ts";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";

test("a resolved colour keeps the other declarations' priorities, as Chromium writes them", () => {
  const color = richTextColorValue({ rgb: [1, 2, 3], opacity: 1 }).replaceAll('"', "&quot;");
  const root = parseRichHtml(
    `<span style="background-color: yellow !important; color: blue !important" ${richTextColorAttribute}="${color}">x</span>`,
    wordProcessorPolicy(() => false),
  ).root;
  // Chromium, after `style.color = "rgb(1, 2, 3)"` on that span.
  expect(richStandaloneHtml(root, () => [1 / 255, 2 / 255, 3 / 255, 1])).toBe(
    '<span style="background-color: yellow !important; color: rgb(1, 2, 3);">x</span>',
  );
});
