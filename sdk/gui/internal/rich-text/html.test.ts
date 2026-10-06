import { expect, test } from "bun:test";
import { parseRichHtml, serializeRichHtml, type RichHtmlPolicy } from "./html.ts";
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
    dropElement: (tag, attr) => tag === "IMG" && !attr("src")?.startsWith("https://"),
  });
  expect(result.html).toBe('<img src="https://example.test/art.png">');
});

test("comments remain represented without contributing offset text", () => {
  const result = parseRichHtml("a<!-- retained -->b", policy);
  expect(result.root.childNodes[1].data).toBe(" retained ");
  expect(result.html).toBe("a<!-- retained -->b");
  expect(buildOffsetMap(result.root).text).toBe("ab");
});

test("structural serialization retains foreign attributes, comments and template content", () => {
  const permissive = { ...policy, dropTags: [], urlAttrs: [] };
  for (const html of [
    '<svg viewBox="0 0 10 10" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#art"></use></svg>',
    "<p>a<!-- note -->&nbsp;<b>b</b></p>",
    "<p>body</p><template><p>inert &amp; content</p></template>",
    "<table><tbody><tr><td>A</td><td>B</td></tr></tbody></table>",
  ]) {
    const parsed = parseRichHtml(html, permissive);
    expect(serializeRichHtml(parsed.root, permissive)).toEqual(parsed);
  }
});
test("edited text and attributes are escaped and policy is reapplied", () => {
  const parsed = parseRichHtml('<p><a href="https://example.test/">old</a></p>', policy);
  const paragraph = parsed.root.childNodes[0];
  const link = paragraph.childNodes[0];
  const edited = {
    ...parsed.root,
    childNodes: [
      {
        ...paragraph,
        childNodes: [
          {
            ...link,
            attributes: { href: "javascript:bad()", title: '"<&' },
            childNodes: [{ ...link.childNodes[0], data: "<b>literal & text</b>" }],
          },
        ],
      },
    ],
  };
  const result = serializeRichHtml(edited, policy);
  expect(result.html).toBe(
    '<p><a title="&quot;<&amp;">&lt;b&gt;literal &amp; text&lt;/b&gt;</a></p>',
  );
  expect(buildOffsetMap(result.root).text).toBe("<b>literal & text</b>\n");
  expect(parsed.html).toBe('<p><a href="https://example.test/">old</a></p>');
});

test("new empty templates serialize and malformed model names fail explicitly", () => {
  const permissive = { ...policy, dropTags: [] };
  const parsed = parseRichHtml("<template></template>", permissive, "fragment");
  const template = { ...parsed.root.childNodes[0], templateContent: undefined };
  expect(serializeRichHtml({ ...parsed.root, childNodes: [template] }, permissive).html).toBe(
    "<template></template>",
  );
  for (const tagName of ["p bad", "p\0bad", "p/bad"]) {
    expect(() =>
      serializeRichHtml({ ...parsed.root, childNodes: [{ ...template, tagName }] }, permissive),
    ).toThrow("Invalid rich HTML element name");
  }
});

test("source import matches document-body routing and the existing HTML policy tag case", () => {
  const input =
    '<!doctype html><!--outside--><html><head><title>metadata</title></head><body><p>Body</p><img src="bad"></body></html>';
  const tags: string[] = [];
  const result = parseRichHtml(input, {
    ...policy,
    dropElement(tag) {
      tags.push(tag);
      return tag === "IMG";
    },
  });
  expect(result.html).toBe("<p>Body</p>");
  expect(tags).toEqual(["P", "IMG"]);
  expect(parseRichHtml("<title>metadata</title><p>Body</p>", policy).html).toBe("<p>Body</p>");
  expect(parseRichHtml("<title>metadata</title><p>Body</p>", policy, "fragment").html).toBe(
    "<title>metadata</title><p>Body</p>",
  );
});

test("inert source parsing retains noscript fallback text as DOMParser does", () => {
  expect(parseRichHtml("<noscript><p>fallback</p></noscript><p>Body</p>", policy).html).toBe(
    "<p>fallback</p><p>Body</p>",
  );
  const parsed = parseRichHtml("<p>body</p><noscript><b>fallback</b></noscript>", policy);
  expect(parsed.root.childNodes[1].childNodes[0].tagName).toBe("B");
  expect(serializeRichHtml(parsed.root, policy)).toEqual(parsed);
});

test("shared word-processor policy admits existing artwork and custom links through the codec", async () => {
  const { wordProcessorPolicy } = await import("../../../platform/renderer/rich-text-policy.ts");
  const custom: string[] = [];
  const result = parseRichHtml(
    '<p onclick="bad()"><a href=" javascript:bad()">bad</a><a href=" page:open ">local</a><a href="https://example.test/">web</a><img src="https://example.test/art.svg"><img class="clipart" src="img/clipart/art.svg"><img src="data:image/svg+xml;base64,PHN2Zz4="></p>',
    wordProcessorPolicy((href) => {
      custom.push(href);
      return href.startsWith("page:");
    }),
  );
  expect(result.html).toBe(
    '<p><a>bad</a><a href=" page:open ">local</a><a href="https://example.test/">web</a><img class="clipart" src="img/clipart/art.svg"><img src="data:image/svg+xml;base64,PHN2Zz4="></p>',
  );
  expect(custom).toEqual(["page:open"]);
});

test("custom-link policy failure retains exact identity", async () => {
  const { wordProcessorPolicy } = await import("../../../platform/renderer/rich-text-policy.ts");
  const failure = new Error("link registry retired");
  let caught: unknown;
  try {
    parseRichHtml(
      '<a href="page:open">local</a>',
      wordProcessorPolicy(() => {
        throw failure;
      }),
    );
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
});
