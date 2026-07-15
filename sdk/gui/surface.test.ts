// Pure positioning tests for the Popover surface — no DOM, safe under bun test.
import { test, expect } from "bun:test";
import { computePlacement, pickTopmostOpen, Z_BANDS, type Bounds } from "./surface.ts";

const VP = { width: 1000, height: 800 };
// A small anchor near the middle-top.
const mid: Bounds = { left: 400, top: 100, right: 480, bottom: 124 };

test("bottom-start anchors below and left-aligned", () => {
  const { left, top } = computePlacement(mid, 120, 200, "bottom-start", VP);
  expect(left).toBe(400);
  expect(top).toBe(124);
});

test("bottom-end right-aligns the popover to the anchor's right edge", () => {
  const { left, top } = computePlacement(mid, 120, 200, "bottom-end", VP);
  expect(left).toBe(480 - 120);
  expect(top).toBe(124);
});

test("bottom-start flips to top when it would overflow the bottom edge", () => {
  // Anchor near the bottom; a 300px-tall popover can't fit below.
  const low: Bounds = { left: 400, top: 700, right: 480, bottom: 724 };
  const { top } = computePlacement(low, 120, 300, "bottom-start", VP);
  // Flipped above: top = anchor.top - popH
  expect(top).toBe(700 - 300);
});

test("top-start flips to below when it would overflow the top edge", () => {
  const high: Bounds = { left: 400, top: 20, right: 480, bottom: 44 };
  const { top } = computePlacement(high, 120, 200, "top-start", VP);
  expect(top).toBe(44); // flipped to anchor.bottom
});

test("right-start flips to the left when it would overflow the right edge", () => {
  const nearRight: Bounds = { left: 900, top: 100, right: 980, bottom: 124 };
  const { left } = computePlacement(nearRight, 200, 150, "right-start", VP);
  // Would be 980 (overflow) → flips to anchor.left - popW = 900 - 200
  expect(left).toBe(700);
});

test("horizontal clamp keeps the popover an 8px gutter from the right edge", () => {
  const nearRight: Bounds = { left: 950, top: 100, right: 990, bottom: 124 };
  const { left } = computePlacement(nearRight, 120, 100, "bottom-start", VP, 8);
  // left would be 950, overflowing; clamps to width - popW - margin
  expect(left).toBe(1000 - 120 - 8);
});

test("center places the popover in the middle of the viewport", () => {
  const { left, top } = computePlacement(mid, 200, 100, "center", VP);
  expect(left).toBe((1000 - 200) / 2);
  expect(top).toBe((800 - 100) / 2);
});

test("a popover wider than the viewport pins to the left margin", () => {
  const { left } = computePlacement(mid, 2000, 100, "bottom-start", VP, 8);
  expect(left).toBe(8);
});

test("z-bands match the cb-window scheme", () => {
  expect(Z_BANDS.windowBase).toBe(100);
  expect(Z_BANDS.alwaysOnTop).toBe(700);
  expect(Z_BANDS.modal).toBe(800);
  expect(Z_BANDS.taskbar).toBe(1000);
});

// pickTopmostOpen — the pure "which dialog does a floater share a stacking
// context with" selection, matching js/menu.js's `openDialogs[length - 1]`.
test("pickTopmostOpen picks the last (topmost) element", () => {
  expect(pickTopmostOpen(["a", "b", "c"])).toBe("c");
});

test("pickTopmostOpen returns a single element unchanged", () => {
  expect(pickTopmostOpen(["only"])).toBe("only");
});

test("pickTopmostOpen returns undefined for an empty collection", () => {
  expect(pickTopmostOpen([])).toBeUndefined();
});
