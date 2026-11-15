import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { PAGE_VOCABULARY } from "./rich-page-vocabulary.ts";
import { normalizeRichPasteHtml } from "./rich-paste-normalize.ts";
import { prepareSkiaRichProfile } from "./skia-rich-profile.ts";

const policy = wordProcessorPolicy(() => false);
const normalize = (source: string) => normalizeRichPasteHtml(source, policy, PAGE_VOCABULARY);

/** Whether the native profile lays `source` out rather than refusing it:
 *  admission runs before any font is resolved, so the first font request
 *  means the tree was admitted. */
async function admitted(source: string): Promise<true | string> {
  const reached = new Error("admitted");
  const text = {
    resolveFontFamily: () => {
      throw reached;
    },
    fontFamilies: () => {
      throw reached;
    },
    fontMetrics: () => {
      throw reached;
    },
    editingLayoutAsync: () => {
      return fixturePromise(() => {
        throw reached;
      });
    },
  };
  try {
    await prepareSkiaRichProfile(
      text,
      parseRichHtml(source, policy).root,
      400,
      { color: () => new Float32Array([0, 0, 0, 1]), icon: () => {} },
      new AbortController().signal,
    );
  } catch (error) {
    return error === reached ? true : String(error);
  }
  return true;
}

// What the big sources put on the clipboard, trimmed to their shapes.
const GOOGLE_DOCS = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1a2b"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:700;font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;">Bold</span><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;vertical-align:super;white-space:pre-wrap;">2</span></p><ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:disc;font-size:11pt;" aria-level="1"><p dir="ltr" role="presentation" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;">item</span></p></li></ul></b>`;
const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0}</style></head><body lang=EN-US><div class=WordSection1><p class=MsoNormal style='margin-bottom:0in;mso-line-height-alt:12.0pt'><b><span style='font-family:"Calibri",sans-serif;mso-ascii-theme-font:minor-latin'>Heading-ish</span></b><o:p></o:p></p><p class=MsoListParagraph style='text-indent:-.25in;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'>·</span><![endif]>Bullet</p></div></body></html>`;
const SHEETS = `<google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;}--></style><table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" style="table-layout:fixed;font-size:10pt;font-family:Arial;width:0px;border-collapse:collapse;border:none" data-sheets-root="1"><colgroup><col width="100"/><col width="100"/></colgroup><tbody><tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;" colspan="2" rowspan="1">Merged</td></tr><tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px;vertical-align:bottom;background-color:#ffff00;" rowspan="2">Tall</td><td style="overflow:hidden;">B2</td></tr><tr><td>B3</td></tr></tbody></table></google-sheets-html-origin>`;
const WEB = `<article class="post"><header><h2 id="t">Title <code>x</code></h2></header><section><p class="lede" style="font-size:18px;letter-spacing:.02em">A <mark>marked</mark> <a href="https://example.com/" class="ext" target="_blank" rel="noopener">link</a>, <ins>new</ins> and <del>old</del>.</p><figure><img src="https://example.com/a.png" alt="a"><figcaption>Caption</figcaption></figure><dl><dt>Term</dt><dd>Definition</dd></dl><table><caption>Totals</caption><tr><th>A</th></tr></table><button>Click</button><svg><circle r="2"/></svg></section></article>`;

test("a paste in the document's vocabulary comes back unchanged", () => {
  const own =
    '<h1>Title</h1><p style="text-align: center">Centred <b>bold</b> <a href="https://example.com/">link</a></p><ul><li>one</li></ul><table><tbody><tr><td colspan="2">wide</td></tr></tbody></table>';
  expect(normalize(own)).toBe(own);
});

test("classes, ids, foreign styles and foreign tags go; what Page can say stays", () => {
  expect(normalize(WEB)).toBe(
    '<div><div><h2>Title <span style="font-family: monospace">x</span></h2></div><div>' +
      '<p style="font-size: 18px">A <span style="background-color: yellow; color: black">marked</span> ' +
      '<a href="https://example.com/">link</a>, <u>new</u> and <s>old</s>.</p>' +
      "<div><div>Caption</div></div><div><div>Term</div>" +
      '<div style="margin-left: 40px">Definition</div></div>' +
      "<p>Totals</p><table><tbody><tr><th>A</th></tr></tbody></table>Click</div></div>",
  );
});

test("Google Docs: its wrapper, line styles and vertical-align become Page's", () => {
  const normalized = normalize(GOOGLE_DOCS);
  expect(normalized).not.toContain("docs-internal-guid");
  expect(normalized).not.toContain("white-space");
  expect(normalized).toContain("font-weight: 700");
  expect(normalized).toContain("<sup><span");
  expect(normalized).toContain("<ul");
});

test("Word: its classes, mso styles and conditional comments go", () => {
  const normalized = normalize(WORD);
  expect(normalized).not.toContain("class=");
  expect(normalized).not.toContain("mso-");
  expect(normalized).toContain("<b><span");
  expect(normalized).toContain("Bullet");
});

test("a spreadsheet keeps its merged cells and fills, and loses its column groups", () => {
  const normalized = normalize(SHEETS);
  expect(normalized).toContain('<td colspan="2" style="font-weight: bold">Merged</td>');
  expect(normalized).toContain('rowspan="2"');
  expect(normalized).toContain("background-color: #ffff00");
  expect(normalized).not.toContain("colgroup");
  expect(normalized).not.toContain("google-sheets");
});

test("every normalized paste is one the native layout admits", async () => {
  for (const source of [GOOGLE_DOCS, WORD, SHEETS, WEB])
    expect(await admitted(normalize(source))).toBe(true);
  // ...and the raw pastes were not.
  for (const source of [GOOGLE_DOCS, WORD, SHEETS, WEB])
    expect(await admitted(source)).not.toBe(true);
});
