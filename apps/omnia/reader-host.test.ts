import { expect, test } from "bun:test";
import { prepareReaderDocument } from "./reader-document.ts";

test("Omnia reader rewrites corpus media as closed keyed resources", () => {
  const document = prepareReaderDocument(
    '<p>Lead</p><figure class="omnia-fig"><img data-omnia-img="plate&amp;one.png"></figure>' +
      "<aside><img data-omnia-nation='flags/it.svg'></aside>",
  );

  expect(document.html).not.toContain("data-omnia-img");
  expect(document.html).not.toContain("data-omnia-nation");
  expect(document.html).toContain('data-yore-resource="figure:0"');
  expect(document.html).toContain('data-yore-resource="nation:0"');
  expect(document.html).toContain('data-yore-resource="figure-notice"');
  expect(document.html.indexOf("omnia-fig-cta")).toBeLessThan(
    document.html.indexOf('<figure class="omnia-fig">'),
  );
  expect(document.resources).toEqual([
    { key: "figure:0", state: "loading" },
    { key: "nation:0", state: "loading" },
    { key: "figure-notice", state: "hidden" },
  ]);
});
