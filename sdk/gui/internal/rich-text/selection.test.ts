import { expect, test } from "bun:test";
import { parseRichHtml } from "../../../platform/renderer/rich-text-html.ts";
import { richSelectionPoints, richSelectionOffsets } from "./selection.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
const policy = wordProcessorPolicy(() => false);

test("directional rich selection points round trip Unicode, blocks and atomic embeds", () => {
  const root = parseRichHtml(
    '<p><b>א👩🏽‍💻</b>x</p><p><svg class="fancytext"><text>opaque</text></svg>z</p>',
    policy,
  ).root;
  const options = { isEmbed: (node: { tagName?: string }) => node.tagName === "svg" };
  const map = buildOffsetMap(root, options);
  for (let anchor = 0; anchor <= map.length; anchor++)
    for (let focus = 0; focus <= map.length; focus++) {
      const points = richSelectionPoints(root, { anchor, focus }, options);
      expect(richSelectionOffsets(root, points, options)).toEqual({ anchor, focus });
      expect(map.offsetOf(resolveRichTreePoint(root, points.anchor), points.anchor.offset)).toBe(
        anchor,
      );
      expect(map.offsetOf(resolveRichTreePoint(root, points.focus), points.focus.offset)).toBe(
        focus,
      );
    }
});

test("collapsed inline boundaries retain explicit affinity and legacy default association", () => {
  const root = parseRichHtml("<b>ab</b>cd", policy).root;
  expect(richSelectionPoints(root, { anchor: 2, focus: 2 }).anchor).toEqual({
    path: [0, 0],
    offset: 2,
  });
  expect(
    richSelectionPoints(root, { anchor: 2, focus: 2, bidi: { level: 0, association: 1 } }).anchor,
  ).toEqual({ path: [1], offset: 0 });
  const empty = parseRichHtml("", policy).root;
  expect(richSelectionPoints(empty, { anchor: 0, focus: 0 })).toEqual({
    anchor: { path: [], offset: 0 },
    focus: { path: [], offset: 0 },
  });
});

test("invalid boundary data rejects before host selection can change", () => {
  const root = parseRichHtml("<p>x</p>", policy).root;
  expect(() => richSelectionPoints(root, { anchor: -1, focus: 0 })).toThrow(
    "outside document offsets",
  );
  expect(() =>
    richSelectionPoints(root, { anchor: 0, focus: 0, bidi: { level: 8, association: 0 } }),
  ).toThrow("outside document offsets");
  expect(() => resolveRichTreePoint(root, { path: [2], offset: 0 })).toThrow("path is invalid");
  expect(() => resolveRichTreePoint(root, { path: [0, 0], offset: 2 })).toThrow(
    "boundary is invalid",
  );
});

test("host selection cannot enter atomic payload", () => {
  const root = parseRichHtml(
    '<p>a<svg class="fancytext"><text>opaque</text></svg>b</p>',
    policy,
  ).root;
  expect(() =>
    richSelectionOffsets(
      root,
      {
        anchor: { path: [0, 1, 0, 0], offset: 1 },
        focus: { path: [0, 0], offset: 1 },
      },
      { isEmbed: (node) => node.tagName === "svg" },
    ),
  ).toThrow("outside editable content");
});

test("host selection before a nested empty item retains following-side atomic affinity", () => {
  const root = parseRichHtml("<ul><li>a<ul><li><br></li></ul></li></ul>", policy).root;
  const point = { path: [0, 0, 1, 0], offset: 0 };
  const selected = richSelectionOffsets(root, { anchor: point, focus: point });
  expect(selected).toEqual({ anchor: 1, focus: 1, bidi: { level: 0, association: 1 } });
  expect(richSelectionPoints(root, selected)).toEqual({ anchor: point, focus: point });
  expect(richSelectionPoints(root, { anchor: 1, focus: 1 }).anchor).toEqual({
    path: [0, 0, 0],
    offset: 1,
  });
});
