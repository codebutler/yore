// Pure floating-layer positioning tests — no DOM, safe under bun test.
import { test, expect } from "bun:test";
import {
  clampMenuMaxWidth,
  computePlacement,
  fitFloating,
  slideFrom,
  usesDrillDownSubmenu,
  Z_BANDS,
  type Bounds,
} from "./floating-layer.ts";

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

test("z-bands match the yore-window scheme", () => {
  expect(Z_BANDS.windowBase).toBe(100);
  expect(Z_BANDS.alwaysOnTop).toBe(700);
  expect(Z_BANDS.modal).toBe(800);
  expect(Z_BANDS.taskbar).toBe(1000);
});

test("a floating layer slides out of its anchor, on the side it landed", () => {
  const box = (left: number, top: number, w: number, h: number): Bounds => ({
    left,
    top,
    right: left + w,
    bottom: top + h,
  });
  // Below: drops down. Above (flipped): rises.
  expect(slideFrom(mid, box(400, 124, 200, 100))).toEqual({ x: 0, y: -8 });
  expect(slideFrom(mid, box(400, 0, 200, 100))).toEqual({ x: 0, y: 8 });
  // Beside (a submenu): right of it from the left, left of it from the right.
  expect(slideFrom(mid, box(480, 100, 200, 100))).toEqual({ x: -8, y: 0 });
  expect(slideFrom(mid, box(200, 100, 200, 100))).toEqual({ x: 8, y: 0 });
  // A point anchor (a context menu) is a zero-size box.
  const point = { left: 300, right: 300, top: 300, bottom: 300 };
  expect(slideFrom(point, box(300, 300, 150, 100))).toEqual({ x: 0, y: -8 });
  expect(slideFrom(point, box(150, 200, 150, 100))).toEqual({ x: 0, y: 8 });
  // Overlapping it: only a fade.
  expect(slideFrom(mid, box(380, 90, 200, 100))).toEqual({ x: 0, y: 0 });
});

// ── fitFloating: placement plus the height a long popup may have ──

test("fitFloating opens below when the popup fits there, uncapped", () => {
  const fit = fitFloating(mid, 120, 200, "bottom-start", VP);
  expect(fit).toEqual({ left: 400, top: 124, maxHeight: null, side: "below" });
});

test("fitFloating flips above when only that side fits", () => {
  const low: Bounds = { left: 400, top: 700, right: 480, bottom: 724 };
  const fit = fitFloating(low, 120, 300, "bottom-start", VP);
  expect(fit).toEqual({ left: 400, top: 400, maxHeight: null, side: "above" });
});

test("fitFloating caps a list too long for either side on the roomier side", () => {
  // A drop-down low on the screen: 268px below it, 492px above.
  const low: Bounds = { left: 400, top: 500, right: 480, bottom: 524 };
  const fit = fitFloating(low, 120, 1400, "bottom-start", VP);
  expect(fit.side).toBe("above");
  expect(fit.maxHeight).toBe(492);
  expect(fit.top).toBe(8); // ends at the anchor's top, never covers it
  // High on the screen, the room below wins.
  const high = fitFloating(mid, 120, 1400, "bottom-start", VP);
  expect(high).toEqual({ left: 400, top: 124, maxHeight: 800 - 8 - 124, side: "below" });
});

test("fitFloating keeps the preferred side on a tie", () => {
  const centre: Bounds = { left: 400, top: 400, right: 480, bottom: 400 };
  expect(fitFloating(centre, 120, 1000, "bottom-start", VP).side).toBe("below");
  expect(fitFloating(centre, 120, 1000, "top-start", VP).side).toBe("above");
});

test("fitFloating top-start prefers above and falls back below", () => {
  const high: Bounds = { left: 400, top: 20, right: 480, bottom: 44 };
  expect(fitFloating(high, 120, 200, "top-start", VP)).toEqual({
    left: 400,
    top: 44,
    maxHeight: null,
    side: "below",
  });
});

test("fitFloating keeps a drop-down near the right edge on screen", () => {
  const nearRight: Bounds = { left: 900, top: 100, right: 980, bottom: 124 };
  expect(fitFloating(nearRight, 200, 100, "bottom-start", VP).left).toBe(1000 - 200 - 8);
});

test("fitFloating beside an anchor flips sideways, shifts up, and caps past the screen", () => {
  const row: Bounds = { left: 850, top: 700, right: 970, bottom: 730 };
  const fit = fitFloating(row, 150, 300, "right-start", VP);
  expect(fit).toEqual({ left: 700, top: 800 - 300 - 8, maxHeight: null, side: "left" });
  const tall = fitFloating({ ...row, left: 100, right: 220 }, 150, 2000, "right-start", VP);
  expect(tall).toEqual({ left: 220, top: 8, maxHeight: 784, side: "right" });
});

test("fitFloating centres and caps a centred layer taller than the screen", () => {
  expect(fitFloating(mid, 200, 2000, "center", VP)).toEqual({
    left: 400,
    top: 8,
    maxHeight: 784,
    side: "center",
  });
});

test("fitFloating covers the anchor rather than squeeze into a sliver", () => {
  // A tall anchor in a short viewport: 40px above it, 30px below.
  const short = { width: 400, height: 300 };
  const tall: Bounds = { left: 10, top: 48, right: 110, bottom: 262 };
  const fit = fitFloating(tall, 100, 500, "bottom-start", short);
  expect(fit.maxHeight).toBe(284);
  expect(fit.top).toBe(8);
  // It still fits whole above or below when it can.
  expect(fitFloating(tall, 100, 30, "bottom-start", short).maxHeight).toBe(null);
});

test("narrow or touch viewports opt into in-place drill-down and clamp menu width", () => {
  expect(usesDrillDownSubmenu(390, false)).toBe(true);
  expect(usesDrillDownSubmenu(844, true)).toBe(true);
  expect(usesDrillDownSubmenu(500, false)).toBe(false);
  expect(clampMenuMaxWidth(390)).toBe(374);
  expect(clampMenuMaxWidth(100)).toBe(120);
});
