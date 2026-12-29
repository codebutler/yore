import { expect, test } from "bun:test";
import { admitRichHtmlTree, parseRichHtml, richInnerHtml } from "./rich-text-html.ts";
import { admittedArtAttribute, admittedElement } from "./rich-text-admission.ts";
import { PAGE_VOCABULARY } from "./rich-page-vocabulary.ts";
import { parseRichStyle } from "./rich-text-style.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import type { RichEditingCommand } from "./rich-editing-contract.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { decodeRichTextDocument } from "../../gui/rich-text-codec.ts";
import { RichEditingSession } from "../../gui/internal/rich-text/session.ts";
import { renderFancyText, FANCY_TEXT_STYLES } from "../../lib/internal/fancy-text.ts";

import styles from "../../../test-fixtures/rich-text/styles.json";

const policy = wordProcessorPolicy((href) => href.startsWith("file:"));
const html = "http://www.w3.org/1999/xhtml";
const svg = "http://www.w3.org/2000/svg";
const admit = (source: string) => parseRichHtml(source, policy).html;
const web = "https://example.com/a";

// What a document may not say: written, and what is left of it.
const refused: readonly [string, string, string][] = [
  ["a form", `<form action="javascript:x()"><button>Read</button></form>`, "<div>Read</div>"],
  ["a button's own address", `<button formaction="javascript:x()">Read</button>`, "Read"],
  ["a drawn link", `<svg><a xlink:href="javascript:x()"><text>Read</text></a></svg>`, "Read"],
  [
    "a link set later",
    `<svg><a href="#"><set attributeName="href" to="javascript:x()"/><text>Read</text></a></svg>`,
    "Read",
  ],
  ["a style's address", `<p style="background:url(${web})">a</p>`, "<p>a</p>"],
  ["a film", `<p>a<video src="${web}" autoplay></video></p>`, "<p>a</p>"],
  ["a drawn picture", `<p>a<svg><image href="${web}"/></svg></p>`, "<p>a</p>"],
  ["a picture as a button", `<p>a<input type="image" src="${web}"></p>`, "<p>a</p>"],
  [
    "a choice of pictures",
    `<p>a<picture><source srcset="${web}"><img src="img/clipart/star.svg"></picture></p>`,
    "<p>a</p>",
  ],
  [
    "a picture's other sizes",
    `<img src="img/clipart/star.svg" srcset="${web}">`,
    `<img src="img/clipart/star.svg">`,
  ],
  ["mathematics", `<p>a<math href="${web}"><mi>x</mi></math></p>`, "<p>ax</p>"],
  ["an element of the desktop's", `<yore-window open><b>a</b></yore-window>`, "<b>a</b>"],
  [
    "a panel that opens",
    `<details open><summary>a</summary>b</details>`,
    "<div><div>a</div>b</div>",
  ],
  ["what covers the window", `<p style="position:fixed;inset:0">a</p>`, "<p>a</p>"],
  ["an editable island", `<p contenteditable tabindex="0" autofocus>a</p>`, "<p>a</p>"],
  [
    "the desktop's glyphs",
    `<span class="px-icon px-lock note">a</span>`,
    `<span class="note">a</span>`,
  ],
  [
    "a table's picture",
    `<table background="${web}"><tbody></tbody></table>`,
    "<table><tbody></tbody></table>",
  ],
  ["a quote's source", `<blockquote cite="${web}">a</blockquote>`, "<blockquote>a</blockquote>"],
];
for (const [name, written, left] of refused)
  test(`a document has no place for ${name}`, () => {
    expect(admit(written)).toBe(left);
  });

// Written as a browser reads them too: line ends, form feeds and nulls inside
// a string, escapes in a name, a declaration that breaks off.
test("a style holds what was read of it, and never an address", () => {
  for (const written of styles.refused) {
    const root = parseRichHtml("<p>a</p>", policy).root;
    const tree = {
      ...root,
      childNodes: root.childNodes.map((one) => ({ ...one, attributes: { style: written } })),
    };
    const left = admitRichHtmlTree(tree, policy).root.childNodes[0]?.attributes.style ?? "";
    // A string on its own is only words: no function is left to read it.
    expect(left.replace(/"(?:[^"\\]|\\.)*"/gu, '""'), written).not.toMatch(
      /example|url|image-set|src|expression|position|scale/iu,
    );
    expect(left, written).not.toMatch(/[\p{Cc}{}@]/u);
  }
});

test("a plain style keeps its meaning, and reads the same the second time", () => {
  const shape = (style: string) =>
    parseRichStyle(style).map(({ property, value, important }) =>
      [property, value.replace(/\s*,\s*/gu, ",").trim(), String(important)].join("|"),
    );
  for (const written of styles.kept) {
    const quoted = written.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
    const first = parseRichHtml(`<p style="${quoted}">a</p>`, policy);
    const left = first.root.childNodes[0]?.attributes.style ?? "";
    expect(shape(left), written).toEqual(shape(written));
    expect(admit(first.html), written).toBe(first.html);
  }
});

test("a document's own words, and an older document's plain ones, stay as they are", () => {
  for (const source of [
    `<h1 id="top">A</h1><p class="lede" align="center">b <a href="${web}" target="_blank" rel="noopener">c</a></p>`,
    `<p><a href="mailto:a@example.com">a</a> <a href="#top">b</a> <a href="file:///Home/a.txt">c</a></p>`,
    `<section><dl><dt>a</dt><dd><code>b</code></dd></dl></section>`,
    `<table border="1" cellpadding="4"><colgroup><col width="20"></colgroup><tbody><tr><td valign="top" colspan="2">a</td></tr></tbody></table>`,
    `<ol start="3" type="a"><li value="4">a</li></ol><p>a<wbr>d</p>`,
    `<p><img class="clipart" src="img/clipart/star.svg" alt="Star" data-clipart-id="star" style="float:left"></p>`,
    `<p><img class="picture" src="data:image/png;base64,AAAA" alt="a"></p>`,
  ])
    expect(admit(source)).toBe(source);
  for (const address of ["javascript:x()", " java\nscript:x()", "data:text/html,a", "telnet:a"])
    expect(admit(`<a href="${address}">a</a>`)).toBe("<a>a</a>");
});

test("every FancyText stays as it was drawn, and holds nothing that is not drawing", () => {
  for (const { id } of FANCY_TEXT_STYLES) {
    const markup = renderFancyText(`url(a) "javascript:" <&`, id)?.markup ?? "";
    // The list is the only step between the two; a font's names lose their spaces.
    const { vocabulary: _, ...asWritten } = policy;
    const drawn = parseRichHtml(`<p>${markup}</p>`, asWritten).html;
    const names = /font-family="[^"]*"/gu;
    expect(admit(`<p>${markup}</p>`)).toBe(
      drawn.replace(names, (written) => written.replaceAll(", ", ",")),
    );
  }
  expect(
    admit(
      `<svg class="fancytext" style="float: left; position: fixed"><defs><path id="p" d="M0 0"></path></defs>` +
        `<a href="javascript:x()"><text>a</text></a><image href="${web}"></image><use href="${web}#a"></use>` +
        `<foreignObject><form></form></foreignObject><animate attributeName="href"></animate>` +
        `<text fill="url(${web}#a)" stroke="url(#g)" onclick="x()" filter="url(${web})"><textPath href="${web}#p">b</textPath></text></svg>`,
    ),
  ).toBe(
    `<svg class="fancytext" style="float:left"><defs><path id="p" d="M0 0"></path></defs>` +
      `<text stroke="url(#g)"><textPath>b</textPath></text></svg>`,
  );
});

const node = (over: Partial<RichTextTreeNode>): RichTextTreeNode => ({
  nodeType: 1,
  tagName: "P",
  namespace: html,
  attributes: {},
  childNodes: [],
  ...over,
});
const words = (data: string) => node({ nodeType: 3, tagName: undefined, namespace: null, data });
const fragment = (...childNodes: RichTextTreeNode[]) =>
  node({ nodeType: 11, tagName: undefined, namespace: null, childNodes });

test("art names only what is inside it, however the value is spelled", () => {
  const left = (name: string, value: string) => admittedArtAttribute(name, value, PAGE_VOCABULARY);
  for (const value of [
    `url(${web}#g)`,
    `u\\72l(${web})`,
    `url("#g") url(${web})`,
    `src("${web}")`,
    `"a\n" url(${web})`,
    `red/**/url(${web})`,
  ])
    for (const name of ["fill", "stroke", "font-family"]) expect(left(name, value)).toBeNull();
  expect(left("fill", ' url("#g") ')).toBe("url(#g)");
  expect(left("transform", "rotate(3 1,2) skewX(-4)")).toBe("rotate(3 1,2) skewX(-4)");
  expect(left("transform", `rotate(3) url(${web})`)).toBeNull();
  expect(left("d", `M0 0 url(${web})`)).toBeNull();
  expect(left("xmlns:xlink", web)).toBeNull();
});

test("a comment is no part of a document, whichever way it comes", () => {
  const comment = (data: string) =>
    node({ nodeType: 8, tagName: undefined, namespace: null, data });
  const broken = "--><img src=x onerror=x()><!--";
  const art = { tagName: "svg", namespace: svg, attributes: { class: "fancytext" } };
  const tree = fragment(
    comment(broken),
    node({ childNodes: [words("a"), comment(broken), words("b")] }),
    node({ ...art, childNodes: [comment(broken)] }),
  );
  const { html: left, root } = admitRichHtmlTree(tree, policy);
  expect(left).toBe('<p>ab</p><svg class="fancytext"></svg>');
  expect(root.childNodes[0]?.childNodes).toHaveLength(1);
  // Nor in what an editing step or the clipboard writes out of a tree.
  expect(richInnerHtml(tree)).not.toContain("onerror");
  expect(admit("<!-- a --><p>b<!-- c -->d</p>")).toBe("<p>bd</p>");
});

test("a tree that no parser made is refused, or read as what it says", () => {
  const children = [node({ tagName: "FORM", childNodes: [words("a")] })];
  for (const bad of [
    node({ nodeType: 7, data: "x" }),
    node({ nodeType: 10 }),
    fragment(...children),
    node({ tagName: "#text", namespace: svg, childNodes: children }),
    node({ tagName: "#comment", childNodes: children }),
    node({ tagName: "p\u000cq" }),
  ])
    expect(() => admitRichHtmlTree(fragment(bad), policy)).toThrow();
  // Raw text elements write their words as they are: none is kept.
  for (const tagName of ["STYLE", "SCRIPT", "XMP", "IFRAME", "NOEMBED", "NOFRAMES", "PLAINTEXT"])
    for (const namespace of [html, svg])
      expect(
        admitRichHtmlTree(
          fragment(node({ tagName, namespace, childNodes: [words("<img src=x onerror=x()>")] })),
          policy,
        ).html,
      ).not.toContain("<");
});

test("a tree is held to the same words, however it spells them", () => {
  const spelled = fragment(
    node({
      attributes: { ONCLICK: "x()", Style: "position:fixed", HREF: web },
      childNodes: [words("a")],
    }),
    node({ tagName: "form", attributes: { action: "javascript:x()" }, childNodes: [words("b")] }),
    node({
      tagName: "A",
      attributes: { "xlink:href": "javascript:x()" },
      attributeNamespaces: { "xlink:href": "http://www.w3.org/1999/xlink" },
      childNodes: [words("c")],
    }),
    node({
      tagName: "a",
      namespace: svg,
      attributes: { href: "javascript:x()" },
      childNodes: [words("d")],
    }),
    node({ tagName: "script", namespace: svg, childNodes: [words("e")] }),
    node({ tagName: "P", namespace: "urn:other", childNodes: [words("f")] }),
  );
  expect(admitRichHtmlTree(spelled, policy).html).toBe("<p>a</p><div>b</div><a>c</a>df");
});

test("every way into a document goes through the list", () => {
  const written = `<form action="javascript:x()"><button>b</button></form>`;
  // As somebody who made the file or the session by hand would send it.
  const { vocabulary: _, ...anything } = policy;
  const tree = parseRichHtml(written, anything).root;
  const file =
    "YORE-RICH-TEXT\n" + JSON.stringify({ format: "yore.rich-text-tree", version: 1, root: tree });
  expect(decodeRichTextDocument(written, policy).html).toBe("<div>b</div>");
  expect(decodeRichTextDocument(file, policy).html).toBe("<div>b</div>");

  const at = { from: 1, to: 1 };
  const ways: readonly RichEditingCommand[] = [
    { type: "load-document", source: written },
    { type: "load-tree", root: tree },
    { type: "receive-document", source: written },
    { type: "receive-tree", root: tree },
    { type: "paste", content: { type: "html", html: written } },
    { type: "insert-inline", html: written, range: at },
  ];
  for (const command of ways) {
    const session = new RichEditingSession("<p>a</p>", { policy });
    const { session: id, state } = session.snapshot();
    const after = session.apply({ session: id, baseRevision: state.revision, command }).document
      .current.html;
    expect(after, command.type).toContain("b");
    expect(after, command.type).not.toMatch(/form|button/);
  }
});

/** The elements and attributes of a tree, as they are named. */
function namesOf(node: RichTextTreeNode): string[] {
  return [
    ...(node.nodeType === 1
      ? [node.tagName ?? "", ...Object.keys(node.attributes).map((name) => `@${name}`)]
      : []),
    ...node.childNodes.flatMap(namesOf),
  ];
}
test("what a tree is written as reads, with no rules at all, as the tree it is", () => {
  const none = { dropTags: [], dropAttrPrefixes: [], urlAttrs: [], allowUrl: () => true };
  const letters = ["\u017f", "\u0131", "\u0130", "\u212a", "\ufb01", "\ufb06"];
  const spelled = ["small", "strike", "aside", "figure", "blockquote", "main", "script", "style"];
  // Every name with each of its letters, or pairs, written as a look-alike.
  const names = spelled.flatMap((name) =>
    letters.flatMap((letter) =>
      Array.from({ length: name.length }, (_, at) => at).flatMap((at) =>
        [1, 2].map((size) => name.slice(0, at) + letter + name.slice(at + size)),
      ),
    ),
  );
  for (const name of names) {
    const tree = fragment(
      node({
        tagName: "DIV",
        childNodes: [
          words("a"),
          node({ tagName: name, attributes: { title: "t" }, childNodes: [words("b")] }),
        ],
      }),
    );
    if (!/^[a-z]/u.test(name)) {
      expect(() => admitRichHtmlTree(tree, policy)).toThrow("Invalid rich HTML element name");
      continue;
    }
    const admitted = admitRichHtmlTree(tree, policy);
    const written = namesOf(parseRichHtml(admitted.html, none, "fragment").root);
    expect(written).toEqual(namesOf(admitted.root));
    expect(admitted.html).toMatch(/^[ -~]*$/u);
    for (const said of written.filter((one) => !one.startsWith("@")))
      expect(admittedElement(said, PAGE_VOCABULARY)).toBe("keep");
  }
});

test("only art's own names have a namespace, each its own", () => {
  const xlink = "http://www.w3.org/1999/xlink";
  const xmlns = "http://www.w3.org/2000/xmlns/";
  const xml = "http://www.w3.org/XML/1998/namespace";
  const names = ["xlink:href", "xmlns", "xmlns:xlink", "fill", "width", "id", "class", "style"];
  const values: Record<string, string> = {
    "xlink:href": "#a",
    xmlns: svg,
    "xmlns:xlink": xlink,
    fill: "red",
    width: "1",
    id: "a",
    class: "fancytext",
    style: "color:red",
  };
  const own: Record<string, string> = { "xlink:href": xlink, xmlns, "xmlns:xlink": xmlns };
  for (const given of [undefined, xlink, xmlns, xml, svg, html, "x"])
    for (const name of names) {
      const { root } = admitRichHtmlTree(
        fragment(
          node({
            tagName: "svg",
            namespace: svg,
            attributes: { class: "fancytext" },
            childNodes: [
              node({
                tagName: "path",
                namespace: svg,
                attributes: { [name]: values[name] },
                attributeNamespaces: given === undefined ? {} : { [name]: given },
              }),
            ],
          }),
        ),
        policy,
      );
      const path = root.childNodes[0]?.childNodes[0];
      expect(path?.attributes).toEqual({ [name]: values[name] });
      expect(path?.attributeNamespaces).toEqual(name in own ? { [name]: own[name] } : {});
    }
});

test("an older document keeps its shadows, its columns and how faint its words are", () => {
  for (const style of [
    "opacity:.5",
    "text-shadow:1px 1px 2px red",
    "column-count:2;column-gap:1em;column-rule:1px solid red",
    "columns:2 10em;column-fill:balance;column-span:all",
  ])
    expect(admit(`<p style="${style}">a</p>`)).toBe(`<p style="${style}">a</p>`);
  expect(admit(`<p style="text-shadow:1px 1px url(${web})">a</p>`)).toBe("<p>a</p>");
});
