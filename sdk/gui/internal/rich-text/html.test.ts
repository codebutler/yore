import { expect, test } from "bun:test";
import { parseRichHtml, type RichHtmlPolicy } from "./html.ts";
import { buildOffsetMap } from "../../../platform/text-offsets.ts";
const policy: RichHtmlPolicy = {
  dropTags: ["script", "iframe", "object", "embed", "template"],
  dropAttrPrefixes: ["on"],
  urlAttrs: ["href", "src", "xlink:href"],
  allowUrl: (_name, value) => value.startsWith("https://") || value.startsWith("#"),
};
test("rich HTML uses HTML fragment repair, decoded text and existing offset boundaries", () => {
  const result = parseRichHtml("<p>A &amp; B<b>bold</p><p>next</b><br>👩🏽‍💻", policy);
  expect(result.html).toBe("<p>A &amp; B<b>bold</b></p><p><b>next</b><br>👩🏽‍💻</p>");
  expect(buildOffsetMap(result.root).text).toBe("A & Bbold\nnext\n👩🏽‍💻\n");
});
test("policy removes elements and URL/event attributes without losing safe SVG namespaces", () => {
  const result = parseRichHtml(
    '<p onclick="bad()"><script>bad()</script><a href="javascript:bad()">safe text</a><svg class="fancytext"><a xlink:href="javascript:bad()"><text>Art</text></a></svg></p>',
    policy,
  );
  expect(result.html).toBe(
    '<p><a>safe text</a><svg class="fancytext"><a><text>Art</text></a></svg></p>',
  );
  const svg = result.root.childNodes[0].childNodes[1];
  expect(svg.namespace).toBe("http://www.w3.org/2000/svg");
  expect(svg.tagName).toBe("svg");
  expect(buildOffsetMap(result.root, { isEmbed: (node) => node === svg }).text).toBe(
    "safe text\ufffc\n",
  );
});
test("dropElement examines original attributes before URL scrubbing", () => {
  const result = parseRichHtml('<img src="bad"><img src="https://example.test/art.png">', {
    ...policy,
    dropElement: (tag, attr) => tag === "img" && !attr("src")?.startsWith("https://"),
  });
  expect(result.html).toBe('<img src="https://example.test/art.png">');
});

test("comments remain represented without contributing offset text", () => {
  const result = parseRichHtml("a<!-- retained -->b", policy);
  expect(result.root.childNodes[1].data).toBe(" retained ");
  expect(result.html).toBe("a<!-- retained -->b");
  expect(buildOffsetMap(result.root).text).toBe("ab");
});
