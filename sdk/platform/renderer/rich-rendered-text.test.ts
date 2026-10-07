import { expect, test } from "bun:test";
import { parseRichHtml } from "./rich-text-html.ts";
import { richRangeText, richRenderedText } from "./rich-rendered-text.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";

const root = (html: string) =>
  parseRichHtml(
    html,
    wordProcessorPolicy(() => false),
  ).root;
const rendered = (html: string) => richRenderedText(root(html), () => false);

test("rendered text follows innerText's block line breaks and white space", () => {
  expect(rendered("<p>a</p><p>b</p>")).toBe("a\n\nb");
  expect(rendered("<p>a</p><p></p><p>b</p>")).toBe("a\n\nb");
  expect(rendered("<div>a</div><div>b</div>")).toBe("a\nb");
  expect(rendered("<h1>T</h1><div>b</div>")).toBe("T\nb");
  expect(rendered("<div>a</div><p>b</p>")).toBe("a\n\nb");
  expect(rendered("<p>  two   spaces  </p>")).toBe("two spaces");
  expect(rendered("<p>line<br>break</p>")).toBe("line\nbreak");
  expect(rendered("loose<p>block</p>")).toBe("loose\n\nblock");
  expect(rendered("")).toBe("");
});

test("rendered text of Page's lists, quotes, code and rules matches Chromium's innerText", async () => {
  const { PAGE_BLOCKS_FIXTURE } = await import("../../../docs/repros/page-blocks-fixture.ts");
  // Chromium 153's innerText of the fixture in browser Page.
  expect(rendered(PAGE_BLOCKS_FIXTURE)).toBe(
    "Blocks\n\nCentered line\n\nRight line\n\nOne\nTwo\nNested\nNested two\nDeep\nFirst\n" +
      "Second\nInner\nA quoted line\ncode  line\n  second\n\nunder strike x2 x2 link hi\n\n" +
      "Indented paragraph\n\nAfter",
  );
});

test("range text is a DOM Range's toString: text nodes only, no separators", () => {
  const tree = root("<p>Hello <b>Skia</b></p><p>last</p>");
  expect(
    richRangeText(tree, {
      anchor: { path: [0, 0], offset: 2 },
      focus: { path: [1, 0], offset: 2 },
    }),
  ).toBe("llo Skiala");
  // Backward selections read the same text; container boundaries work too.
  expect(
    richRangeText(tree, { anchor: { path: [1], offset: 1 }, focus: { path: [0], offset: 1 } }),
  ).toBe("Skialast");
});
