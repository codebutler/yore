import { expect, test } from "bun:test";
import { assertPaintedStatus, assertRevealedTile, assertVisibleAssets } from "./native-state.mjs";

const rect = (left, top, width, height) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});
const state = (parts) => ({
  status: "all sets  ·  2490 icons",
  statusRect: rect(0, 514, 640, 26),
  statusParts: parts,
});

test("all retained status fragments must paint on one line inside the statusbar", () => {
  const correct = state([
    { text: "all sets", rect: rect(10, 520, 60, 14) },
    { text: "  ·  ", rect: rect(70, 520, 20, 14) },
    { text: "2490 icons", rect: rect(90, 520, 80, 14) },
  ]);
  expect(() => assertPaintedStatus(correct)).not.toThrow();
});

test("a correct retained string cannot hide vertically clipped native status text", () => {
  const clipped = state([
    { text: "all sets", rect: rect(11, 527.5, 60.2, 14) },
    { text: "  ·  ", rect: rect(11, 541.5, 60.2, 14) },
    { text: "2490 icons", rect: rect(11, 555.5, 60.2, 14) },
  ]);
  expect(clipped.status).toContain("2490 icons");
  expect(() => assertPaintedStatus(clipped)).toThrow("Status text is clipped");
});

test("a taller emoji shares the status line without sharing the text face's top edge", () => {
  const line = {
    statusRect: rect(1, 507, 638, 33),
    statusParts: [
      { text: "Dotto Emoji", rect: rect(11, 522, 66, 14) },
      { text: "🩹", rect: rect(185, 512, 14, 24) },
      { text: "U+1FA79", rect: rect(206, 522, 42, 14) },
    ],
  };
  expect(() => assertPaintedStatus(line)).not.toThrow();
});

test("wrapped or missing status fragments cannot count as a painted single line", () => {
  const wrapped = state([
    { text: "all sets", rect: rect(10, 515, 60, 10) },
    { text: "2490 icons", rect: rect(10, 527, 80, 10) },
  ]);
  expect(() => assertPaintedStatus(wrapped)).toThrow("multiple lines");
  expect(() => assertPaintedStatus(state([]))).toThrow("absent");
});

test("a selected overscan tile is not revealed until fully inside the clipping viewport", () => {
  const selected = (bounds) => ({
    visible: true,
    frame: rect(0, 0, 200, 200),
    grid: { ...rect(0, 20, 200, 180), viewport: { left: 0, top: 20, right: 184, bottom: 200 } },
    tiles: [{ path: "icon.svg", selected: true, rect: bounds }],
  });
  expect(() => assertRevealedTile(selected(rect(10, 30, 32, 32)), "icon.svg")).not.toThrow();
  // All three are retained and selected: overscan above, partial bottom,
  // and under the reserved scrollbar gutter respectively.
  for (const bounds of [rect(10, -20, 32, 32), rect(10, 190, 32, 32), rect(175, 30, 20, 32)])
    expect(() => assertRevealedTile(selected(bounds), "icon.svg")).toThrow("clipped/offscreen");
});

test("retained or parsed-only assets cannot pass the visible backing requirement", () => {
  const tile = {
    path: "icon.svg",
    rect: rect(10, 30, 32, 32),
    asset: { source: "icon.svg", kind: "mask", ready: false, parsed: true },
  };
  const visible = {
    visible: true,
    presentedFrames: 2,
    assetWaits: [{ readyAtPresentedFrames: 1, afterPresentedFrames: 2, requiredAssets: 1 }],
    grid: { viewport: { left: 0, top: 20, right: 184, bottom: 200 } },
    tiles: [tile],
  };
  expect(() => assertVisibleAssets(visible)).toThrow("no confirmed decoded/backed resource");
  tile.asset.ready = true;
  expect(() => assertVisibleAssets(visible)).not.toThrow();
  expect(() => assertVisibleAssets({ ...visible, presentedFrames: 1 })).toThrow(
    "after asset readiness",
  );
  expect(() =>
    assertVisibleAssets({
      ...visible,
      assetWaits: [{ readyAtPresentedFrames: 1, afterPresentedFrames: 1, requiredAssets: 1 }],
    }),
  ).toThrow("after asset readiness");
  expect(() => assertVisibleAssets({ ...visible, tiles: [] })).toThrow(
    "Required visible assets are empty",
  );
});
