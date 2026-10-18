import { expect, test } from "bun:test";
import { isEmptyRichPage } from "./rich-page-placeholder.ts";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";

const empty = (html: string) =>
  isEmptyRichPage(
    parseRichHtml(
      html,
      wordProcessorPolicy(() => true),
    ).root,
  );

test("Page's structural caret paragraph shows a hint, but content removes it", () => {
  expect(empty("")).toBe(true);
  expect(empty("<p></p>")).toBe(true);
  expect(empty("<p><br></p>")).toBe(true);
  expect(empty("<p> </p>")).toBe(false);
  expect(empty("<p>a</p>")).toBe(false);
  expect(empty("<h1></h1>")).toBe(false);
  expect(empty("<p></p><p></p>")).toBe(false);
});
