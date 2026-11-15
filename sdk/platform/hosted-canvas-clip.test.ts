import { required as requireFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  clipHostedCanvasBlit,
  compositedOpacity,
  cssColorPaints,
  intersectBlitRect,
  objectFitRect,
  overflowClientBlitRect,
  snapBlitRect,
  snapshotHidePlan,
} from "./hosted-canvas-clip.ts";

test("overflowClientBlitRect is identity when the border box matches offset size", () => {
  expect(
    overflowClientBlitRect({ x: 10, y: 20, w: 200, h: 100 }, 200, 100, 1, 1, 183, 83, true, true),
  ).toEqual({ x: 11, y: 21, w: 183, h: 83 });
});

test("overflowClientBlitRect scales local client metrics onto a transformed border box", () => {
  // scale(2): 200×100 local offset becomes a 400×200 viewport box.
  expect(
    overflowClientBlitRect({ x: 10, y: 20, w: 400, h: 200 }, 200, 100, 1, 1, 183, 83, true, true),
  ).toEqual({ x: 12, y: 22, w: 366, h: 166 });
});

test("overflowClientBlitRect insets from clientLeft so a left scrollbar stays outside the clip", () => {
  // RTL classic scrollbar: clientLeft is borderLeft + scrollbar (16), not
  // borderLeft (1). clientWidth already excludes that gutter.
  expect(
    overflowClientBlitRect({ x: 10, y: 20, w: 200, h: 100 }, 200, 100, 16, 1, 168, 83, true, true),
  ).toEqual({ x: 26, y: 21, w: 168, h: 83 });
});

test("overflowClientBlitRect leaves an unclipped axis unconstrained", () => {
  const clip = overflowClientBlitRect(
    { x: 0, y: 0, w: 200, h: 100 },
    200,
    100,
    1,
    1,
    183,
    83,
    true,
    false,
  );
  expect(clip?.x).toBe(1);
  expect(clip?.w).toBe(183);
  expect(clip?.y).toBe(-1e6);
  expect(clip?.h).toBe(100 + 2e6);
});

test("intersectBlitRect returns the overlapping box", () => {
  expect(intersectBlitRect({ x: 0, y: 0, w: 480, h: 320 }, { x: 0, y: 0, w: 300, h: 200 })).toEqual(
    {
      x: 0,
      y: 0,
      w: 300,
      h: 200,
    },
  );
  expect(
    intersectBlitRect({ x: 100, y: 50, w: 480, h: 320 }, { x: 80, y: 40, w: 200, h: 100 }),
  ).toEqual({
    x: 100,
    y: 50,
    w: 180,
    h: 90,
  });
});

test("intersectBlitRect is null when the boxes miss", () => {
  expect(intersectBlitRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 })).toBeNull();
  expect(intersectBlitRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 0, y: 10, w: 10, h: 10 })).toBeNull();
});

test("clipHostedCanvasBlit keeps a fully visible 1:1 canvas", () => {
  expect(clipHostedCanvasBlit({ x: 10, y: 20, w: 480, h: 320 }, [], 480, 320)).toEqual({
    sx: 0,
    sy: 0,
    sw: 480,
    sh: 320,
    dx: 10,
    dy: 20,
    dw: 480,
    dh: 320,
  });
});

test("clipHostedCanvasBlit maps a scrollport clip back onto the backing store", () => {
  // 480×320 paper sitting at (100, 50); overflow client is 300×200 at the
  // same origin — the visible top-left of the paper.
  expect(
    clipHostedCanvasBlit(
      { x: 100, y: 50, w: 480, h: 320 },
      [{ x: 100, y: 50, w: 300, h: 200 }],
      480,
      320,
    ),
  ).toEqual({
    sx: 0,
    sy: 0,
    sw: 300,
    sh: 200,
    dx: 100,
    dy: 50,
    dw: 300,
    dh: 200,
  });
});

test("clipHostedCanvasBlit maps a scrolled dest onto the matching source pixels", () => {
  // Paper scrolled up 150 CSS px (dest top is above the clip).
  expect(
    clipHostedCanvasBlit(
      { x: 100, y: -100, w: 480, h: 320 },
      [{ x: 100, y: 50, w: 300, h: 200 }],
      480,
      320,
    ),
  ).toEqual({
    sx: 0,
    sy: 150,
    sw: 300,
    sh: 170,
    dx: 100,
    dy: 50,
    dw: 300,
    dh: 170,
  });
});

test("clipHostedCanvasBlit scales source when dest is a retina box", () => {
  // CSS 480×320 at dpr 2 → dest 960×640, backing still 480×320.
  expect(
    clipHostedCanvasBlit(
      { x: 0, y: 0, w: 960, h: 640 },
      [{ x: 0, y: 0, w: 600, h: 400 }],
      480,
      320,
    ),
  ).toEqual({
    sx: 0,
    sy: 0,
    sw: 300,
    sh: 200,
    dx: 0,
    dy: 0,
    dw: 600,
    dh: 400,
  });
});

test("clipHostedCanvasBlit intersects every clip including the host bounds", () => {
  const blit = clipHostedCanvasBlit(
    { x: -20, y: 10, w: 480, h: 320 },
    [
      { x: 0, y: 0, w: 200, h: 180 },
      { x: 0, y: 0, w: 400, h: 300 },
    ],
    480,
    320,
  );
  expect(blit).toEqual({
    sx: 20,
    sy: 0,
    sw: 200,
    sh: 170,
    dx: 0,
    dy: 10,
    dw: 200,
    dh: 170,
  });
});

test("clipHostedCanvasBlit is null when clips miss the dest", () => {
  expect(
    clipHostedCanvasBlit(
      { x: 0, y: 0, w: 100, h: 100 },
      [{ x: 200, y: 0, w: 50, h: 50 }],
      100,
      100,
    ),
  ).toBeNull();
});

test("compositedOpacity multiplies the canvas and ancestor opacities", () => {
  expect(compositedOpacity([])).toBe(1);
  expect(compositedOpacity([0.55])).toBeCloseTo(0.55);
  expect(compositedOpacity([0.5, 0.5, 1])).toBeCloseTo(0.25);
});

test("compositedOpacity ignores unparseable values and clamps to 0..1", () => {
  expect(compositedOpacity([Number.NaN, 0.5])).toBeCloseTo(0.5);
  expect(compositedOpacity([2, 0.5])).toBeCloseTo(0.5);
  expect(compositedOpacity([-1])).toBe(0);
});

test("snapshotHidePlan hides new canvases and releases departed ones", () => {
  const plan = snapshotHidePlan(new Set(["a", "b"]), ["b", "c"]);
  expect(plan.hide).toEqual(["c"]);
  expect(plan.release).toEqual(["a"]);
});

test("snapshotHidePlan is empty when nothing changed", () => {
  const plan = snapshotHidePlan(new Set(["a"]), ["a", "a"]);
  expect(plan).toEqual({ hide: [], release: [] });
});

test("snapBlitRect rounds each edge to a whole device pixel", () => {
  expect(snapBlitRect({ x: 40, y: 160.5, w: 640, h: 400 })).toEqual({
    x: 40,
    y: 161,
    w: 640,
    h: 400,
  });
  expect(snapBlitRect({ x: 0.4, y: 0.6, w: 10.2, h: 10.2 })).toEqual({ x: 0, y: 1, w: 11, h: 10 });
});

test("cssColorPaints skips fully transparent computed colors", () => {
  expect(cssColorPaints("transparent")).toBe(false);
  expect(cssColorPaints("rgba(0, 0, 0, 0)")).toBe(false);
  expect(cssColorPaints("")).toBe(false);
  expect(cssColorPaints("rgba(40, 70, 140, 0.05)")).toBe(true);
  expect(cssColorPaints("rgb(242, 246, 250)")).toBe(true);
});

test("a canvas at a half-pixel offset stays whole-pixel after its own overflow clip", () => {
  const box = { x: 40, y: 160.5, w: 640, h: 400 };
  const blit = clipHostedCanvasBlit(snapBlitRect(box), [snapBlitRect(box)], 640, 400);
  expect(blit).not.toBeNull();
  for (const v of [
    requireFixture(blit, "hosted-canvas-clip.test.ts:231: expected blit").dx,
    requireFixture(blit, "hosted-canvas-clip.test.ts:231: expected blit").dy,
    requireFixture(blit, "hosted-canvas-clip.test.ts:231: expected blit").dw,
    requireFixture(blit, "hosted-canvas-clip.test.ts:231: expected blit").dh,
  ])
    expect(Number.isInteger(v)).toBe(true);
  expect(requireFixture(blit, "hosted-canvas-clip.test.ts:232: expected blit").sh).toBe(400);
});

test("objectFitRect letterboxes contain and centres it", () => {
  expect(objectFitRect({ x: 10, y: 20, w: 660, h: 345 }, 1280, 577, "contain")).toEqual({
    x: 10,
    y: 20 + (345 - 577 * (660 / 1280)) / 2,
    w: 660,
    h: 577 * (660 / 1280),
  });
});

test("objectFitRect covers, keeps fill, and sizes none by the source scale", () => {
  expect(objectFitRect({ x: 0, y: 0, w: 100, h: 100 }, 200, 100, "cover")).toEqual({
    x: -50,
    y: 0,
    w: 200,
    h: 100,
  });
  const box = { x: 5, y: 5, w: 100, h: 50 };
  expect(objectFitRect(box, 400, 400, "fill")).toEqual(box);
  expect(objectFitRect(box, 20, 10, "none", 2)).toEqual({ x: 35, y: 20, w: 40, h: 20 });
  expect(objectFitRect(box, 20, 10, "scale-down", 2)).toEqual({ x: 35, y: 20, w: 40, h: 20 });
  expect(objectFitRect(box, 400, 100, "scale-down")).toEqual({ x: 5, y: 17.5, w: 100, h: 25 });
});
