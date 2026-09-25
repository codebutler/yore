import { expect, test } from "bun:test";
import { nextFrameSizeForContent } from "./window-content-fit.ts";

test("the frame grows by exactly what the content is missing", () => {
  // Slide's play window: 640x400 card, a 29px play bar, 21px/2px of chrome.
  expect(
    nextFrameSizeForContent(
      { width: 656, height: 444 },
      { width: 654, height: 394 },
      {
        width: 640,
        height: 400,
      },
    ),
  ).toEqual({ width: 642, height: 450 });
});

test("an exact fit needs no further step", () => {
  expect(
    nextFrameSizeForContent(
      { width: 642, height: 450 },
      { width: 640, height: 400 },
      {
        width: 640,
        height: 400,
      },
    ),
  ).toBeNull();
});

test("sub-half-pixel residue counts as fitted", () => {
  expect(
    nextFrameSizeForContent(
      { width: 642, height: 450 },
      { width: 639.7, height: 400.4 },
      {
        width: 640,
        height: 400,
      },
    ),
  ).toBeNull();
});

test("one axis out of true still produces a step", () => {
  expect(
    nextFrameSizeForContent(
      { width: 642, height: 450 },
      { width: 640, height: 394 },
      {
        width: 640,
        height: 400,
      },
    ),
  ).toEqual({ width: 642, height: 456 });
});

test("fractional measurements round to whole frame pixels", () => {
  expect(
    nextFrameSizeForContent(
      { width: 100.4, height: 80 },
      { width: 60.2, height: 40 },
      {
        width: 90,
        height: 70,
      },
    ),
  ).toEqual({ width: 130, height: 110 });
});

test("a step that would collapse the frame is refused", () => {
  expect(
    nextFrameSizeForContent(
      { width: 40, height: 40 },
      { width: 200, height: 200 },
      {
        width: 10,
        height: 10,
      },
    ),
  ).toBeNull();
});
