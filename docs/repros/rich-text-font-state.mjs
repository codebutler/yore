// Shared font-emphasis projection versus the existing mounted browser surface.
import { RichTextSurface } from "../../sdk/platform/renderer/dom/rich-text.ts";
import { richTextOptions } from "../../sdk/platform/renderer/dom/rich-text-recipes.ts";
import { parseRichHtml } from "../../sdk/platform/renderer/rich-text-html.ts";
import { richFontRuns } from "../../sdk/gui/internal/rich-text/font-state.ts";
import { buildOffsetMap } from "../../sdk/platform/text-offsets.ts";

export function probeRichFontState() {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:-10000px;top:0;width:600px;height:400px;font:14px 'Times New Roman'";
  document.body.append(host);
  const options = richTextOptions("word-processor", () => false);
  const surface = new RichTextSurface(host, options);
  const isEmbed = (node) =>
    node.nodeType === 1 &&
    (node.matches
      ? node.matches("svg.fancytext,img.clipart")
      : /(?:^|\s)(fancytext|clipart)(?:\s|$)/.test(node.attributes.class ?? ""));
  const fixtures = [
    '<b>A<span style="font-weight:normal">B</span>C</b>',
    '<i>A<span style="font-style:normal">B</span>C</i>',
    '<b><i><span style="font:16px serif">A</span></i></b>',
    '<span style="font-weight:700!important;font:italic 16px serif">A</span>',
    '<span style="font:italic 16px serif;font-style:normal">A</span>',
    '<span style="font:oblique 20deg small-caps 500 condensed 16px/1.4 serif">A</span>',
    '<span style="font-weight:500;font-style:italic"><b style="font-weight:inherit">A</b><b style="font-weight:initial">B</b><b style="font-weight:unset">C</b><b style="font-weight:revert">D</b></span>',
    '<blockquote>A<span style="font-style:initial">B</span></blockquote>',
    '<blockquote style="font-style:revert">A</blockquote>',
    '<span style="font-weight:500;font-style:italic"><b style="font:inherit">A</b><i style="all:initial">B</i></span>',
    "<h1>A</h1><h2>B</h2><table><tr><th>C</th><td>D</td></tr></table>",
    '<p><b>👩🏽‍💻</b><svg class="fancytext"><text>Art</text></svg>א</p><p>z</p>',
  ];
  for (const weight of [1, 50, 100, 349, 350, 549, 550, 749, 750, 900, 950, 1000])
    fixtures.push(
      `<span style="font-weight:${weight}">A<b>B</b><span style="font-weight:lighter">C</span></span>`,
    );
  const failures = [];
  let checks = 0;
  try {
    for (const source of fixtures) {
      surface.setHtml(source);
      const editor = surface.contentHost(),
        map = buildOffsetMap(editor, { isEmbed });
      const browser = [];
      const visit = (node) => {
        if (isEmbed(node)) return;
        if (node.nodeType === 3) {
          const style = getComputedStyle(node.parentElement),
            span = map.spanOf(node);
          for (let i = span.start; i < span.end; i++)
            browser.push([i, Number(style.fontWeight), style.fontStyle]);
        } else for (const child of node.childNodes) visit(child);
      };
      visit(editor);
      const runs = richFontRuns(parseRichHtml(source, options.policy).root, { isEmbed });
      const shared = runs.flatMap((run) =>
        Array.from({ length: run.to - run.from }, (_, i) => [run.from + i, run.weight, run.style]),
      );
      checks++;
      if (JSON.stringify(browser) !== JSON.stringify(shared))
        failures.push({ source, browser, shared });
    }
  } finally {
    surface.dispose();
    host.remove();
  }
  return { checks, failureCount: failures.length, failures };
}
