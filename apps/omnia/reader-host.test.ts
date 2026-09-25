import { expect, test } from "bun:test";
import { articleDocument } from "./article-document.ts";

test("Omnia reader rewrites corpus media as closed keyed resources", () => {
  const article = articleDocument(
    "Lead",
    '<p>Lead</p><figure class="omnia-fig"><img data-omnia-img="plate&amp;one.png"></figure>' +
      "<div class=\"omnia-nation-media\"><img data-omnia-nation='flags/it.svg'></div>",
  );
  expect(article.figures).toEqual([{ key: "figure:0", path: "plate&one.png" }]);
  expect(article.nations).toEqual([{ key: "nation:0", path: "flags/it.svg" }]);
  const kinds = article.document.blocks.map((block) => block.kind);
  expect(kinds.indexOf("embed")).toBeLessThan(kinds.indexOf("image"));
  expect([...article.state]).toEqual([
    ["figure:0", { state: "loading" }],
    ["nation:0", { state: "loading" }],
    ["figure-notice", { state: "hidden" }],
  ]);
});
