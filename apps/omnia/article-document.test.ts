import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Excerpts are real disc content (Omnia 1: EB1911, Bartlett, the Boston
// Cooking-School Cook Book, Hone's Every-Day Book, the CIA Factbook).

import { describe, expect, test } from "bun:test";
import { documentText, type Block } from "../../sdk/gui/styled-document.ts";
import { lowerStyledText } from "../../sdk/gui/internal/styled-text-state.ts";
import { articleDocument, xrefHref, xrefTitle } from "./article-document.ts";

const kinds = (blocks: readonly Block[]) => blocks.map((b) => b.kind);
const para = (block: Block) => {
  if (block.kind !== "paragraph") throw new Error(`not a paragraph: ${block.kind}`);
  return block;
};

describe("articleDocument", () => {
  test("EB1911: a figure mid-paragraph splits it; the notice precedes the figure", () => {
    const html =
      '<p><strong>ABACUS</strong> (Gr., a slab; Fr. <em>abaque</em>), in architecture, the upper member (except in one or two exceptional Greek capitals,<figure class="omnia-fig"><img data-omnia-img="EB1911_Abacus_-_Fig._1._Roman_Abacus.png" alt="Fig. 1.—Roman Abacus."><figcaption>Fig. 1.—Roman Abacus.</figcaption></figure> where it is brought to a sharp angle); see <a data-xref="Capital">capital</a>.</p>';
    const article = articleDocument("Abacus", html);
    expect(kinds(article.document.blocks)).toEqual([
      "heading",
      "paragraph",
      "embed",
      "image",
      "paragraph",
    ]);
    expect(article.figures).toEqual([
      { key: "figure:0", path: "EB1911_Abacus_-_Fig._1._Roman_Abacus.png" },
    ]);
    expect(article.figureNoticeKey).toBe("figure-notice");
    expect(article.state.get("figure:0")).toEqual({ state: "loading" });
    expect(article.state.get("figure-notice")).toEqual({ state: "hidden" });
    const image = requiredFixtureValue(article.document.blocks[3], "EB1911 figure block");
    if (image.kind !== "image") throw new Error("Expected the figure block to be an image");
    expect([image.source, image.alt, image.caption?.text]).toEqual([
      "figure:0",
      "Fig. 1.—Roman Abacus.",
      "Fig. 1.—Roman Abacus.",
    ]);
    const first = requiredFixtureValue(
      lowerStyledText(para(article.document.blocks[1]).text).styled,
      "EB1911: a figure mid-paragraph splits it; the notice precedes the figure requires lowerStyledText(para(article.document.blocks[1]).text).styled",
    );
    expect(
      first.ranges.slice(0, 2).map((r) => [first.text.slice(r.start, r.end), r.format]),
    ).toEqual([
      ["ABACUS", { weight: "bold" }],
      ["abaque", { italic: true }],
    ]);
    const last = requiredFixtureValue(
      lowerStyledText(para(article.document.blocks[4]).text).styled,
      "EB1911: a figure mid-paragraph splits it; the notice precedes the figure requires lowerStyledText(para(article.document.blocks[4]).text).styled",
    );
    expect(last.links).toEqual([{ href: xrefHref("Capital") }]);
    const xref = requiredFixtureValue(
      last.ranges.find((r) => r.link === 0),
      "EB1911: a figure mid-paragraph splits it; the notice precedes the figure requires last.ranges.find((r) => r.link === 0)",
    );
    expect(last.text.slice(xref.start, xref.end)).toBe("capital");
    expect(xref.format).toEqual({
      foreground: { token: "accent", opacity: 1 },
      underline: true,
      underlineStyle: "dotted",
    });
  });

  test("xref addresses round-trip", () => {
    expect(xrefTitle(xrefHref("Rome, Ancient"))).toBe("Rome, Ancient");
    expect(xrefTitle("https://example.com")).toBeNull();
  });

  test("Quotations: the quote is larger, the source italic and dim", () => {
    const article = articleDocument(
      "x",
      '<p class="omnia-quote">Ay, marry, is \'t; crowner\'s quest law.</p><p class="omnia-source">— Hamlet. Act v. Sc. 1.</p>',
    );
    const [, quote, source] = article.document.blocks;
    expect(para(quote).spacing).toEqual({ after: 8 });
    expect(lowerStyledText(para(quote).text).styled?.ranges[0].format).toEqual({ scale: 17 / 16 });
    expect(para(source).spacing).toEqual({ after: 0 });
    expect(lowerStyledText(para(source).text).styled?.ranges[0].format).toEqual({
      italic: true,
      foreground: { token: "foreground", opacity: 0.65 },
    });
  });

  test("Cookbook: ingredients are a square-marked list in a callout", () => {
    const article = articleDocument(
      "A Full Course Dinner",
      '<ul class="omnia-ingredients"><li>FIRST COURSE</li><li>1 cup <em>flour</em></li></ul>\n<p>Little Neck Clams or Bluepoints, with brown-bread sandwiches.</p>',
    );
    const callout = requiredFixtureValue(article.document.blocks[1], "Cookbook callout block");
    const method = requiredFixtureValue(article.document.blocks[2], "Cookbook method block");
    expect(callout.kind).toBe("quote");
    if (callout.kind !== "quote") throw new Error("Expected the callout block to be a quote");
    expect(callout.callout).toBe(true);
    const list = requiredFixtureValue(callout.blocks[0], "Cookbook ingredient list");
    if (list.kind !== "list") throw new Error("Expected ingredient block to be a list");
    expect([list.marker, list.items.length]).toEqual(["square", 2]);
    expect(documentText({ blocks: callout.blocks })).toBe("FIRST COURSE\n1 cup flour");
    expect(para(method).text.text).toBe(
      "Little Neck Clams or Bluepoints, with brown-bread sandwiches.",
    );
  });

  test("Chronicle: heads get their space; sup is raised and smaller", () => {
    const article = articleDocument(
      "March 3",
      '<p class="omnia-chronicle-head"><strong>CHRONOLOGY.</strong></p><p>On the 3<sup>d</sup> of March, 1792.</p>',
    );
    const [, head, body] = article.document.blocks;
    expect(para(head).spacing).toEqual({ before: 16, after: 4 });
    const lowered = requiredFixtureValue(
      lowerStyledText(para(body).text).styled,
      "Chronicle: heads get their space; sup is raised and smaller requires lowerStyledText(para(body).text).styled",
    );
    expect(lowered.ranges).toEqual([
      { start: 8, end: 9, format: { baseline: "super", scale: 0.83 } },
    ]);
  });

  test("Factbook: flag and map float beside the profile; escaped markup stays text", () => {
    const article = articleDocument(
      "Afghanistan",
      '<div class="omnia-nation-media"><img class="omnia-flag" data-omnia-nation="flags/af.svg" alt="Flag of Afghanistan"><img class="omnia-locator" data-omnia-nation="maps/af.gif" alt="Locator map of Afghanistan"></div><h2>Introduction</h2><p class="omnia-fb-field"><strong>Background.</strong> &lt;p&gt;Ahmad Shah DURRANI unified the Pashtun tribes.</p>',
    );
    expect(kinds(article.document.blocks)).toEqual([
      "heading",
      "image",
      "image",
      "heading",
      "paragraph",
    ]);
    expect(article.nations.map((n) => n.path)).toEqual(["flags/af.svg", "maps/af.gif"]);
    expect(article.figureNoticeKey).toBeNull();
    const [, flag, map] = article.document.blocks;
    // The flag fits a 134px box; the locator map keeps its height.
    expect(flag.kind === "image" && flag.float).toEqual({ width: 200, maxHeight: 134 });
    expect(map.kind === "image" && map.float).toEqual({ width: 200 });
    expect(para(article.document.blocks[4]).text.text).toBe(
      "Background. <p>Ahmad Shah DURRANI unified the Pashtun tribes.",
    );
  });

  test("entities decode; whitespace between blocks is not a paragraph", () => {
    const article = articleDocument(
      "x",
      "<p>author &amp;c (producer) 164; font&#39;s</p>\n\n<p>two</p>",
    );
    expect(article.document.blocks.slice(1).map((b) => para(b).text.text)).toEqual([
      "author &c (producer) 164; font's",
      "two",
    ]);
  });
});
