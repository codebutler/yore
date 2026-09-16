import { expect, test } from "bun:test";
import { expandRectForShadow, shadowPad } from "../compositor.ts";
import { revealPlacement } from "./dom-window-effects.ts";

const size = { width: 200, height: 300 };

test("a skipped host parked at 0,0 uses the authored cascade box", () => {
  const live = { left: 0, top: 0, ...size };
  const authored = { left: 80, top: 60, ...size };
  expect(revealPlacement(live, authored)).toEqual(authored);
});

test("a live box that already has a screen position wins", () => {
  const live = { left: 80, top: 60, ...size };
  const authored = { left: 0, top: 0, ...size };
  expect(revealPlacement(live, authored)).toEqual(live);
});

test("a window that really opens at the origin keeps 0,0", () => {
  const atOrigin = { left: 0, top: 0, ...size };
  expect(revealPlacement(atOrigin, atOrigin)).toEqual(atOrigin);
});

test("empty boxes are ignored", () => {
  expect(
    revealPlacement(
      { left: 0, top: 0, width: 0, height: 0 },
      { left: 0, top: 0, width: 0, height: 0 },
    ),
  ).toBeNull();
});

test("the 2px offset frame shadow expands the overlay down-right", () => {
  const shadow = { dx: 2, dy: 2, blur: 0, spread: 0 };
  expect(shadowPad(shadow)).toEqual({ left: 0, top: 0, right: 2, bottom: 2 });
  expect(expandRectForShadow({ left: 120, top: 80, width: 202, height: 291 }, shadow)).toEqual({
    left: 120,
    top: 80,
    width: 204,
    height: 293,
  });
});

test("a shadow that hangs left/up also pads those sides", () => {
  const shadow = { dx: -3, dy: -1, blur: 2, spread: 0 };
  expect(shadowPad(shadow)).toEqual({ left: 5, top: 3, right: 0, bottom: 1 });
});
