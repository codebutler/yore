import { expect, test } from "bun:test";
import { parseRichHtml } from "../../../platform/renderer/rich-text-html.ts";
import { richFontAtPoint, richFontRuns } from "./font-state.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
import {
  expandRichFontDeclarations,
  parseRichStyle,
  resolveRichFontEmphasis,
} from "../../../platform/renderer/rich-text-style.ts";
const policy = wordProcessorPolicy(() => false);
const runs = (html: string) => richFontRuns(parseRichHtml(html, policy).root);

test("semantic tags inherit and inline normal resets bold and italic", () => {
  expect(runs('<b>A<span style="font-weight:normal">B</span>C</b>')).toEqual([
    { from: 0, to: 1, weight: 700, style: "normal" },
    { from: 1, to: 2, weight: 400, style: "normal" },
    { from: 2, to: 3, weight: 700, style: "normal" },
  ]);
  expect(runs('<i>A<span style="font-style:normal">B</span></i>').map((run) => run.style)).toEqual([
    "italic",
    "normal",
  ]);
});
test("font shorthand resets omitted emphasis while later and important longhands win", () => {
  expect(runs('<b><i><span style="font:16px serif">A</span></i></b>')[0]).toMatchObject({
    weight: 400,
    style: "normal",
  });
  expect(
    runs('<span style="font-weight:700!important;font:italic 16px serif">A</span>')[0],
  ).toMatchObject({ weight: 700, style: "italic" });
  expect(runs('<span style="font:italic 16px serif;font-style:normal">A</span>')[0]).toMatchObject({
    weight: 400,
    style: "normal",
  });
});
test("font components come from grammar roles, including families and oblique angles", () => {
  const expanded = expandRichFontDeclarations(
    parseRichStyle('font:oblique 20deg small-caps 500 condensed 16px/1.4 "A B",serif'),
  );
  expect(Object.fromEntries(expanded.map((d) => [d.property, d.value]))).toEqual({
    "font-style": "oblique 20deg",
    "font-variant": "small-caps",
    "font-weight": "500",
    "font-stretch": "condensed",
    "font-size": "16px",
    "line-height": "1.4",
    "font-family": '"A B" , serif',
  });
});
test("inherit, initial, unset and revert keep their distinct meanings", () => {
  const root =
    '<span style="font-weight:500;font-style:italic"><b style="font-weight:inherit">A</b><b style="font-weight:initial">B</b><b style="font-weight:unset">C</b><b style="font-weight:revert">D</b></span>';
  expect(runs(root).map((run) => run.weight)).toEqual([500, 400, 500, 700]);
  expect(
    runs('<blockquote>A<span style="font-style:initial">B</span></blockquote>').map(
      (run) => run.style,
    ),
  ).toEqual(["italic", "normal"]);
  expect(runs('<blockquote style="font-style:revert">A</blockquote>')[0].style).toBe("normal");
});
test("relative weights retain endpoint values instead of becoming heavier or lighter incorrectly", () => {
  for (const [parent, bolder, lighter] of [
    [1, 400, 1],
    [50, 400, 50],
    [349, 400, 100],
    [350, 700, 100],
    [549, 700, 100],
    [550, 900, 400],
    [750, 900, 700],
    [950, 950, 700],
    [1000, 1000, 700],
  ]) {
    expect(
      resolveRichFontEmphasis(
        { weight: parent, style: "normal" },
        parseRichStyle("font-weight:bolder"),
      ).weight,
    ).toBe(bolder);
    expect(
      resolveRichFontEmphasis(
        { weight: parent, style: "normal" },
        parseRichStyle("font-weight:lighter"),
      ).weight,
    ).toBe(lighter);
  }
});
test("unresolved context propagates through inheritance but explicit normal recovers", () => {
  expect(
    runs(
      '<span style="font-weight:var(--weight)">A<b>B</b><span style="font-weight:normal">C</span></span>',
    ).map((run) => run.weight),
  ).toEqual([null, null, 400]);
  expect(runs('<span style="font:caption">A</span>')[0]).toMatchObject({
    weight: null,
    style: null,
  });
  expect(runs('<span style="all:var(--reset)">A</span>')[0]).toMatchObject({
    weight: null,
    style: null,
  });
});
test("atomic embeds remain outside font runs and offsets remain UTF-16 document offsets", () => {
  const root = parseRichHtml(
    '<p><b>👩🏽‍💻</b><svg class="fancytext"><text>Art</text></svg>א</p><p>z</p>',
    policy,
  ).root;
  expect(richFontRuns(root, { isEmbed: (node) => node.tagName === "svg" })).toEqual([
    { from: 0, to: 7, weight: 700, style: "normal" },
    { from: 8, to: 9, weight: 400, style: "normal" },
    { from: 10, to: 11, weight: 400, style: "normal" },
  ]);
});

test("exact font boundaries distinguish empty wrappers and adjacent table cells", () => {
  const root = parseRichHtml("<table><tr><th><i></i></th><td></td></tr></table>", policy).root;
  expect(richFontAtPoint(root, { path: [0, 0, 0, 0, 0], offset: 0 })).toEqual({
    weight: 700,
    style: "italic",
  });
  expect(richFontAtPoint(root, { path: [0, 0, 0, 1], offset: 0 })).toEqual({
    weight: 400,
    style: "normal",
  });
});
test("container insertion boundaries do not borrow neighboring font runs", () => {
  const root = parseRichHtml("<p><b>x</b><i>y</i></p>", policy).root;
  expect(richFontAtPoint(root, { path: [0], offset: 1 })).toEqual({ weight: 400, style: "normal" });
  expect(richFontAtPoint(root, { path: [0, 0, 0], offset: 1 }).weight).toBe(700);
  expect(richFontAtPoint(root, { path: [0, 1, 0], offset: 0 }).style).toBe("italic");
});
test("font boundary inheritance retains unresolved CSS and explicit resets", () => {
  const root = parseRichHtml(
    '<b style="font-weight:var(--weight)"><i></i><span style="font-weight:normal"></span></b>',
    policy,
  ).root;
  expect(richFontAtPoint(root, { path: [0, 0], offset: 0 })).toEqual({
    weight: null,
    style: "italic",
  });
  expect(richFontAtPoint(root, { path: [0, 1], offset: 0 }).weight).toBe(400);
});
test("font boundaries reject stale paths, invalid offsets, comments and embed interiors", () => {
  const root = parseRichHtml("<p><!--note--><b>x</b></p>", policy).root;
  expect(() => richFontAtPoint(root, { path: [2], offset: 0 })).toThrow("path");
  expect(() => richFontAtPoint(root, { path: [0, 1, 0], offset: 2 })).toThrow("boundary");
  expect(() => richFontAtPoint(root, { path: [0, 0], offset: 0 })).toThrow("comment");
  expect(() =>
    richFontAtPoint(
      root,
      { path: [0, 1, 0], offset: 0 },
      {
        isEmbed: (node) => node.tagName === "B",
      },
    ),
  ).toThrow("atomic");
});
