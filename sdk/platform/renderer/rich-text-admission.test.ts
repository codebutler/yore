import { expect, test } from "bun:test";
import { admitRichHtmlTree, parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import type { RichEditingCommand } from "./rich-editing-contract.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { decodeRichTextDocument } from "../../gui/rich-text-codec.ts";
import { RichEditingSession } from "../../gui/internal/rich-text/session.ts";
import { renderFancyText, FANCY_TEXT_STYLES } from "../../lib/internal/fancy-text.ts";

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

test("a style keeps what lays out its own text, however an address is spelled", () => {
  for (const value of [
    `background:url(${web})`,
    `background:u\\72l(${web})`,
    `background:URL/**/("${web}")`,
    `background:image-set("${web}" 1x)`,
    `background-image:url(${web})`,
    `--a:url(${web});background:var(--a)`,
    `list-style:url(${web})`,
    `cursor:url(${web}), auto`,
    `border-image:url(${web}) 1`,
    `content:url(${web})`,
    `font-family:"a" url(${web})`,
  ])
    expect(admit(`<p style='color:red;${value}'>a</p>`)).not.toMatch(/example|url|image/i);
  for (const kept of [
    `margin: 0 0 0 40px; border: none; padding: 0px;`,
    `font-family: "Times New Roman", serif; font-size:12pt`,
    `color: rgb(1, 2, 3); background-color: rgba(0,0,0,.5)`,
    `width:50%;text-indent:2em;vertical-align:super`,
  ]) {
    const source = `<p style="${kept.replaceAll('"', "&quot;")}">a</p>`;
    expect(admit(source)).toBe(source);
  }
});

test("a document's own words, and an older document's plain ones, stay as they are", () => {
  for (const source of [
    `<h1 id="top">A</h1><p class="lede" align="center">b <a href="${web}" target="_blank" rel="noopener">c</a></p>`,
    `<p><a href="mailto:a@example.com">a</a> <a href="#top">b</a> <a href="file:///Home/a.txt">c</a></p>`,
    `<section><dl><dt>a</dt><dd><code>b</code></dd></dl></section>`,
    `<table border="1" cellpadding="4"><colgroup><col width="20"></colgroup><tbody><tr><td valign="top" colspan="2">a</td></tr></tbody></table>`,
    `<ol start="3" type="a"><li value="4">a</li></ol><p>a<!-- b -->c<wbr>d</p>`,
    `<p><img class="clipart" src="img/clipart/star.svg" alt="Star" data-clipart-id="star" style="float: left"></p>`,
    `<p><img class="picture" src="data:image/png;base64,AAAA" alt="a"></p>`,
  ])
    expect(admit(source)).toBe(source);
  for (const address of ["javascript:x()", " java\nscript:x()", "data:text/html,a", "telnet:a"])
    expect(admit(`<a href="${address}">a</a>`)).toBe("<a>a</a>");
});

test("every FancyText stays as it was drawn, and holds nothing that is not drawing", () => {
  for (const { id } of FANCY_TEXT_STYLES) {
    const markup = renderFancyText(`url(a) "javascript:" <&`, id)?.markup ?? "";
    // The policy is the only step between the two.
    const { vocabulary: _, ...asWritten } = policy;
    expect(admit(`<p>${markup}</p>`)).toBe(parseRichHtml(`<p>${markup}</p>`, asWritten).html);
  }
  expect(
    admit(
      `<svg class="fancytext" style="float: left; position: fixed"><defs><path id="p" d="M0 0"></path></defs>` +
        `<a href="javascript:x()"><text>a</text></a><image href="${web}"></image><use href="${web}#a"></use>` +
        `<foreignObject><form></form></foreignObject><animate attributeName="href"></animate>` +
        `<text fill="url(${web}#a)" stroke="url(#g)" onclick="x()" filter="url(${web})"><textPath href="${web}#p">b</textPath></text></svg>`,
    ),
  ).toBe(
    `<svg class="fancytext" style="float: left"><defs><path id="p" d="M0 0"></path></defs>` +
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
